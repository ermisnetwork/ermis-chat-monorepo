/**
 * OpenMLS Application-Batch Decrypt Web Worker (Wave 3 — Internal Full OpenMLS).
 *
 * Executes CPU-bound `Group.decrypt_application_batch_deferred` off the Main Thread
 * on an isolated per-group sharded bundle (~7–25 KB), transferring inputs and outputs
 * zero-copy via `Transferable` `ArrayBuffer`s.
 *
 * Layer 4 Durability Invariant:
 * - This worker NEVER touches IndexedDB and NEVER mutates the Main Thread `Provider`.
 * - It returns decrypted plaintext bytes + updated per-group bundle bytes back to the
 *   Main Thread Stage B committer, which persists ONE atomic sharded IDB transaction
 *   before importing the updated bundle into the Main Thread `Provider`.
 */

import wasmInit, { init, Provider, Group } from './wasm/openmls_wasm.js';
import type { BatchDecryptOutput } from './wasm/openmls_wasm.js';
import { sha256Hex } from './sha256';

export type OpenMlsWorkerRequest =
  | {
      id: number;
      type: 'init';
      wasmBytes?: ArrayBuffer;
      wasmPath?: string;
      expectedSha256?: string;
      expectedSize?: number;
    }
  | {
      id: number;
      type: 'decrypt_batch';
      scopeCid: string;
      groupIdBytes: ArrayBuffer;
      groupBundle: ArrayBuffer;
      ciphertexts: ArrayBuffer[];
    }
  | { id: number; type: 'terminate' };

export interface OpenMlsWorkerDecryptedEntry {
  inputIndex?: number;
  content: ArrayBuffer;
  senderIndex: number;
  epoch: number;
  aad: ArrayBuffer;
}

export interface OpenMlsWorkerFailedEntry {
  index: number;
  errorCode?: string;
  errorMessage?: string;
}

export type OpenMlsWorkerResponse =
  | { id: number; type: 'ready' }
  | {
      id: number;
      type: 'decrypt_batch_result';
      scopeCid: string;
      messages: OpenMlsWorkerDecryptedEntry[];
      failedItems?: OpenMlsWorkerFailedEntry[];
      failedIndex?: number;
      errorCode?: string;
      errorMessage?: string;
      updatedGroupBundle: ArrayBuffer | null;
    }
  | {
      id: number;
      type: 'error';
      scopeCid?: string;
      errorCode?: string;
      errorMessage: string;
    };

function isNonMutatingTerminalBatchDecryptError(errorCode?: string, errorMessage?: string): boolean {
  const combined = `${errorCode || ''} ${errorMessage || ''}`.toLowerCase();
  return (
    combined.includes('secretreuse') ||
    combined.includes('secret_reuse') ||
    combined.includes('toodistantinthepast') ||
    combined.includes('too_distant_in_the_past') ||
    combined.includes('generation is too old') ||
    combined.includes('already_consumed') ||
    combined.includes('cannotdecryptown') ||
    combined.includes('cannot_decrypt_own') ||
    combined.includes('wrongepoch') ||
    combined.includes('wrong_epoch') ||
    combined.includes('invalidsignature') ||
    combined.includes('invalid_signature')
  );
}

let wasmReady = false;

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<OpenMlsWorkerRequest>) => void) | null;
  postMessage: (msg: OpenMlsWorkerResponse, transfer?: Transferable[]) => void;
  close: () => void;
};

async function computeSha256Hex(bytes: ArrayBuffer): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return sha256Hex(new Uint8Array(bytes));
}

async function verifyAndInitWasm(
  wasmBytes?: ArrayBuffer,
  wasmPath?: string,
  expectedSha256?: string,
  expectedSize?: number,
): Promise<void> {
  if (wasmReady) return;
  let bytes: ArrayBuffer;
  if (wasmBytes && wasmBytes.byteLength > 0) {
    bytes = wasmBytes;
  } else if (wasmPath) {
    const response = await fetch(wasmPath, { cache: 'no-store' });
    if (!response.ok) throw new Error('mls_artifact_unavailable');
    bytes = await response.arrayBuffer();
  } else {
    throw new Error('mls_artifact_unavailable');
  }
  if (bytes.byteLength < 1 || bytes.byteLength > 16_777_216) {
    throw new Error('mls_artifact_mismatch');
  }
  if (typeof expectedSize === 'number' && expectedSize > 0 && bytes.byteLength !== expectedSize) {
    throw new Error('mls_artifact_mismatch');
  }
  if (typeof expectedSha256 === 'string' && /^[0-9a-f]{64}$/i.test(expectedSha256)) {
    const digest = await computeSha256Hex(bytes);
    if (digest.toLowerCase() !== expectedSha256.toLowerCase()) {
      throw new Error('mls_artifact_mismatch');
    }
  }
  await wasmInit({ module_or_path: bytes });
  init();
  wasmReady = true;
}

function toExactArrayBuffer(bytes: Uint8Array | undefined): ArrayBuffer {
  if (!bytes || bytes.byteLength === 0) return new ArrayBuffer(0);
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

workerScope.onmessage = async (event: MessageEvent<OpenMlsWorkerRequest>) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  try {
    switch (msg.type) {
      case 'init': {
        await verifyAndInitWasm(msg.wasmBytes, msg.wasmPath, msg.expectedSha256, msg.expectedSize);
        workerScope.postMessage({ id: msg.id, type: 'ready' });
        break;
      }

      case 'decrypt_batch': {
        if (!wasmReady) {
          throw new Error('openmls_worker_not_initialized');
        }
        let workerProvider: Provider | null = null;
        let group: Group | null = null;
        try {
          const groupId = new Uint8Array(msg.groupIdBytes);
          const bundleBytes = new Uint8Array(msg.groupBundle);
          workerProvider = Provider.from_bytes(bundleBytes);
          group = Group.load_with_group_id(workerProvider, groupId);
          const ctArrays = msg.ciphertexts.map((buf) => new Uint8Array(buf));

          const messages: OpenMlsWorkerDecryptedEntry[] = [];
          const failedItems: OpenMlsWorkerFailedEntry[] = [];
          const transferables: ArrayBuffer[] = [];
          let stoppingFailedIndex: number | undefined;
          let stoppingErrorCode: string | undefined;
          let stoppingErrorMessage: string | undefined;
          let offset = 0;

          while (offset < ctArrays.length) {
            const slice = offset === 0 ? ctArrays : ctArrays.slice(offset);
            let batchOut: BatchDecryptOutput | null = null;
            try {
              batchOut = group.decrypt_application_batch_deferred(workerProvider, slice);
              const count = batchOut.len();
              for (let i = 0; i < count; i += 1) {
                const contentBuf = toExactArrayBuffer(batchOut.content_at(i));
                const aadBuf = toExactArrayBuffer(batchOut.aad_at(i));
                const senderIndex = batchOut.sender_index_at(i) ?? 0;
                const epochVal = batchOut.epoch_at(i);
                const epoch = typeof epochVal === 'bigint' ? Number(epochVal) : Number(epochVal ?? 0);
                if (contentBuf.byteLength > 0) transferables.push(contentBuf);
                if (aadBuf.byteLength > 0) transferables.push(aadBuf);
                messages.push({ inputIndex: offset + i, content: contentBuf, senderIndex, epoch, aad: aadBuf });
              }

              const relFailed = batchOut.failed_index;
              if (typeof relFailed === 'number') {
                const absFailed = offset + relFailed;
                const errCode = batchOut.error_code;
                const errMsg = batchOut.error_message;
                if (isNonMutatingTerminalBatchDecryptError(errCode, errMsg)) {
                  failedItems.push({
                    index: absFailed,
                    ...(typeof errCode === 'string' ? { errorCode: errCode } : {}),
                    ...(typeof errMsg === 'string' ? { errorMessage: errMsg } : {}),
                  });
                  offset = absFailed + 1;
                  continue;
                }
                stoppingFailedIndex = absFailed;
                stoppingErrorCode = errCode;
                stoppingErrorMessage = errMsg;
                break;
              }
              break;
            } finally {
              try { batchOut?.free(); } catch { /* already freed */ }
            }
          }

          let updatedGroupBundle: ArrayBuffer | null = null;
          if (messages.length > 0) {
            group.save_state(workerProvider);
            const updatedU8 = workerProvider.export_group_bundle(groupId);
            updatedGroupBundle = toExactArrayBuffer(updatedU8);
            if (updatedGroupBundle.byteLength > 0) {
              transferables.push(updatedGroupBundle);
            }
          }

          workerScope.postMessage(
            {
              id: msg.id,
              type: 'decrypt_batch_result',
              scopeCid: msg.scopeCid,
              messages,
              ...(failedItems.length > 0 ? { failedItems } : {}),
              ...(typeof stoppingFailedIndex === 'number' ? { failedIndex: stoppingFailedIndex } : {}),
              ...(typeof stoppingErrorCode === 'string' ? { errorCode: stoppingErrorCode } : {}),
              ...(typeof stoppingErrorMessage === 'string' ? { errorMessage: stoppingErrorMessage } : {}),
              updatedGroupBundle,
            },
            transferables,
          );
        } finally {
          try { group?.free(); } catch { /* already freed */ }
          try { workerProvider?.free(); } catch { /* already freed */ }
        }
        break;
      }

      case 'terminate': {
        workerScope.close();
        break;
      }
    }
  } catch (err: any) {
    const errorCode =
      typeof err?.code_name === 'string'
        ? err.code_name
        : typeof err?.code === 'string'
          ? err.code
          : undefined;
    workerScope.postMessage({
      id: msg.id,
      type: 'error',
      ...(msg.type === 'decrypt_batch' ? { scopeCid: msg.scopeCid } : {}),
      ...(errorCode ? { errorCode } : {}),
      errorMessage: err instanceof Error ? err.message : String(err?.message ?? err),
    });
  }
};
