/**
 * Receive-only pre-batch OpenMLS provider checkpoint store for Web (IndexedDB `meta` store).
 *
 * Captures the pre-batch OpenMLS WASM provider bytes (`provider:${userId}:${deviceId}`) right
 * before a receive-only `saveProviderState` / `saveEncryptionSyncCheckpoint` so that if a
 * receive/offline-sync batch fails or crashes after writing provider state (before durable
 * message/cursor commit), the provider state can be atomically rolled back without burning
 * one-time MLS ratchet keys.
 *
 * **MLS Nonce-Reuse Safety Invariant**:
 * Because the Web WASM provider blob holds all groups for `(userId, deviceId)`, EVERY outbound
 * operation (`encryptMessage` / `create_message`, `addMembers`, `removeMembers`,
 * `commitPendingProposals`, `mergePendingCommit`, `externalJoin`, `rebootstrap`, `deleteGroup`)
 * MUST call `invalidateReceiveCheckpointForOutbound` BEFORE executing. That atomically increments
 * the persistent monotonic `outbound_fence` in IndexedDB and deletes any stored checkpoint,
 * making rollback across ANY outbound send or commit mathematically impossible (0% AEAD nonce
 * reuse risk).
 */

export interface WebReceiveCheckpointMetadata {
  scope_cid: string;
  user_id: string;
  device_id: string;
  provider_revision: string | null;
  outbound_fence: number;
  created_at: number;
}

export interface WebReceiveCheckpointRecord extends WebReceiveCheckpointMetadata {
  provider_bytes: Uint8Array;
}

export interface WebReceiveRollbackResult {
  rolledBack: boolean;
  reason?: 'no_checkpoint' | 'outbound_fence_advanced' | 'scope_mismatch' | 'invalid_snapshot';
  provider_bytes?: Uint8Array;
  provider_revision?: string;
}

export const RECEIVE_CHECKPOINT_META_PREFIX = 'mls_receive_checkpoint:v1:';
export const RECEIVE_OUTBOUND_FENCE_META_PREFIX = 'mls_receive_outbound_fence:v1:';

export function receiveCheckpointKey(userId: string, deviceId: string): string {
  return `${RECEIVE_CHECKPOINT_META_PREFIX}${userId}:${deviceId}`;
}

export function receiveGlobalOutboundFenceKey(userId: string, deviceId: string): string {
  return `${RECEIVE_OUTBOUND_FENCE_META_PREFIX}${userId}:${deviceId}`;
}

export function receiveScopeOutboundFenceKey(userId: string, deviceId: string, scopeCid: string): string {
  return `${RECEIVE_OUTBOUND_FENCE_META_PREFIX}${userId}:${deviceId}:${scopeCid}`;
}

export function readNumericFence(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function isValidReceiveCheckpointRecord(value: unknown): value is WebReceiveCheckpointRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<WebReceiveCheckpointRecord>;
  return (
    typeof r.scope_cid === 'string' &&
    r.scope_cid.length > 0 &&
    typeof r.user_id === 'string' &&
    r.user_id.length > 0 &&
    typeof r.device_id === 'string' &&
    r.device_id.length > 0 &&
    (r.provider_revision === null || typeof r.provider_revision === 'string') &&
    typeof r.outbound_fence === 'number' &&
    Number.isSafeInteger(r.outbound_fence) &&
    r.outbound_fence >= 0 &&
    r.provider_bytes instanceof Uint8Array &&
    r.provider_bytes.byteLength > 0 &&
    typeof r.created_at === 'number'
  );
}
