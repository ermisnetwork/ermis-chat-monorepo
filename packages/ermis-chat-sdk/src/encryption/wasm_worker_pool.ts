/**
 * Bounded OpenMLS Web Worker Pool (`K = 2..4` Workers) + Dynamic Priority Scope Queue
 * + Strict Per-Scope Lease Coordinator (Wave 3).
 *
 * Core Invariants:
 * 1. Bounded concurrency: `defaultMaxDecryptWorkers = min(4, max(2, cores - 1))`,
 *    configurable via `maxDecryptWorkers` (`1..4`, runtime kill-switch down to `1`).
 * 2. Dynamic Priority Queue: Active foreground `scopeCid` (`setActiveScope`) ALWAYS
 *    preempts queued background scopes on the next available worker slot.
 * 3. Strict Per-Scope Lease: Different `scopeCid`s decrypt concurrently across `K`
 *    workers; operations on the SAME `scopeCid` (Decrypt Worker, Welcome, Commit,
 *    Outbound Send, Realtime) serialize strictly via `ScopeLeaseCoordinator`.
 *    Lock ordering rule: ALWAYS acquire per-scope leases OUTSIDE `_withProviderMutation`
 *    (and in deterministic sorted `scopeCid` order when acquiring multiple scopes).
 * 4. Clean Fallback: When `typeof Worker === 'undefined'` (Node / SSR), `maxDecryptWorkers === 1`,
 *    or Worker init fails (CSP / offline), falls back seamlessly to in-process
 *    `Group.decrypt_application_batch_deferred` using the exact same Stage A -> Stage B contract.
 */

import { sdkLog } from '../logger';
import { getCachedOpenMlsWasmBytes } from './openmls';
import type {
  OpenMlsWorkerDecryptedEntry,
  OpenMlsWorkerFailedEntry,
  OpenMlsWorkerResponse,
} from './wasm_worker';

export interface DecryptBatchTaskInput {
  scopeCid: string;
  groupIdBytes: Uint8Array;
  groupBundle: Uint8Array;
  ciphertexts: Uint8Array[];
  priority?: number;
}

export interface DecryptBatchTaskPayload {
  jobId: number;
  scopeCid: string;
  groupIdBytes: ArrayBuffer;
  groupBundle: ArrayBuffer;
  ciphertexts: ArrayBuffer[];
}

export interface DecryptBatchTaskResult {
  jobId: number;
  scopeCid: string;
  messages: OpenMlsWorkerDecryptedEntry[];
  failedItems?: OpenMlsWorkerFailedEntry[];
  failedIndex?: number;
  errorCode?: string;
  errorMessage?: string;
  updatedGroupBundle: ArrayBuffer | null;
}

export function isNonMutatingTerminalBatchDecryptError(errorCode?: string, errorMessage?: string): boolean {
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

export type DecryptWorkerRunner = (task: DecryptBatchTaskPayload) => Promise<DecryptBatchTaskResult>;

export interface WasmWorkerPoolOptions {
  maxDecryptWorkers?: number;
  wasmModule?: any;
  wasmPath?: string;
  wasmBytes?: ArrayBuffer | null;
  workerFactory?: () => Worker;
  workerUrl?: string | URL;
  workerRunner?: DecryptWorkerRunner;
  scopeLease?: ScopeLeaseCoordinator;
}

export interface WasmWorkerPoolStats {
  maxWorkers: number;
  activeWorkers: number;
  peakActiveWorkers: number;
  queuedTasks: number;
  liveBrowserWorkers: number;
  usingBrowserWorkers: boolean;
  totalCompletedJobs: number;
}

export function computeDefaultMaxDecryptWorkers(): number {
  const cores =
    typeof navigator !== 'undefined' &&
    typeof navigator.hardwareConcurrency === 'number' &&
    Number.isFinite(navigator.hardwareConcurrency) &&
    navigator.hardwareConcurrency > 0
      ? navigator.hardwareConcurrency
      : 4;
  return Math.min(4, Math.max(2, Math.floor(cores) - 1));
}

export function clampMaxDecryptWorkers(value?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return computeDefaultMaxDecryptWorkers();
  }
  return Math.min(4, Math.max(1, Math.floor(value)));
}

function toOwnedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Strict FIFO per-`scopeCid` async mutex shared between `WasmWorkerPool`,
 * outbound E2EE sends, incoming Commits/Welcomes, and realtime decryption.
 *
 * Operations on DIFFERENT `scopeCid`s never block each other.
 * Operations on the SAME `scopeCid` are strictly serialized.
 */
export class ScopeLeaseCoordinator {
  private _tails = new Map<string, Promise<void>>();
  private _activeCount = new Map<string, number>();

  async acquire(scopeCid: string): Promise<() => void> {
    const prev = this._tails.get(scopeCid) || Promise.resolve();
    let releaseFn!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseFn = resolve;
    });
    const tail = prev.then(() => current);
    this._tails.set(scopeCid, tail);
    await prev;

    this._activeCount.set(scopeCid, (this._activeCount.get(scopeCid) || 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const nextCount = (this._activeCount.get(scopeCid) || 1) - 1;
      if (nextCount <= 0) this._activeCount.delete(scopeCid);
      else this._activeCount.set(scopeCid, nextCount);
      releaseFn();
      if (this._tails.get(scopeCid) === tail) {
        this._tails.delete(scopeCid);
      }
    };
  }

  /**
   * Acquire leases for multiple scopes in deterministic sorted order to prevent AB/BA deadlocks.
   */
  async acquireMany(scopeCids: Iterable<string>): Promise<() => void> {
    const uniqueSorted = Array.from(new Set(scopeCids)).sort();
    const releases: Array<() => void> = [];
    try {
      for (const cid of uniqueSorted) {
        releases.push(await this.acquire(cid));
      }
    } catch (err) {
      for (let i = releases.length - 1; i >= 0; i -= 1) {
        releases[i]();
      }
      throw err;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (let i = releases.length - 1; i >= 0; i -= 1) {
        releases[i]();
      }
    };
  }

  async withScopeLease<T>(scopeCid: string, fn: () => Promise<T>): Promise<T> {
    const release = await this.acquire(scopeCid);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  isLocked(scopeCid: string): boolean {
    return (this._activeCount.get(scopeCid) || 0) > 0;
  }

  activeScopeCount(): number {
    return this._activeCount.size;
  }
}

/**
 * In-process reference execution of a decrypt batch task using the exact same
 * `Provider.from_bytes(groupBundle)` -> `Group.load_with_group_id` ->
 * `decrypt_application_batch_deferred` -> `save_state` -> `export_group_bundle` contract
 * as `wasm_worker.ts`.
 */
export function runDecryptBatchInProcess(
  wasmModule: any,
  task: DecryptBatchTaskPayload,
): DecryptBatchTaskResult {
  if (!wasmModule?.Provider || !wasmModule?.Group) {
    throw new Error('openmls_wasm_module_unavailable');
  }
  let workerProvider: any = null;
  let group: any = null;
  try {
    const groupId = new Uint8Array(task.groupIdBytes);
    const bundleBytes = new Uint8Array(task.groupBundle);
    workerProvider = wasmModule.Provider.from_bytes(bundleBytes);
    group = wasmModule.Group.load_with_group_id(workerProvider, groupId);
    const ctArrays = task.ciphertexts.map((buf) => new Uint8Array(buf));

    const messages: OpenMlsWorkerDecryptedEntry[] = [];
    const failedItems: OpenMlsWorkerFailedEntry[] = [];
    let stoppingFailedIndex: number | undefined;
    let stoppingErrorCode: string | undefined;
    let stoppingErrorMessage: string | undefined;
    let offset = 0;

    while (offset < ctArrays.length) {
      const slice = offset === 0 ? ctArrays : ctArrays.slice(offset);
      let batchOut: any = null;
      try {
        batchOut = group.decrypt_application_batch_deferred(workerProvider, slice);
        const count: number = batchOut.len();
        for (let i = 0; i < count; i += 1) {
          const contentU8 = batchOut.content_at(i) as Uint8Array | undefined;
          const aadU8 = batchOut.aad_at(i) as Uint8Array | undefined;
          const senderIndex = Number(batchOut.sender_index_at(i) ?? 0);
          const epochVal = batchOut.epoch_at(i);
          const epoch = typeof epochVal === 'bigint' ? Number(epochVal) : Number(epochVal ?? 0);
          messages.push({
            inputIndex: offset + i,
            content: contentU8 ? toOwnedArrayBuffer(contentU8) : new ArrayBuffer(0),
            senderIndex,
            epoch,
            aad: aadU8 ? toOwnedArrayBuffer(aadU8) : new ArrayBuffer(0),
          });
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
        try { batchOut?.free?.(); } catch { /* ignore */ }
      }
    }

    let updatedGroupBundle: ArrayBuffer | null = null;
    if (messages.length > 0) {
      group.save_state(workerProvider);
      const updatedU8 = workerProvider.export_group_bundle(groupId) as Uint8Array;
      updatedGroupBundle = toOwnedArrayBuffer(updatedU8);
    }

    return {
      jobId: task.jobId,
      scopeCid: task.scopeCid,
      messages,
      ...(failedItems.length > 0 ? { failedItems } : {}),
      ...(typeof stoppingFailedIndex === 'number' ? { failedIndex: stoppingFailedIndex } : {}),
      ...(typeof stoppingErrorCode === 'string' ? { errorCode: stoppingErrorCode } : {}),
      ...(typeof stoppingErrorMessage === 'string' ? { errorMessage: stoppingErrorMessage } : {}),
      updatedGroupBundle,
    };
  } finally {
    try { group?.free?.(); } catch { /* ignore */ }
    try { workerProvider?.free?.(); } catch { /* ignore */ }
  }
}

interface ManagedBrowserWorker {
  worker: Worker;
  ready: Promise<void>;
  busy: boolean;
  dead: boolean;
  pending: Map<number, { resolve: (res: DecryptBatchTaskResult) => void; reject: (err: Error) => void }>;
}

interface QueuedDecryptTask {
  payload: DecryptBatchTaskPayload;
  priority: number;
  enqueuedOrder: number;
  resolve: (result: DecryptBatchTaskResult) => void;
  reject: (err: unknown) => void;
}

export class WasmWorkerPool {
  private _maxWorkers: number;
  private _wasmModule: any;
  private _wasmPath: string;
  private _wasmBytes: ArrayBuffer | null;
  private _workerFactory?: () => Worker;
  private _workerUrl?: string | URL;
  private _workerRunner?: DecryptWorkerRunner;
  private _scopeLease: ScopeLeaseCoordinator;

  private _activeScopeCid: string | null = null;
  private _nextJobId = 1;
  private _queue: QueuedDecryptTask[] = [];
  private _activeTasks = 0;
  private _peakActiveWorkers = 0;
  private _totalCompletedJobs = 0;
  private _inFlightScopes = new Set<string>();
  private _workers: ManagedBrowserWorker[] = [];
  private _workersUnavailable = false;
  private _loggedWorkerFallback = false;
  private _terminated = false;

  constructor(options: WasmWorkerPoolOptions = {}) {
    this._maxWorkers = clampMaxDecryptWorkers(options.maxDecryptWorkers);
    this._wasmModule = options.wasmModule ?? null;
    this._wasmPath = options.wasmPath || '/openmls_wasm_bg.wasm';
    this._wasmBytes =
      options.wasmBytes ??
      options.wasmModule?.__ermisWasmBytes ??
      getCachedOpenMlsWasmBytes(this._wasmPath);
    this._workerFactory = options.workerFactory;
    this._workerUrl = options.workerUrl;
    this._workerRunner = options.workerRunner;
    this._scopeLease = options.scopeLease || new ScopeLeaseCoordinator();
  }

  get scopeLease(): ScopeLeaseCoordinator {
    return this._scopeLease;
  }

  setWasmModule(wasmModule: any, wasmPath?: string): void {
    this._wasmModule = wasmModule;
    if (wasmPath) this._wasmPath = wasmPath;
    if (!this._wasmBytes) {
      this._wasmBytes = wasmModule?.__ermisWasmBytes ?? getCachedOpenMlsWasmBytes(this._wasmPath);
    }
  }

  getMaxDecryptWorkers(): number {
    return this._maxWorkers;
  }

  /**
   * Runtime kill-switch / concurrency cap (clamped 1..4).
   * Setting `1` terminates idle Web Workers and forces single-thread in-process execution.
   */
  setMaxDecryptWorkers(k: number): void {
    this._maxWorkers = clampMaxDecryptWorkers(k);
    if (this._maxWorkers <= 1) {
      this._trimWorkersTo(0);
    } else if (this._workers.length > this._maxWorkers) {
      this._trimWorkersTo(this._maxWorkers);
    }
    this._pump();
  }

  setActiveScope(scopeCid: string | null | undefined): void {
    this._activeScopeCid = scopeCid ? String(scopeCid) : null;
  }

  getActiveScope(): string | null {
    return this._activeScopeCid;
  }

  getStats(): WasmWorkerPoolStats {
    return {
      maxWorkers: this._maxWorkers,
      activeWorkers: this._activeTasks,
      peakActiveWorkers: this._peakActiveWorkers,
      queuedTasks: this._queue.length,
      liveBrowserWorkers: this._workers.filter((w) => !w.dead).length,
      usingBrowserWorkers: this._canSpawnBrowserWorkers(),
      totalCompletedJobs: this._totalCompletedJobs,
    };
  }

  /**
   * Submit a per-group application batch decryption task to the priority queue.
   * Caller is expected to hold the per-scope lease (or rely on pool's internal
   * per-scope guard so two queued tasks for the same scope never run concurrently).
   */
  submitDecryptBatch(input: DecryptBatchTaskInput): Promise<DecryptBatchTaskResult> {
    if (this._terminated) {
      return Promise.reject(Object.assign(new Error('WasmWorkerPool terminated'), { code: 'worker_pool_terminated' }));
    }
    const jobId = this._nextJobId++;
    const payload: DecryptBatchTaskPayload = {
      jobId,
      scopeCid: input.scopeCid,
      groupIdBytes: toOwnedArrayBuffer(input.groupIdBytes),
      groupBundle: toOwnedArrayBuffer(input.groupBundle),
      ciphertexts: input.ciphertexts.map((ct) => toOwnedArrayBuffer(ct)),
    };
    return new Promise<DecryptBatchTaskResult>((resolve, reject) => {
      this._queue.push({
        payload,
        priority: typeof input.priority === 'number' ? input.priority : 0,
        enqueuedOrder: jobId,
        resolve,
        reject,
      });
      this._pump();
    });
  }

  /**
   * Dispatch a wave of independent scope batches across the bounded pool.
   * Each scope runs in parallel up to `maxDecryptWorkers` while honoring active-scope preemption.
   */
  async decryptWave(inputs: DecryptBatchTaskInput[]): Promise<DecryptBatchTaskResult[]> {
    if (inputs.length === 0) return [];
    return Promise.all(inputs.map((input) => this.submitDecryptBatch(input)));
  }

  terminate(): void {
    this._terminated = true;
    const err = Object.assign(new Error('WasmWorkerPool terminated'), { code: 'worker_pool_terminated' });
    while (this._queue.length > 0) {
      const task = this._queue.shift()!;
      task.reject(err);
    }
    this._trimWorkersTo(0, true);
    this._inFlightScopes.clear();
  }

  private _canSpawnBrowserWorkers(): boolean {
    if (this._terminated || this._workersUnavailable) return false;
    if (this._workerRunner) return false; // Injectable test runner owns concurrency in Node.
    if (this._maxWorkers <= 1) return false;
    if (typeof Worker === 'undefined') return false;
    return Boolean(this._workerFactory || this._workerUrl);
  }

  private _trimWorkersTo(targetCount: number, forceAll = false): void {
    const keep: ManagedBrowserWorker[] = [];
    for (const entry of this._workers) {
      if (!forceAll && (entry.busy || keep.length < targetCount) && !entry.dead) {
        keep.push(entry);
        continue;
      }
      this._killBrowserWorker(entry, forceAll ? 'worker_pool_terminated' : undefined);
    }
    this._workers = keep;
  }

  private _killBrowserWorker(entry: ManagedBrowserWorker, rejectCode?: string): void {
    entry.dead = true;
    try {
      entry.worker.postMessage({ id: 0, type: 'terminate' });
    } catch {
      // ignore
    }
    try {
      entry.worker.terminate();
    } catch {
      // ignore
    }
    if (rejectCode && entry.pending.size > 0) {
      const err = Object.assign(new Error('OpenMLS decrypt worker terminated'), { code: rejectCode });
      for (const { reject } of entry.pending.values()) {
        reject(err);
      }
      entry.pending.clear();
    }
  }

  private _spawnBrowserWorker(): ManagedBrowserWorker | null {
    if (!this._canSpawnBrowserWorkers()) return null;
    let worker: Worker;
    try {
      if (this._workerFactory) {
        worker = this._workerFactory();
      } else if (this._workerUrl) {
        worker = new Worker(this._workerUrl, { type: 'module' });
      } else {
        return null;
      }
    } catch (err) {
      this._markWorkersUnavailable(err);
      return null;
    }

    const pending = new Map<number, { resolve: (res: DecryptBatchTaskResult) => void; reject: (err: Error) => void }>();
    let readyResolve!: () => void;
    let readyReject!: (err: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
    });

    const entry: ManagedBrowserWorker = { worker, ready, busy: false, dead: false, pending };
    const initJobId = this._nextJobId++;

    worker.onmessage = (event: MessageEvent<OpenMlsWorkerResponse>) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.id === initJobId) {
        if (msg.type === 'ready') {
          readyResolve();
        } else {
          const err = new Error(msg.type === 'error' ? msg.errorMessage : 'openmls_worker_init_failed');
          readyReject(err);
        }
        return;
      }
      const inflight = pending.get(msg.id);
      if (!inflight) return;
      pending.delete(msg.id);
      if (msg.type === 'decrypt_batch_result') {
        inflight.resolve({
          jobId: msg.id,
          scopeCid: msg.scopeCid,
          messages: msg.messages,
          ...(msg.failedItems && msg.failedItems.length > 0 ? { failedItems: msg.failedItems } : {}),
          failedIndex: msg.failedIndex,
          errorCode: msg.errorCode,
          errorMessage: msg.errorMessage,
          updatedGroupBundle: msg.updatedGroupBundle,
        });
      } else if (msg.type === 'error') {
        inflight.reject(
          Object.assign(new Error(msg.errorMessage || 'openmls_worker_error'), {
            code: msg.errorCode || 'openmls_worker_error',
          }),
        );
      } else {
        inflight.reject(new Error('openmls_worker_unexpected_response'));
      }
    };

    worker.onerror = (ev) => {
      entry.dead = true;
      const err = Object.assign(new Error(ev?.message || 'openmls_worker_runtime_error'), {
        code: 'openmls_worker_runtime_error',
      });
      readyReject(err);
      for (const { reject } of pending.values()) reject(err);
      pending.clear();
      this._workers = this._workers.filter((w) => w !== entry);
    };

    try {
      const cachedBytes = this._wasmBytes || getCachedOpenMlsWasmBytes(this._wasmPath);
      const expectedSha256 =
        typeof this._wasmModule?.__ermisWasmSha256 === 'string'
          ? this._wasmModule.__ermisWasmSha256
          : undefined;
      if (cachedBytes && cachedBytes.byteLength > 0) {
        const copy = cachedBytes.slice(0);
        worker.postMessage(
          {
            id: initJobId,
            type: 'init',
            wasmBytes: copy,
            ...(expectedSha256 ? { expectedSha256 } : {}),
          },
          [copy],
        );
      } else {
        worker.postMessage({
          id: initJobId,
          type: 'init',
          wasmPath: this._wasmPath,
          ...(expectedSha256 ? { expectedSha256 } : {}),
        });
      }
    } catch (err) {
      entry.dead = true;
      try { worker.terminate(); } catch { /* ignore */ }
      this._markWorkersUnavailable(err);
      return null;
    }

    this._workers.push(entry);
    return entry;
  }

  private _markWorkersUnavailable(err: unknown): void {
    this._workersUnavailable = true;
    this._trimWorkersTo(0);
    if (!this._loggedWorkerFallback) {
      this._loggedWorkerFallback = true;
      sdkLog('warn', '[MLS] Web Worker pool unavailable; falling back to in-process batch decrypt', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private _pickNextEligibleTaskIndex(): number {
    let bestIdx = -1;
    let bestIsActive = false;
    let bestPriority = -Infinity;
    let bestOrder = Infinity;

    for (let i = 0; i < this._queue.length; i += 1) {
      const item = this._queue[i];
      if (this._inFlightScopes.has(item.payload.scopeCid)) {
        continue; // Strict per-scope isolation: never run two tasks for the same scope concurrently.
      }
      const isActive = this._activeScopeCid !== null && item.payload.scopeCid === this._activeScopeCid;
      const better =
        bestIdx === -1 ||
        (isActive && !bestIsActive) ||
        (isActive === bestIsActive && item.priority > bestPriority) ||
        (isActive === bestIsActive && item.priority === bestPriority && item.enqueuedOrder < bestOrder);
      if (better) {
        bestIdx = i;
        bestIsActive = isActive;
        bestPriority = item.priority;
        bestOrder = item.enqueuedOrder;
      }
    }
    return bestIdx;
  }

  private _acquireIdleBrowserWorker(): ManagedBrowserWorker | null {
    if (!this._canSpawnBrowserWorkers()) return null;
    for (const entry of this._workers) {
      if (!entry.dead && !entry.busy) return entry;
    }
    if (this._workers.length < this._maxWorkers) {
      return this._spawnBrowserWorker();
    }
    return null;
  }

  private _pump(): void {
    if (this._terminated) return;
    while (this._activeTasks < this._maxWorkers && this._queue.length > 0) {
      const idx = this._pickNextEligibleTaskIndex();
      if (idx === -1) break;
      const task = this._queue.splice(idx, 1)[0];
      this._activeTasks += 1;
      if (this._activeTasks > this._peakActiveWorkers) {
        this._peakActiveWorkers = this._activeTasks;
      }
      this._inFlightScopes.add(task.payload.scopeCid);
      void this._executeTask(task);
    }
  }

  private async _executeTask(task: QueuedDecryptTask): Promise<void> {
    try {
      let result: DecryptBatchTaskResult;
      if (this._workerRunner) {
        result = await this._workerRunner(task.payload);
      } else if (this._canSpawnBrowserWorkers()) {
        result = await this._runOnBrowserWorkerWithFallback(task.payload);
      } else {
        // Yield a microtask so priority queue ordering & K=1 sequential bounds are deterministic.
        await Promise.resolve();
        result = runDecryptBatchInProcess(this._wasmModule, task.payload);
      }
      this._totalCompletedJobs += 1;
      task.resolve(result);
    } catch (err) {
      task.reject(err);
    } finally {
      this._inFlightScopes.delete(task.payload.scopeCid);
      this._activeTasks -= 1;
      if (!this._terminated && this._maxWorkers <= 1 && this._workers.length > 0) {
        this._trimWorkersTo(0);
      }
      this._pump();
    }
  }

  private async _runOnBrowserWorkerWithFallback(payload: DecryptBatchTaskPayload): Promise<DecryptBatchTaskResult> {
    const entry = this._acquireIdleBrowserWorker();
    if (!entry) {
      return runDecryptBatchInProcess(this._wasmModule, payload);
    }
    entry.busy = true;
    // Retain backup slices only until the worker succeeds, in case the worker crashes or CSP blocks it.
    const backupGroupId = payload.groupIdBytes.slice(0);
    const backupGroupBundle = payload.groupBundle.slice(0);
    const backupCiphertexts = payload.ciphertexts.map((buf) => buf.slice(0));
    try {
      await entry.ready;
      if (this._terminated || entry.dead) {
        throw new Error('openmls_worker_not_ready');
      }
      return await new Promise<DecryptBatchTaskResult>((resolve, reject) => {
        entry.pending.set(payload.jobId, { resolve, reject });
        const transferables: Transferable[] = [
          payload.groupIdBytes,
          payload.groupBundle,
          ...payload.ciphertexts,
        ];
        entry.worker.postMessage(
          {
            id: payload.jobId,
            type: 'decrypt_batch',
            scopeCid: payload.scopeCid,
            groupIdBytes: payload.groupIdBytes,
            groupBundle: payload.groupBundle,
            ciphertexts: payload.ciphertexts,
          },
          transferables,
        );
      });
    } catch (err) {
      if (this._terminated) throw err;
      // Worker init / CSP / crash fallback -> seamlessly execute the same batch in-process.
      this._markWorkersUnavailable(err);
      return runDecryptBatchInProcess(this._wasmModule, {
        jobId: payload.jobId,
        scopeCid: payload.scopeCid,
        groupIdBytes: backupGroupId,
        groupBundle: backupGroupBundle,
        ciphertexts: backupCiphertexts,
      });
    } finally {
      entry.busy = false;
      if (this._maxWorkers <= 1 || this._workersUnavailable || this._terminated) {
        this._killBrowserWorker(entry);
        this._workers = this._workers.filter((w) => w !== entry);
      }
    }
  }
}
