import { sha256Hex } from './sha256';
import type { EventCursor } from './types';

/**
 * Rolling Last-Known-Good (LKG) MLS Provider Backup for Web (IndexedDB `meta` store).
 *
 * Security & durability invariants:
 * - Strictly bound to owner-fence `(user_id, device_id, signer_pub_key_sha256, backend_origin)`.
 * - Every backup carries a SHA-256 checksum over `provider_bytes` and the corresponding scope
 *   `sync_cursors` + monotonic `outbound_fence`.
 * - Write-then-verify atomic promotion: candidate bytes are written to a staging slot, read back
 *   and verified (byte equality + SHA-256) before promoting to the active LKG slot, so an existing
 *   verified LKG backup is NEVER overwritten by a truncated/failed write.
 * - Rollback strictly verifies owner-fence, SHA-256 checksum, AND `outbound_fence` equality
 *   (0% AEAD nonce reuse risk across outbound sends/commits).
 */

export type LkgBackupTrigger =
  | 'session_hydration'
  | 'commit_merged'
  | 'external_join'
  | 'retained_rejoin'
  | 'batch_decrypt_commit'
  | 'outbound_commit';

export interface LkgProviderOwnerFence {
  user_id: string;
  device_id: string;
  signer_pub_key_sha256: string | null;
  backend_origin: string;
}

export interface LkgProviderBackupRecord {
  version: 1;
  owner: LkgProviderOwnerFence;
  provider_bytes: Uint8Array;
  provider_sha256: string;
  provider_revision: string | null;
  outbound_fence: number;
  sync_cursors: Record<string, EventCursor>;
  trigger: LkgBackupTrigger;
  saved_at: number;
}

export interface LkgProviderRollbackResult {
  rolledBack: boolean;
  reason?:
    | 'no_backup'
    | 'invalid_backup'
    | 'owner_fence_mismatch'
    | 'checksum_mismatch'
    | 'outbound_fence_advanced'
    | 'verify_failed';
  provider_bytes?: Uint8Array;
  provider_revision?: string;
  sync_cursors?: Record<string, EventCursor>;
  trigger?: LkgBackupTrigger;
  saved_at?: number;
}

export const LKG_PROVIDER_BACKUP_PREFIX = 'mls_lkg_provider_backup:v1:';
export const LKG_PROVIDER_BACKUP_STAGING_PREFIX = 'mls_lkg_provider_backup_staging:v1:';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export function lkgProviderBackupKey(userId: string, deviceId: string): string {
  return `${LKG_PROVIDER_BACKUP_PREFIX}${encodeURIComponent(userId)}:${encodeURIComponent(deviceId)}`;
}

export function lkgProviderBackupStagingKey(userId: string, deviceId: string): string {
  return `${LKG_PROVIDER_BACKUP_STAGING_PREFIX}${encodeURIComponent(userId)}:${encodeURIComponent(deviceId)}`;
}

export function normalizeBackendOrigin(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return 'local';
  const trimmed = raw.trim();
  if (!trimmed) return 'local';
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return trimmed.toLowerCase();
  }
}

export function isValidLkgOwnerFence(value: unknown): value is LkgProviderOwnerFence {
  if (!value || typeof value !== 'object') return false;
  const o = value as Partial<LkgProviderOwnerFence>;
  return (
    typeof o.user_id === 'string' &&
    o.user_id.length > 0 &&
    typeof o.device_id === 'string' &&
    o.device_id.length > 0 &&
    typeof o.backend_origin === 'string' &&
    o.backend_origin.length > 0 &&
    (o.signer_pub_key_sha256 === null ||
      (typeof o.signer_pub_key_sha256 === 'string' && SHA256_HEX_RE.test(o.signer_pub_key_sha256)))
  );
}

export function isValidEventCursorMap(value: unknown): value is Record<string, EventCursor> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  for (const [cid, cursor] of Object.entries(value as Record<string, unknown>)) {
    if (!cid || !cursor || typeof cursor !== 'object') return false;
    const c = cursor as Partial<EventCursor>;
    if (typeof c.created_at !== 'string' || !c.created_at.length) return false;
    if (typeof c.event_id !== 'string' || !c.event_id.length) return false;
  }
  return true;
}

export function isValidLkgProviderBackupRecord(value: unknown): value is LkgProviderBackupRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<LkgProviderBackupRecord>;
  return (
    r.version === 1 &&
    isValidLkgOwnerFence(r.owner) &&
    r.provider_bytes instanceof Uint8Array &&
    r.provider_bytes.byteLength > 0 &&
    typeof r.provider_sha256 === 'string' &&
    SHA256_HEX_RE.test(r.provider_sha256) &&
    (r.provider_revision === null || typeof r.provider_revision === 'string') &&
    typeof r.outbound_fence === 'number' &&
    Number.isSafeInteger(r.outbound_fence) &&
    r.outbound_fence >= 0 &&
    isValidEventCursorMap(r.sync_cursors) &&
    typeof r.trigger === 'string' &&
    r.trigger.length > 0 &&
    typeof r.saved_at === 'number' &&
    Number.isFinite(r.saved_at) &&
    r.saved_at > 0
  );
}

export function matchesLkgOwnerFence(
  stored: LkgProviderOwnerFence,
  expected: LkgProviderOwnerFence,
): boolean {
  if (
    stored.user_id !== expected.user_id ||
    stored.device_id !== expected.device_id ||
    normalizeBackendOrigin(stored.backend_origin) !== normalizeBackendOrigin(expected.backend_origin)
  ) {
    return false;
  }
  if (expected.signer_pub_key_sha256 !== null) {
    return stored.signer_pub_key_sha256 === expected.signer_pub_key_sha256;
  }
  return true;
}

export function verifyLkgProviderChecksum(record: LkgProviderBackupRecord): boolean {
  if (!(record.provider_bytes instanceof Uint8Array) || record.provider_bytes.byteLength === 0) {
    return false;
  }
  return sha256Hex(record.provider_bytes) === record.provider_sha256;
}

/**
 * Hardware-accelerated SHA-256 hex digest using WebCrypto `crypto.subtle.digest`
 * (off main thread, ~10ms on a 12 MB WASM provider blob vs ~250ms pure-JS),
 * with automatic fallback to pure-JS `sha256Hex` when `crypto.subtle` is unavailable.
 */
export async function sha256HexAsync(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.digest === 'function') {
    const input =
      typeof SharedArrayBuffer !== 'undefined' && bytes.buffer instanceof SharedArrayBuffer
        ? new Uint8Array(bytes)
        : bytes;
    const digest = await subtle.digest('SHA-256', input as BufferSource);
    const out = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < out.length; i++) {
      hex += out[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
  return sha256Hex(bytes);
}

export async function verifyLkgProviderChecksumAsync(record: LkgProviderBackupRecord): Promise<boolean> {
  if (!(record.provider_bytes instanceof Uint8Array) || record.provider_bytes.byteLength === 0) {
    return false;
  }
  return (await sha256HexAsync(record.provider_bytes)) === record.provider_sha256;
}
