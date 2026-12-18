import type {ChannelEvidenceBase, ChannelEvidenceWork} from "./channel_recovery";
import type {GroupInfoWork, GroupInfoWorkOwner, GroupInfoWorkChange, GroupInfoWorkPage, GroupInfoWorkAdmission, GroupInfoWorkScope} from './group_info_work';
import type {MlsReadyBase, MlsReadyCheckpoint, ValidationAckWorkBase, ValidationAdmissionWorkChange} from './common_state';
import type {RecoveryDiscoveryWork, RecoveryDiscoveryOwner, RecoveryDiscoveryChange} from './discovery_work';
/**
 * Public type contracts for Ermis encrypted messaging.
 *
 * Keep runtime implementations in api.ts, manager.ts, and storage.ts.
 * This file is type-only so customer-facing contracts can be imported from
 * `@ermis-network/ermis-chat-sdk/encryption` without coupling to internals.
 */

import type { APIResponse, E2eeRecoveryPolicy, SyncStateRecord } from '../types';
import type { E2eeAttachmentCryptoProvider } from './attachment_crypto_provider';
import type { MlsAcceptanceContext } from './acceptance_context';
import type { RecoveryControlCheckpoint } from './recovery_control';
import type {GroupInfoValidationAckCheckpoint,GroupInfoValidationAdmission} from './validation_ack';

// ============================================================
// Storage Adapter Interface
// ============================================================

export interface StoredMessage {
  // Core identity
  id: string;
  cid: string;
  /** 'mls' for encrypted E2EE messages, 'standard' for plaintext (system messages, etc.) */
  content_type: 'mls' | 'standard';
  /** Message type: 'regular' | 'reply' | 'system' etc. */
  type: string;
  created_at: string;
  updated_at?: string;
  // Sender
  user_id: string;
  user?: { id: string; name?: string; image?: string; [key: string]: unknown };

  // Decrypted content (MessageContent::Standard)
  text: string;
  /** SHA-256 of the exact MLS ciphertext that produced this cached plaintext. */
  mls_ciphertext_hash?: string;
  /** Identifies an atomic provider/plaintext write; publication still requires exact readback. */
  mls_application_checkpoint_version?: 1;
  /** SHA-256 of canonical contextual AAD (empty bytes when there is none). */
  mls_aad_sha256?: string;
  attachments?: unknown[];
  sticker_url?: string;
  poll_type?: string;
  poll_choice_counts?: Record<string, number>;
  latest_poll_choices?: unknown[];
  allow_change_choice?: boolean;
  poll_closed?: boolean;
  is_edited?: boolean;
  old_texts?: Array<{ text: string; created_at: string }>;

  // Thread / reply routing
  parent_id?: string;
  quoted_message_id?: string;
  quoted_message?: unknown;

  // Notification metadata
  mentioned_users?: string[];
  mentioned_all?: boolean;
  /** Canonical authenticated envelope fields retained for full-snapshot edits. */
  e2ee_attachment_ids?: string[];
  forward_cid?: string;
  forward_message_id?: string;
  forward_parent_cid?: string;

  // State
  pinned?: boolean;
  pinned_at?: string;
  reaction_counts?: Record<string, number>;
  latest_reactions?: unknown[];

  // Event Sourcing (offline pagination & sync)
  /** Message position in channel (only increments on new messages) */
  msg_seq?: number;
  /** Last event_seq that affected this message (for idempotency) */
  last_event_seq?: number;
  /** Soft-delete timestamp */
  deleted_at?: string;
  /** Display classification from server query */
  display_type?: 'normal' | 'deleted' | 'unavailable';

  // Catch-all for future fields
  [key: string]: unknown;
}

export interface PendingE2eeSnapshot {
  cid: string;
  e2ee_group_id?: string;
  event_type: 'application' | 'message_updated';
  message_id: string;
  msg_seq?: number;
  mls_epoch?: number;
  ciphertext_hash?: string;
  aad?: Record<string, unknown>;
  message: Record<string, unknown>;
  version: string;
  received_cursor?: string;
  event_time?: string;
}

export interface RemovedSyncCursor {
  removed_at: string;
  event_id: string;
}

export interface EventCursor {
  created_at: string;
  event_id: string;
}

export type ChannelRepairStatus = 'healthy' | 'replaying' | 'replay_failed' | 'reset_available' | 'resetting';

export interface ChannelRepairState {
  scope_cid: string;
  status: ChannelRepairStatus;
  fail_count: number;
  last_safe_cursor?: EventCursor;
  last_attempted_cursor?: EventCursor;
  last_committed_cursor?: EventCursor;
  local_epoch?: number;
  max_observed_epoch?: number;
  last_error?: string;
  updated_at: number;
}
export type ExternalJoinReadinessStatus = 'pending_external_join' | 'joined_external';
export interface ExternalJoinReadinessState {
  cid: string;
  status: ExternalJoinReadinessStatus;
  reason: 'NoMatchingKeyPackage' | 'active_member_recovery' | 'manual_external_join';
  welcome_epoch?: number;
  welcome_generation?: number;
  welcome_event_cursor?: EventCursor;
  first_decryptable_epoch?: number;
  updated_at: number;
}
/** Local concurrency fence; never authorization or an MLS generation. */
export interface ProviderWriteGuard {
  expected_revision: string | null;
  next_revision: string;
}
export interface ProviderStorageCheckpoint {
  provider_bytes: Uint8Array | null;
  revision: string | null;
}

export interface JoinPersistenceCheckpoint {
  /** CAS provider and all accompanying metadata in the same transaction. */
  provider_write_guard?: ProviderWriteGuard;
  user_id: string;
  device_id: string;
  provider_bytes: Uint8Array;
  cid: string;
  /** `null` means a successful Welcome cleared any earlier fallback state. */
  readiness: ExternalJoinReadinessState | null;
  generation?: MlsGroupGenerationMarker;
  /** Written in the same transaction as provider/group/readiness activation. */
  welcome_dispositions?: WelcomeRecoveryCheckpoint[];
}

/** Public local evidence, scoped to one canonical Welcome and persisted identity. */
export interface WelcomeRecoveryCheckpoint {
  version: 1;
  user_id: string;
  device_id: string;
  signing_identity_sha256: string;
  cid: string;
  event_cursor: EventCursor;
  group_generation: number;
  epoch: number;
  payload_sha256: string;
  status: 'pending_external_join' | 'applied' | 'superseded_by_recovery' | 'authored' | 'superseded_by_generation';
  checkpoint?: {
    provider_sha256: string;
    marker: MlsGroupGenerationMarker;
    receipt?: ExternalJoinReceipt;
    generation_receipt?: Pick<MlsRebootstrapReceipt, 'operation_id' | 'state' | 'expected_generation' | 'current_generation' | 'current_epoch' | 'group_id' | 'membership_version' | 'activated_at'> & {version: 1; cid: string};
    authored_device_id?: string;
    ratchet_tree_sha256?: string;
    /** New accepted membership and the retired fence superseded by this Welcome. */
    rejoin?: {
      previous_marker: MlsGroupGenerationMarker;
      removal: unknown;
      membership_created_at: string;
      canonical_epoch: number;
    };
  };
}

/** Private base/candidate remain only in the account's local provider store. */
export interface ExternalJoinCandidateCheckpoint {
  version: 1;
  cid: string;
  user_id: string;
  device_id: string;
  signing_identity_sha256: string;
  base_provider_bytes: Uint8Array;
  base_sha256: string;
  candidate_provider_bytes: Uint8Array;
  candidate_sha256: string;
  marker: MlsGroupGenerationMarker;
  body: Omit<ExternalJoinRequest, 'group_info'> & { operation_id: string; group_info?: Uint8Array };
  /** Absent only on retained pre-DEC084 candidates. */
  group_info_sha256?: string;
  commit_sha256: string;
  channel_type: string;
  channel_id: string;
  created_at: number;
  /** Optional sharded v2 metadata allowing O(1) group-bundle activation without monolithic provider dumps. */
  sharded_v2?: {
    group_key: string;
    group_id: Uint8Array;
    group_bundle: Uint8Array;
    group_sha256: string;
    account_sha256: string;
  };
}

export interface ExternalJoinReceipt {
  version: 1;
  operation_id: string;
  cid: string;
  state: 'accepted' | 'rejected' | 'outcome_unknown';
  delivery_pending: boolean;
  group_generation: number | null;
  epoch: number | null;
  group_id: Uint8Array | null;
  commit_sha256: string | null;
  group_info_sha256?: string | null;
  event_id: string | null;
  acceptance_context: MlsAcceptanceContext | null;
  rejection_reason?: 'head_conflict';
  rejected_at?: string;
}

export interface MlsGroupGenerationMarker {
  cid: string;
  group_generation: number;
  group_id: Uint8Array | null;
  current_epoch: number;
  status: 'active' | 'candidate' | 'historical';
  operation_id?: string;
  welcome_created_at?: string;
  updated_at: number;
}

export interface MlsRebootstrapCandidateCheckpoint {
  provider_write_guard?: ProviderWriteGuard;
  user_id: string;
  device_id: string;
  provider_bytes: Uint8Array;
  marker: MlsGroupGenerationMarker;
  claim: MlsRebootstrapClaimResponse;
  completion: CompleteMlsRebootstrapRequest;
}
export interface MlsRebootstrapClaimIntent {
  user_id: string;
  device_id: string;
  cid: string;
  operation_key: string;
  expected_generation: number;
  expected_epoch: number;
  protocol_version: 1;
  created_at: number;
}
export interface EncryptionSyncCheckpoint {
  /** CAS provider and all accompanying metadata in the same transaction. */
  provider_write_guard?: ProviderWriteGuard;
  user_id: string;
  device_id: string;
  provider_bytes: Uint8Array;
  scope_cursors?: Record<string, EventCursor>;
  pending_snapshots?: Record<string, PendingE2eeSnapshot[]>;
  repair_states?: ChannelRepairState[];
  /** Outbound ciphertext and its provider ratchet commit in the same transaction. */
  pending_sends?: PendingE2eeSendRecord[];
  /** Ephemeral exact predecessor read set, compared in the private-ratchet transaction. */
  pending_send_guards?: Record<string, PendingE2eeSendRecord | null>;
}

export type ArchiveScope = 'account_owned' | 'group_sponsored';

export interface PendingArchiveUpload {
  cid: string;
  group_generation: number;
  channel_type: string;
  channel_id: string;
  epoch: number;
  scope: ArchiveScope;
  upload: unknown;
  retry_count: number;
  created_at: number;
  /** Missing on legacy rows means queued. Permission denial requires explicit retry. */
  status?: 'queued' | 'permission_denied';
  last_error_code?: number;
}

export interface PendingDeferredArchive {
  cid: string;
  group_generation: number;
  channel_type: string;
  channel_id: string;
  epoch: number;
  scope: 'account_owned';
  archive_blob_id: string;
  encrypted_archive: {
    ciphertext: Uint8Array;
    nonce: Uint8Array;
    aead_aad: Uint8Array;
  };
  snapshot: {
    snapshot_bytes: Uint8Array;
    snapshot_hash: string;
  };
  encrypted_adk: {
    ciphertext: Uint8Array;
    nonce: Uint8Array;
  };
  retry_count: number;
  created_at: number;
  updated_at: number;
}

export type ArchiveAckStatus = 'uploaded' | 'idempotent' | 'duplicate_cap';

export interface ArchiveAckRecord {
  cid: string;
  group_generation: number;
  epoch: number;
  scope: ArchiveScope;
  coverage_key: string;
  recovery_key_id?: string;
  recipient_set_hash?: string;
  status: ArchiveAckStatus;
  archive_blob_id?: string;
  updated_at: number;
}

export type ArchiveMaterializationStatus = 'pending' | 'uploaded' | 'terminal' | 'unsupported';

export interface EpochArchiveCheckpoint {
  scope_cid: string;
  /** Missing legacy checkpoints are generation 0. */
  group_generation: number;
  channel_type: string;
  channel_id: string;
  epoch: number;
  encrypted_archive_bytes: {
    ciphertext: Uint8Array;
    nonce: Uint8Array;
  };
  snapshot: {
    snapshot_bytes: Uint8Array;
    snapshot_hash: string;
  };
  sponsor_role: 'primary' | 'backup';
  primary_user_id?: string;
  sponsored_rewrap_count?: number;
  materialization: Partial<Record<ArchiveScope, ArchiveMaterializationStatus>>;
  coverage_degraded?: boolean;
  /** Preserve protected epoch material when the server refuses this epoch. */
  permission_denied?: boolean;
  last_error?: string;
  captured_at: number;
  updated_at: number;
}

export type RestoreStatus = 'pending' | 'running' | 'partial' | 'done' | 'done_with_gaps' | 'failed';

export type RestorePermanentGapReason =
  | 'no_archive'
  | 'no_matching_wrap'
  | 'missing_snapshot'
  | 'expired_restore_window'
  | 'decrypt_error';

export type RestoreTransientFailureReason = 'network_error' | 'server_error' | 'decrypt_error';

export type RepairIssueReason =
  | RestorePermanentGapReason
  | RestoreTransientFailureReason
  | 'forward_secrecy_consumed'
  | 'missing_local_snapshot'
  | 'legacy_epoch_failure';

export type RepairIssueStatus = 'retryable' | 'blocked' | 'terminal';

export interface RepairIssue {
  cid: string;
  message_id: string;
  message_version: string;
  mls_epoch?: number;
  encrypted_message?: Record<string, unknown>;
  created_at?: string;
  reason: RepairIssueReason;
  status: RepairIssueStatus;
  retry_count: number;
  max_retries: number;
  last_attempt_at?: number;
  updated_at: number;
}

export interface RestoreProgressRecord {
  device_id: string;
  cid: string;
  group_generation: number;
  user_id: string;
  channel_type: string;
  channel_id: string;
  status: RestoreStatus;
  requires_user_action?: 'unlock_recovery_vault';
  target_epochs?: number[];
  completed_epochs: number[];
  permanent_gaps: Array<{
    epoch: number;
    reason: RestorePermanentGapReason;
    updated_at: number;
  }>;
  transient_failures: Array<{
    epoch: number;
    reason: RestoreTransientFailureReason;
    retry_count: number;
    max_retries: number;
    updated_at: number;
  }>;
  repair_issues?: RepairIssue[];
  last_checked_at: number;
  updated_at: number;
}

/**
 * Platform-agnostic storage adapter for encryption state.
 *
 * Implement this interface to provide custom storage (e.g., SQLite for React Native).
 * The default `IndexedDBEncryptionStorage` uses browser IndexedDB.
 *
 * NOTE: `getDeviceId()` is a GLOBAL (per-browser) operation and does NOT
 * require a userId — it identifies the physical device, not the user.
 */
/** Device-local staged Commit. Never infer acceptance from a server epoch alone. */
export interface PendingMlsMutation {
  cid: string;
  expected_epoch: number;
  group_generation: number;
  group_id: Uint8Array | null;
  commit: Uint8Array;
  ghost_user_ids: string[];
  accepted: boolean;
  /** Only an in-memory retry hint; the acceptance checkpoint precedes merge. */
  merged?: boolean;
  request: {
    kind: 'rotation' | 'add' | 'remove' | 'eviction' | 'topic_add' | 'bootstrap_channel' | 'bootstrap_topic' | 'enable' | 'topic_join' | 'external_join';
    channel_type: string;
    channel_id: string;
    target_user_ids: string[];
    body: Record<string, unknown>;
    /** Bound complete creation request; preparation alone cannot create a channel. */
    query_path?: string;
    query_body?: Record<string, unknown>;
  };
}

/** Initial signer import/create; provider and identity belong to one durable base. */
export interface IdentityCheckpoint {
  user_id: string;
  device_id: string;
  provider_bytes: Uint8Array;
  provider_write_guard: ProviderWriteGuard;
  identity_bytes: Uint8Array;
  expected_identity: Uint8Array | null;
}

/** Exact CID cleanup read set; preserved obligations are never rejection evidence. */
export interface MlsCleanupState {
  marker: unknown;
  metadata: Record<string, unknown>;
  pending_sends: PendingE2eeSendRecord[];
}
export interface MlsCleanupCheckpoint {
  user_id: string;
  device_id: string;
  cid: string;
  provider_bytes: Uint8Array;
  provider_write_guard: ProviderWriteGuard;
  expected: MlsCleanupState;
  marker: MlsGroupGenerationMarker;
  removal: {kind: 'owner_request' | 'canonical_removal'; event_id?: string; removed_at?: string; expected_generation?: number;
    group_generation: number; group_id: Uint8Array | null};
}
/** Opaque in-memory owner guard, captured before a removal's HTTP/await. */
export interface MlsCleanupOwner { cid: string; assertCurrent(): void; }

export interface MlsMutationCheckpoint {
  /** Settlement CAS: compare both values before any write in this transaction. */
  expected_mutation?: { marker: unknown; pending: PendingMlsMutation | null };
  /** CAS provider and all accompanying metadata in the same transaction. */
  provider_write_guard?: ProviderWriteGuard;
  user_id: string;
  device_id: string;
  provider_bytes: Uint8Array;
  cid: string;
  marker: unknown;
  pending: PendingMlsMutation | null;
  /** When supplied, update join readiness in this same atomic checkpoint. */
  readiness?: ExternalJoinReadinessState | null;
  /** When supplied, persist the validated external-join receipt atomically alongside readiness. */
  external_join_receipt?: ExternalJoinReceipt | null;
}

/** Application-only ratchet and exact plaintext committed under one provider CAS. */
export interface ApplicationReceiveCheckpoint {
  user_id: string;
  device_id: string;
  provider_bytes: Uint8Array;
  provider_write_guard: ProviderWriteGuard;
  message: StoredMessage;
}

/** Batched application-only ratchet and plaintexts committed under one provider CAS. */
export interface ApplicationReceiveBatchCheckpoint {
  user_id: string;
  device_id: string;
  provider_bytes: Uint8Array;
  provider_write_guard: ProviderWriteGuard;
  messages: StoredMessage[];
}

/** Per-group sharded MLS storage record persisted in IndexedDB `mls_group_states`. */
export interface ShardedGroupStateRecord {
  user_id: string;
  device_id: string;
  /** Canonical lowercase hex encoding of raw MLS `group_id` bytes (never collides across generations/prefixes). */
  group_key: string;
  group_id: Uint8Array;
  cid?: string;
  bytes: Uint8Array;
  sha256: string;
  revision: string | null;
  updated_at: number;
}

/** Authoritative metadata marker for IndexedDB v2 per-group sharded provider storage. */
export interface ShardedProviderMeta {
  version: 2;
  active: true;
  /** Matches `provider_revision:${userId}:${deviceId}` whenever sharded v2 is authoritative & current. */
  revision: string | null;
  group_keys: string[];
  account_sha256: string;
  group_sha256s: Record<string, string>;
  migrated_at: number;
  updated_at: number;
}

/** Verbatim monolithic v1 backup retained before activating v2 sharding. */
export interface ShardedProviderBackupRecord {
  version: 1;
  user_id: string;
  device_id: string;
  provider_bytes: Uint8Array;
  sha256: string;
  revision: string | null;
  backed_up_at: number;
}

/** One mutated group shard in an incremental v2 batch checkpoint (~7-25 KB/group). */
export interface ShardedGroupBundleUpdate {
  group_key: string;
  group_id: Uint8Array;
  cid?: string;
  bytes: Uint8Array;
  sha256: string;
}

/** Atomic sharded v2 receive checkpoint: mutated group shards + decoded plaintexts + optional cursors/account bundle. */
export interface ShardedGroupBatchCheckpoint {
  user_id: string;
  device_id: string;
  provider_write_guard: ProviderWriteGuard;
  group_updates: ShardedGroupBundleUpdate[];
  deleted_group_keys?: string[];
  account_bundle?: Uint8Array;
  account_sha256?: string;
  messages: StoredMessage[];
  scope_cursors?: Record<string, EventCursor>;
  marker?: MlsGroupGenerationMarker;
  pending_mutation?: { cid: string; pending: PendingMlsMutation | null };
}

/** Atomic sharded v2 metadata-only sync checkpoint (cursors / pending snapshots / repair states without 15 MB rewrite). */
export interface ShardedSyncMetadataCheckpoint {
  user_id: string;
  device_id: string;
  provider_write_guard: ProviderWriteGuard;
  scope_cursors?: Record<string, EventCursor>;
  pending_snapshots?: Record<string, PendingE2eeSnapshot[]>;
  repair_states?: ChannelRepairState[];
}

/** Delta synchronization applied to sharded v2 after a rare monolithic protocol/account commit. */
export interface ShardedProviderDelta {
  revision: string | null;
  account_bundle?: Uint8Array;
  account_sha256: string;
  updated_groups: ShardedGroupBundleUpdate[];
  deleted_group_keys: string[];
  all_group_keys: string[];
  all_group_sha256s: Record<string, string>;
}

export type ShardedProviderLoadResult =
  | {
      mode: 'sharded';
      meta: ShardedProviderMeta;
      account_bundle: Uint8Array;
      groups: ShardedGroupStateRecord[];
      revision: string | null;
      identity_bytes: Uint8Array | null;
    }
  | {
      mode: 'monolithic';
      provider_bytes: Uint8Array | null;
      revision: string | null;
      identity_bytes: Uint8Array | null;
      sharded_meta: ShardedProviderMeta | null;
    };

export interface ShardedMigrationResult {
  migrated: boolean;
  alreadySharded?: boolean;
  rolledBack?: boolean;
  corruptSource?: boolean;
  groupCount: number;
  revision: string | null;
  meta?: ShardedProviderMeta;
  account_sha256?: string;
  group_sha256s?: Record<string, string>;
  error?: string;
}

export interface ShardedExternalJoinWitness {
  accepted: ExternalJoinReceipt | null;
  rejected: ExternalJoinReceipt | null;
  welcome_primary: Record<string, WelcomeRecoveryCheckpoint>;
  welcome_pending: Record<string, WelcomeRecoveryCheckpoint>;
  welcome_history_work?: import('./welcome_history').WelcomeHistoryWorkBase;
}

export interface ShardedMlsReadyBase {
  account_bundle: Uint8Array | null;
  group_bundle: Uint8Array | null;
  group_key: string;
  sharded_revision: string | null;
  revision: string | null;
  identity_bytes: Uint8Array | null;
  cleanup: MlsCleanupState;
  control: RecoveryControlCheckpoint | null;
  ack: GroupInfoValidationAckCheckpoint | null;
  admission: GroupInfoValidationAdmission | null;
  admission_pending: GroupInfoValidationAdmission | null;
  admission_paused: { job_id: string; reason: 'manual_intervention_required' } | null;
  ready: import('./common_state').E2eeStateSnapshot | null;
  external_join_witness?: ShardedExternalJoinWitness | null;
}

export interface ShardedMlsReadyCheckpoint {
  user_id: string;
  device_id: string;
  cid: string;
  group_key: string;
  expected: ShardedMlsReadyBase;
  provider_write_guard: ProviderWriteGuard;
  snapshot: import('./common_state').MlsReadyCheckpoint['snapshot'];
  admission: GroupInfoValidationAdmission | null;
  provider_observation: true;
}

export interface ShardedIdentityCheckpoint {
  account_bundle: Uint8Array | null;
  account_sha256: string | null;
  sharded_revision: string | null;
  revision: string | null;
  identity_bytes: Uint8Array | null;
}

export interface ShardedExternalJoinBase {
  account_bundle: Uint8Array | null;
  account_sha256: string | null;
  sharded_revision: string | null;
  revision: string | null;
  identity_bytes: Uint8Array | null;
  cleanup: MlsCleanupState;
  control: RecoveryControlCheckpoint | null;
  accepted: ExternalJoinReceipt | null;
  rejected: ExternalJoinReceipt | null;
  welcome_primary: Record<string, WelcomeRecoveryCheckpoint>;
  welcome_pending: Record<string, WelcomeRecoveryCheckpoint>;
  welcome_history_work?: import('./welcome_history').WelcomeHistoryWorkBase;
}

export type ShardedExternalJoinWorkChange =
  | { kind: 'record_active_member_recovery'; updated_at: number }
  | { kind: 'save_recovery_control'; next: RecoveryControlCheckpoint }
  | { kind: 'prepare'; candidate: ExternalJoinCandidateCheckpoint }
  | { kind: 'reject'; candidate: ExternalJoinCandidateCheckpoint; receipt: ExternalJoinReceipt }
  | {
      kind: 'activate';
      candidate: ExternalJoinCandidateCheckpoint;
      receipt: ExternalJoinReceipt;
      provider_write_guard: ProviderWriteGuard;
      generation: MlsGroupGenerationMarker;
      readiness: ExternalJoinReadinessState;
      group_key: string;
      group_id: Uint8Array;
      group_bundle: Uint8Array;
      group_sha256: string;
      welcome_dispositions?: WelcomeRecoveryCheckpoint[];
    };

export interface EncryptionStorageAdapter {
  /** Local storage connection/format owner. A versionchange retires captured continuations. */
  readonly storageScopeRevision?: unknown;
  readonly welcomeHistoryCheckpointVersion?: 1;
  readonly welcomeHistoryWorkVersion?: 1;
  subscribeWelcomeHistoryWork?(deviceId: string, listener: () => void): () => void;
  loadWelcomeHistoryWork?(user: string, device: string, cid: string): Promise<import('./welcome_history').WelcomeHistoryWorkBase>;
  saveWelcomeHistoryWork?(user: string, device: string, cid: string, expected: import('./welcome_history').WelcomeHistoryWorkBase,
    continuation: import('./welcome_history').WelcomeHistoryContinuation, now: number): Promise<import('./welcome_history').WelcomeHistoryWorkBase>;
  takeWelcomeHistoryWorkPage?(user: string, device: string, owner: import('./recovery_work').RecoveryWorkOwner,
    assertOwner: () => void, now: number): Promise<import('./welcome_history').WelcomeHistoryWorkSelection>;
  compactWelcomeHistory?(userId: string, deviceId: string, cid: string, continuation: import('./welcome_history').WelcomeHistoryContinuation): Promise<import('./welcome_history').WelcomeHistoryPage>;

  // ---- Device ID (global, per-browser) ----
  getDeviceId(): Promise<string>;

  // ---- Identity ----
  saveIdentity(userId: string, deviceId: string, identityBytes: Uint8Array): Promise<void>;
  loadIdentity(userId: string, deviceId: string): Promise<Uint8Array | null>;
  identityCheckpointVersion?: 1;
  loadIdentityCheckpoint?(userId: string, deviceId: string): Promise<ProviderStorageCheckpoint & {identity_bytes: Uint8Array | null}>;
  saveIdentityCheckpoint?(checkpoint: IdentityCheckpoint): Promise<void>;
  verifyIdentityCheckpoint?(checkpoint: IdentityCheckpoint): Promise<boolean>;

  mlsCleanupCheckpointVersion?: 1;
  loadMlsCleanupState?(cid: string): Promise<MlsCleanupState>;
  saveMlsCleanupCheckpoint?(checkpoint: MlsCleanupCheckpoint, assertOwner: () => void): Promise<void>;
  verifyMlsCleanupCheckpoint?(checkpoint: MlsCleanupCheckpoint): Promise<boolean>;

  // ---- Messages ----
  saveMessage(message: StoredMessage): Promise<void>;
  /** Advertise only when both atomic receive and consistent exact readback are implemented. */
  applicationReceiveCheckpointVersion?: 1;
  saveApplicationReceiveCheckpoint?(checkpoint: ApplicationReceiveCheckpoint): Promise<void>;
  verifyApplicationReceiveCheckpoint?(checkpoint: ApplicationReceiveCheckpoint): Promise<boolean>;
  saveApplicationReceiveBatchCheckpoint?(checkpoint: ApplicationReceiveBatchCheckpoint): Promise<void>;
  verifyApplicationReceiveBatchCheckpoint?(checkpoint: ApplicationReceiveBatchCheckpoint): Promise<boolean>;
  loadTerminalUnavailableMessages?(cid: string): Promise<string[]>;
  saveTerminalUnavailableMessages?(cid: string, keys: string[]): Promise<void>;
  loadMessage(messageId: string): Promise<StoredMessage | null>;
  /** Bulk display read; unresolved outgoing outcomes must retain sending/error presentation. */
  loadMessages?(messageIds: string[]): Promise<Map<string, StoredMessage>>;
  deleteMessage(messageId: string): Promise<void>;
  deleteMessagesBefore(cid: string, seqThreshold: number, truncateTimestamp?: number): Promise<void>;
  getMessages(cid: string, limit?: number): Promise<StoredMessage[]>;
  clearMessages(cid: string): Promise<void>;

  // ---- Sync State (Offline-First Event Sourcing) ----
  saveSyncStateBatch(records: SyncStateRecord[]): Promise<void>;
  loadSyncState(cid: string): Promise<SyncStateRecord | null>;
  loadAllSyncStates(): Promise<SyncStateRecord[]>;
  deleteSyncState(cid: string): Promise<void>;
  clearAllSyncState(): Promise<void>;

  // ---- Pending E2EE Sends ----
  applicationIntentCheckpointVersion?: 1;
  /** Unsealed queued intent admission binds identity/active generation without native provider work. */
  applicationIntentAdmissionVersion?: 1;
  reserveApplicationIntent?(record: PendingE2eeSendRecord, owner: ProviderStorageCheckpoint & {identity_bytes: Uint8Array; intent_only?: true; group_generation?: number}, assertOwner: () => void): Promise<PendingE2eeSendRecord>;
  savePendingE2eeSend(record: PendingE2eeSendRecord): Promise<void>;
  /** Update/delete only the exact ciphertext job; false preserves an intervening replacement. */
  savePendingE2eeSendOutcome?(expected: PendingE2eeSendRecord, next: PendingE2eeSendRecord | null, message?: StoredMessage): Promise<boolean>;
  loadPendingE2eeSend(messageId: string): Promise<PendingE2eeSendRecord | null>;
  listPendingE2eeSends(statuses?: string[]): Promise<PendingE2eeSendRecord[]>;
  deletePendingE2eeSend(messageId: string): Promise<void>;

  // ---- Message Search ----
  /** Search all messages across all channels by text content. */
  searchMessages(searchTerm: string, limit?: number): Promise<StoredMessage[]>;
  /** Search messages within a specific channel by text content. */
  searchMessagesByCid(cid: string, searchTerm: string, limit?: number): Promise<StoredMessage[]>;

  // ---- Group State ----
  saveGroupState(cid: string, marker: unknown): Promise<void>;
  loadGroupState(cid: string): Promise<unknown | null>;
  listGroupCids(): Promise<string[]>;
  deleteGroup(cid: string): Promise<void>;

  // ---- Provider State ----
  /** When advertised, every provider-writing method must honor ProviderWriteGuard. */
  readonly providerCheckpointCASVersion?: 1;
  /** Per-group sharded IndexedDB v2 provider storage with atomic v1 -> v2 migration. */
  readonly providerShardingVersion?: 2;
  /** Atomic provider + pending send/edit save and readback, including operation dispatch. */
  readonly applicationSendCheckpointVersion?: 1;
  loadProviderCheckpoint?(userId: string, deviceId: string): Promise<ProviderStorageCheckpoint>;
  loadShardedProviderMeta?(userId: string, deviceId: string): Promise<ShardedProviderMeta | null>;
  loadShardedProviderBackup?(userId: string, deviceId: string): Promise<ShardedProviderBackupRecord | null>;
  loadShardedProviderState?(userId: string, deviceId: string): Promise<ShardedProviderLoadResult>;
  migrateMonolithicProviderToShardedV2?(
    userId: string,
    deviceId: string,
    wasmModule: any,
    hooks?: { beforeCommit?: () => void; beforeVerify?: () => void },
  ): Promise<ShardedMigrationResult>;
  activateFreshShardedProviderV2?(
    userId: string,
    deviceId: string,
    provider: any,
    expectedRevision: string | null,
  ): Promise<boolean>;
  saveShardedGroupBatchCheckpoint?(checkpoint: ShardedGroupBatchCheckpoint): Promise<void>;
  verifyShardedGroupBatchCheckpoint?(checkpoint: ShardedGroupBatchCheckpoint): Promise<boolean>;
  saveShardedSyncMetadataCheckpoint?(checkpoint: ShardedSyncMetadataCheckpoint): Promise<void>;
  verifyShardedSyncMetadataCheckpoint?(checkpoint: ShardedSyncMetadataCheckpoint): Promise<boolean>;
  syncShardedProviderDelta?(userId: string, deviceId: string, delta: ShardedProviderDelta): Promise<boolean>;
  materializeMonolithicProviderAtRevision?(
    userId: string,
    deviceId: string,
    expectedRevision: string | null,
    providerBytes: Uint8Array,
  ): Promise<boolean>;
  loadShardedMlsReadyBase?(
    userId: string,
    deviceId: string,
    cid: string,
    groupKey: string,
  ): Promise<ShardedMlsReadyBase>;
  saveShardedMlsReadyCheckpoint?(
    checkpoint: ShardedMlsReadyCheckpoint,
    assertOwner: () => void,
  ): Promise<void>;
  verifyShardedMlsReadyCheckpoint?(checkpoint: ShardedMlsReadyCheckpoint): Promise<boolean>;
  loadShardedIdentityCheckpoint?(userId: string, deviceId: string): Promise<ShardedIdentityCheckpoint>;
  loadShardedExternalJoinBase?(
    user: string,
    device: string,
    cid: string,
    operation: string,
  ): Promise<ShardedExternalJoinBase>;
  saveShardedExternalJoinWork?(
    user: string,
    device: string,
    cid: string,
    expected: ShardedExternalJoinBase,
    change: ShardedExternalJoinWorkChange,
    assertOwner: () => void,
  ): Promise<ShardedExternalJoinBase>;
  saveProviderState(userId: string, deviceId: string, providerBytes: Uint8Array, guard?: ProviderWriteGuard): Promise<void>;
  loadProviderState(userId: string, deviceId: string): Promise<Uint8Array | null>;
  // ---- Receive-Only Pre-Batch Checkpoint (0% AEAD nonce reuse) ----
  currentReceiveOutboundFence?(userId: string, deviceId: string, scopeCid?: string): Promise<number>;
  invalidateReceiveCheckpointForOutbound?(userId: string, deviceId: string, scopeCid?: string): Promise<number>;
  captureReceiveCheckpoint?(userId: string, deviceId: string, scopeCid: string, providerBytes: Uint8Array, providerRevision: string | null): Promise<boolean>;
  commitReceiveCheckpoint?(userId: string, deviceId: string): Promise<void>;
  pendingReceiveCheckpoint?(userId: string, deviceId: string): Promise<import('./receive_checkpoint').WebReceiveCheckpointMetadata | null>;
  rollbackReceiveCheckpointIfSafe?(userId: string, deviceId: string, expectedScopeCid?: string): Promise<import('./receive_checkpoint').WebReceiveRollbackResult>;
  // ---- Rolling Last-Known-Good (LKG) Provider Backup (SHA-256 + Owner-Fence) ----
  saveLkgProviderBackup?(record: import('./lkg_provider_backup').LkgProviderBackupRecord): Promise<boolean>;
  loadLkgProviderBackup?(userId: string, deviceId: string): Promise<import('./lkg_provider_backup').LkgProviderBackupRecord | null>;
  rollbackToLkgProviderBackup?(expectedOwner: import('./lkg_provider_backup').LkgProviderOwnerFence): Promise<import('./lkg_provider_backup').LkgProviderRollbackResult>;
  /** Optional on legacy adapters; ownership retirement is deferred without durable continuation. */
  readonly keyPackageOwnershipWorkVersion?: 1;
  loadKeyPackageOwnershipWorkBase?(userId: string, deviceId: string): Promise<import('./ownership_checkpoint').KeyPackageOwnershipWorkBase>;
  saveKeyPackageOwnershipWork?(userId: string, deviceId: string, expected: import('./ownership_checkpoint').KeyPackageOwnershipWorkBase,
    owner: import('./ownership_checkpoint').KeyPackageOwnershipWorkOwner, change: import('./ownership_checkpoint').KeyPackageOwnershipWorkChange,
    assertOwner: () => void): Promise<import('./ownership_checkpoint').KeyPackageOwnershipWorkBase>;
  verifyKeyPackageOwnershipWork?(userId: string, deviceId: string, expected: import('./ownership_checkpoint').KeyPackageOwnershipWorkBase,
    owner: import('./ownership_checkpoint').KeyPackageOwnershipWorkOwner, assertOwner: () => void): Promise<void>;
  loadKeyPackageOwnershipCheckpoint?(userId: string, deviceId: string): Promise<unknown | null>;
  saveKeyPackageOwnershipCheckpoint?(checkpoint: KeyPackageOwnershipCheckpoint): Promise<void>;
  keyPackageUploadWorkVersion?: 1;
  verifyKeyPackageUploadWork?(userId: string, deviceId: string, pending: PendingKeyPackageUpload, owner: KeyPackageUploadOwner, assertCurrent: () => void): Promise<void>;
  settleKeyPackageUploadWork?(userId: string, deviceId: string, pending: PendingKeyPackageUpload, owner: KeyPackageUploadOwner, replacement: PendingKeyPackageUpload | null, assertCurrent: () => void): Promise<void>;
  loadPendingKeyPackageUpload?(userId: string, deviceId: string): Promise<PendingKeyPackageUpload | null>;
  saveKeyPackageUploadCheckpoint?(userId: string, deviceId: string, providerBytes: Uint8Array, pending: PendingKeyPackageUpload, guard?: ProviderWriteGuard): Promise<void>;
  clearPendingKeyPackageUpload?(userId: string, deviceId: string, operationId: string): Promise<void>;
  loadExternalJoinCandidateCheckpoint?(cid: string): Promise<ExternalJoinCandidateCheckpoint | null>;
  listExternalJoinCandidateCheckpoints?(): Promise<ExternalJoinCandidateCheckpoint[]>;
  /** Bounded private candidate selection; omitted restoreAfter uses the durable fair resume cursor. */
  externalJoinCandidateScanVersion?: 1;
  takeExternalJoinCandidatePage?(userId: string, deviceId: string, owner: import('./recovery_work').RecoveryWorkOwner,
    assertOwner: (cid?: string) => void, restoreAfter?: string | null): Promise<import('./external_candidate_scan').ExternalJoinCandidatePage>;
  saveExternalJoinCandidateCheckpoint?(checkpoint: ExternalJoinCandidateCheckpoint): Promise<void>;
  externalJoinWorkCheckpointVersion?: 1;
  externalJoinReadyCheckpointVersion?: 1;
  /** Composed metadata-only prerequisite admission and accepted-readiness reconciliation. */
  externalJoinReadinessReconcileVersion?: 1;
  loadExternalJoinWorkBase?(userId: string, deviceId: string, cid: string, operationId: string, eventId?: string, continuation?: import('./welcome_history').WelcomeHistoryContinuation): Promise<import('./external_join_work').ExternalJoinWorkBase>;
  saveExternalJoinWork?(userId: string, deviceId: string, cid: string, expected: import('./external_join_work').ExternalJoinWorkBase,
    change: import('./external_join_work').ExternalJoinWorkChange, assertOwner: () => void): Promise<import('./external_join_work').ExternalJoinWorkBase>;
  welcomeWorkCheckpointVersion?: 1;
  welcomeAuthoredDispositionVersion?: 1;
  welcomeGenerationDispositionVersion?: 1;
  welcomeExternalDispositionVersion?: 1;
  welcomeManualWorkCheckpointVersion?: 1;
  saveWelcomeWork?(userId: string, deviceId: string, cid: string, expected: import('./external_join_work').ExternalJoinWorkBase,
    change: import('./welcome_work').WelcomeWorkChange, assertOwner: () => void): Promise<import('./external_join_work').ExternalJoinWorkBase>;
  loadWelcomeRecoveryCheckpoint?(cid: string, deviceId: string, eventId: string): Promise<WelcomeRecoveryCheckpoint | null>;
  listWelcomeRecoveryCheckpoints?(cid: string, deviceId: string, limit: number): Promise<WelcomeRecoveryCheckpoint[]>;
  saveWelcomeFailureCheckpoint?(checkpoint: WelcomeRecoveryCheckpoint, readiness: ExternalJoinReadinessState): Promise<void>;
  /** Mandatory for public local Ready; includes full consistent owner/obligation proof. */
  groupInfoRefreshCheckpointVersion?: 1;
  /** One bounded consistent metadata read, captured before discovery HTTP. */
  groupInfoRefreshSnapshotVersion?: 1;
  /** Bounded, owned public-work disposition; preserve unknown/corrupt originals. */
  recoveryWorkDispositionVersion?: 1;
  maintainRecoveryWork?(userId: string, deviceId: string, lane: import('./recovery_work').RecoveryWorkLane,
    owner: import('./recovery_work').RecoveryWorkOwner, assertOwner: () => void): Promise<number>;
  /** Durable fair selection only; each selected job still requires its owned checkpoint. */
  recoveryWorkScanVersion?: 1;
  takeRecoveryWorkPage?<L extends import('./recovery_work').RecoveryWorkScanLane>(userId: string, deviceId: string,
    lane: L, now: number, owner: import('./recovery_work').RecoveryWorkOwner,
    assertOwner: () => void): Promise<import('./recovery_work').RecoveryWorkScanRows[L][]>;
  groupInfoRepairWorkVersion?: 1;
  loadGroupInfoWorkObligations?(cids:string[]):Promise<Record<string,{mutation:unknown;external:unknown;removal:unknown}>>;
  loadGroupInfoWork?(deviceId: string, requests: Array<{cid:string;request_id:string}>): Promise<Array<GroupInfoWork|null>>;
  listDueGroupInfoWork?(deviceId: string, now:number, limit:number): Promise<GroupInfoWork[]>;
  loadGroupInfoWorkPage?(deviceId:string):Promise<GroupInfoWorkPage>;
  saveGroupInfoWork?(userId:string,deviceId:string,changes:GroupInfoWorkChange[],owner:GroupInfoWorkOwner,
    assertOwner:()=>void,admission?:GroupInfoWorkAdmission):Promise<boolean[]>;
  recoveryDiscoveryWorkVersion?: 1;
  loadRecoveryDiscoveryWork?(deviceId: string, cids: string[]): Promise<Record<string, RecoveryDiscoveryWork | null>>;
  listDueRecoveryDiscoveryWork?(deviceId: string, now: number, limit: number): Promise<RecoveryDiscoveryWork[]>;
  saveRecoveryDiscoveryWork?(userId: string, deviceId: string, changes: RecoveryDiscoveryChange[], owner: RecoveryDiscoveryOwner,
    assertOwner: () => void): Promise<boolean[]>;
  loadGroupInfoRefreshSnapshot?(cids: string[]): Promise<Record<string, StoredGroupInfoRefreshRequest[]>>;
  saveGroupInfoRefreshCheckpoint?(userId: string, deviceId: string, cid: string, expected: MlsReadyBase,
    next: StoredGroupInfoRefreshRequest[], assertOwner: () => void, workScope?: GroupInfoWorkScope): Promise<void>;
  readyCheckpointVersion?: 2;
  /** saveMlsReadyCheckpoint accepts provider_observation with an unchanged private revision. */
  readyObservationVersion?: 1;
  loadMlsReadyBase?(userId: string, deviceId: string, cid: string): Promise<MlsReadyBase>;
  saveMlsReadyCheckpoint?(checkpoint: MlsReadyCheckpoint, assertOwner: () => void): Promise<void>;
  verifyMlsReadyCheckpoint?(checkpoint: MlsReadyCheckpoint): Promise<boolean>;
  loadRecoveryControlCheckpoint?(cid: string, deviceId: string): Promise<RecoveryControlCheckpoint | null>;
  saveRecoveryControlCheckpoint?(checkpoint: RecoveryControlCheckpoint, owner?: {provider_revision: string | null; marker: unknown}, assertOwner?: () => void): Promise<RecoveryControlCheckpoint>;
  recoveryControlWorkCheckpointVersion?: 1;
  /** Full captured private/scoped CAS+readback before authoritative control publication. */
  channelEvidenceWorkVersion?:1;
  loadChannelEvidenceWork?(user:string,device:string,cid:string,evidence:string):Promise<ChannelEvidenceBase>;
  saveChannelEvidenceWork?(user:string,device:string,cid:string,expected:ChannelEvidenceBase,next:ChannelEvidenceWork,assertOwner:()=>void):Promise<ChannelEvidenceBase>;
  saveRecoveryControlWork?(userId:string,deviceId:string,cid:string,expected:MlsReadyBase,
    next:RecoveryControlCheckpoint,assertOwner:()=>void):Promise<MlsReadyBase>;
  listDueGroupInfoValidationAdmissions?(deviceId: string, now: number, limit: number): Promise<GroupInfoValidationAdmission[]>;
  loadGroupInfoValidationAdmission?(cid:string,deviceId:string):Promise<GroupInfoValidationAdmission|null>;
  validationAdmissionSchedulingVersion?: 1;
  deferGroupInfoValidationAdmission?(job: GroupInfoValidationAdmission, now: number, pause: boolean,
    owner: {provider_revision: string | null; marker: unknown; control: RecoveryControlCheckpoint | null}, assertOwner: () => void): Promise<boolean>;
  reserveGroupInfoValidationAdmission?(job:GroupInfoValidationAdmission,now:number,assertOwner?:()=>void):Promise<GroupInfoValidationAdmission|null>;
  finishGroupInfoValidationAdmission?(cid:string,deviceId:string,jobId:string,attempt:number,prepared:boolean,assertOwner?:()=>void):Promise<void>;
  validationAdmissionWorkCheckpointVersion?: 1;
  saveValidationAdmissionWork?(userId:string,deviceId:string,cid:string,expected:MlsReadyBase,
    change:ValidationAdmissionWorkChange,assertOwner:()=>void):Promise<MlsReadyBase|null>;
  validationAckWorkCheckpointVersion?: 1;
  loadValidationAckWorkBase?(userId:string,deviceId:string,cid:string):Promise<ValidationAckWorkBase>;
  saveValidationAckWork?(userId:string,deviceId:string,cid:string,expected:ValidationAckWorkBase,
    next:GroupInfoValidationAckCheckpoint,assertOwner:()=>void):Promise<GroupInfoValidationAckCheckpoint|null>;
  loadGroupInfoValidationAckCheckpoint?(cid: string, deviceId: string): Promise<GroupInfoValidationAckCheckpoint | null>;
  saveGroupInfoValidationAckCheckpoint?(job: GroupInfoValidationAckCheckpoint, providerBytes: Uint8Array, previousJobId: string | null, assertOwner?: () => void): Promise<GroupInfoValidationAckCheckpoint>;
  listDueGroupInfoValidationAcks?(deviceId: string, now: number, limit: number): Promise<GroupInfoValidationAckCheckpoint[]>;
  deferGroupInfoValidationAck?(job: GroupInfoValidationAckCheckpoint, now: number, assertOwner: () => void): Promise<void>;
  reserveGroupInfoValidationAckAttempt?(cid: string, deviceId: string, jobId: string, now: number, assertOwner?: () => void): Promise<GroupInfoValidationAckCheckpoint | null>;
  finishGroupInfoValidationAckAttempt?(cid: string, deviceId: string, jobId: string, outcome: GroupInfoValidationAckCheckpoint['outcome'], attempt?: number, assertOwner?: () => void): Promise<void>;
  /** Compare operation/scope, atomically save active provider/marker/readiness/receipt and delete that candidate. */
  saveExternalJoinActivationCheckpoint?(checkpoint: JoinPersistenceCheckpoint, receipt: ExternalJoinReceipt, expectedActiveProvider: Uint8Array): Promise<void>;
  loadExternalJoinReceipt?(cid: string): Promise<ExternalJoinReceipt | null>;
  saveExternalJoinRejectionCheckpoint?(candidate: ExternalJoinCandidateCheckpoint, receipt: ExternalJoinReceipt): Promise<void>;
  externalJoinRejectionWorkVersion?: 1;
  saveExternalJoinRejectionWork?(userId: string, deviceId: string, cid: string, expected: MlsReadyBase,
    candidate: ExternalJoinCandidateCheckpoint, receipt: ExternalJoinReceipt, assertOwner: () => void): Promise<MlsReadyBase>;
  loadExternalJoinRejectionCheckpoint?(cid: string, operationId: string): Promise<ExternalJoinReceipt | null>;

  /** Atomic provider, marker, journal and optional readiness; required for mutations/bootstrap/batch join. */
  saveMlsMutationCheckpoint?(checkpoint: MlsMutationCheckpoint): Promise<void>;
  /** Retained rejoin requires CAS and consistent provider/marker/journal/readiness readback. */
  mlsMutationCheckpointVersion?: 1;
  /** Honors expected_mutation and reports checkpoint_outcome=aborted only after actual abort. */
  readonly mlsMutationSettlementVersion?: 1;
  verifyMlsMutationCheckpoint?(checkpoint: MlsMutationCheckpoint): Promise<boolean>;
  listPendingMlsMutations?(): Promise<PendingMlsMutation[]>;

  // ---- Sync Timestamps ----
  saveSyncTimestamp(cid: string, timestamp: string): Promise<void>;
  loadSyncTimestamp(cid: string): Promise<string | null>;

  // ---- Batch Sync Cursors (for unified sync API) ----
  loadAllSyncTimestamps(): Promise<Record<string, string>>;
  saveAllSyncTimestamps(cursors: Record<string, string>): Promise<void>;
  loadScopeSyncCursor?(scopeCid: string): Promise<EventCursor | null>;
  saveScopeSyncCursor?(scopeCid: string, cursor: EventCursor): Promise<void>;
  loadAllScopeSyncCursors?(): Promise<Record<string, EventCursor>>;
  saveAllScopeSyncCursors?(cursors: Record<string, EventCursor>): Promise<void>;
  loadChannelRepairState?(scopeCid: string): Promise<ChannelRepairState | null>;
  saveChannelRepairState?(state: ChannelRepairState): Promise<void>;
  deleteChannelRepairState?(scopeCid: string): Promise<void>;
  loadExternalJoinReadiness(cid: string): Promise<ExternalJoinReadinessState | null>;
  saveExternalJoinReadiness(state: ExternalJoinReadinessState): Promise<void>;
  deleteExternalJoinReadiness(cid: string): Promise<void>;
  listGroupInfoRefreshRequests?(): Promise<StoredGroupInfoRefreshRequest[]>;
  saveGroupInfoRefreshRequest?(request: StoredGroupInfoRefreshRequest): Promise<void>;
  deleteGroupInfoRefreshRequests?(cid: string, throughEpoch?: number, requestId?: string): Promise<void>;
  /**
   * Atomically persist provider bytes, the group marker, and the device-local
   * JOIN readiness boundary. External join requires this crash-safe primitive.
   */
  saveJoinCheckpoint(checkpoint: JoinPersistenceCheckpoint): Promise<void>;
  saveRebootstrapClaimIntent?(intent: MlsRebootstrapClaimIntent): Promise<void>;
  loadRebootstrapClaimIntent?(cid: string): Promise<MlsRebootstrapClaimIntent | null>;
  deleteRebootstrapClaimIntent?(cid: string): Promise<void>;
  saveRebootstrapCandidateCheckpoint?(checkpoint: MlsRebootstrapCandidateCheckpoint): Promise<void>;
  loadRebootstrapCandidateCheckpoint?(cid: string): Promise<MlsRebootstrapCandidateCheckpoint | null>;
  deleteRebootstrapCandidateCheckpoint?(cid: string): Promise<void>;
  /** Atomic provider/cursor/pending/repair save. Pair with verification before publication. */
  saveEncryptionSyncCheckpoint?(checkpoint: EncryptionSyncCheckpoint): Promise<void>;
  /** Read exact submitted values in one consistent storage snapshot; absent/deleted empty pending equals []. */
  verifyEncryptionSyncCheckpoint?(checkpoint: EncryptionSyncCheckpoint): Promise<boolean>;
  tryAcquireRepairLock?(scopeCid: string, ownerId: string, ttlMs: number): Promise<boolean>;
  releaseRepairLock?(scopeCid: string, ownerId: string): Promise<void>;
  loadRemovedSyncCursor(): Promise<RemovedSyncCursor | null>;
  saveRemovedSyncCursor(cursor: RemovedSyncCursor): Promise<void>;

  // ---- Pending E2EE encrypted snapshots ----
  loadPendingE2eeSnapshots(cid: string): Promise<PendingE2eeSnapshot[]>;
  savePendingE2eeSnapshots(cid: string, messages: PendingE2eeSnapshot[]): Promise<void>;

  // ---- Pending Evictions (offline recovery persistence) ----
  // Map: cid → array of user_ids to evict
  loadPendingEvictions(): Promise<Record<string, string[]>>;
  savePendingEvictions(data: Record<string, string[]>): Promise<void>;

  // ---- PIN Epoch Archive recovery ----
  saveArchiveUpload(upload: PendingArchiveUpload): Promise<void>;
  loadPendingArchiveUploads(): Promise<PendingArchiveUpload[]>;
  deleteArchiveUpload(cid: string, epoch: number, archiveBlobId?: string, groupGeneration?: number): Promise<void>;
  saveDeferredArchive(archive: PendingDeferredArchive): Promise<void>;
  loadPendingDeferredArchives(): Promise<PendingDeferredArchive[]>;
  deleteDeferredArchive(cid: string, epoch: number, archiveBlobId?: string, groupGeneration?: number): Promise<void>;
  saveArchiveAck(record: ArchiveAckRecord): Promise<void>;
  loadArchiveAck(
    cid: string,
    groupGeneration: number,
    epoch: number,
    scope: ArchiveScope,
    coverageKey: string,
  ): Promise<ArchiveAckRecord | null>;
  saveEpochArchiveCheckpoint(checkpoint: EpochArchiveCheckpoint): Promise<void>;
  loadEpochArchiveCheckpoint(
    scopeCid: string,
    epoch: number,
    groupGeneration?: number,
  ): Promise<EpochArchiveCheckpoint | null>;
  loadEpochArchiveCheckpoints(): Promise<EpochArchiveCheckpoint[]>;
  deleteEpochArchiveCheckpoint(scopeCid: string, epoch: number, groupGeneration?: number): Promise<void>;
  saveArchiveStashKey(key: CryptoKey): Promise<void>;
  loadArchiveStashKey(): Promise<CryptoKey | null>;
  /** Persistent browser protection, scoped by authenticated backend/project/account. Not hardware-backed. */
  saveProtectedRecoveryKey?(namespace: string, keyId: string, privateKey: Uint8Array, assertOwner: () => void): Promise<void>;
  loadProtectedRecoveryKey?(namespace: string, keyId: string, assertOwner: () => void): Promise<Uint8Array | null>;
  saveChannelMetadata?(namespace: string, snapshot: unknown, assertOwner: () => void): Promise<void>;
  loadChannelMetadata?(namespace: string): Promise<unknown | null>;
  saveRecoveryPublicKey(userId: string, publicKey: Uint8Array): Promise<void>;
  loadRecoveryPublicKey(userId: string): Promise<Uint8Array | null>;

  // ---- Restore Progress (required SDK contract) ----
  saveRestoreProgress(record: RestoreProgressRecord): Promise<void>;
  loadRestoreProgress(
    userId: string,
    deviceId: string,
    cid: string,
    groupGeneration?: number,
  ): Promise<RestoreProgressRecord | null>;
  loadIncompleteRestores(userId: string, deviceId: string): Promise<RestoreProgressRecord[]>;
  loadRestoresWithPermanentGaps(userId: string, deviceId: string): Promise<RestoreProgressRecord[]>;
  deleteRestoreProgress(userId: string, deviceId: string, cid: string, groupGeneration?: number): Promise<void>;
}

// ============================================================
// Request / Response Types
// ============================================================

export interface UploadKeyPackagesRequest {
  /** TLS-serialized KeyPackage bytes from WASM `keyPackage.to_bytes()` */
  key_packages: Uint8Array[];
}

export interface UploadKeyPackagesResponse extends APIResponse {
  batch_id?: string;
  validation_version?: number;
  stored: number;
  total_remaining: number;
  target?: number;
  low_watermark?: number;
  requested_delta?: number;
  refill_generation?: number | null;
}

export interface KeyPackageCountResponse extends APIResponse {
  /** Advisory: upload one durable, locally-owned package to repair signer routing. */
  signer_recovery_required?: boolean;
  remaining: number;
  target?: number;
  low_watermark?: number;
  requested_delta?: number;
  refill_generation?: number | null;
}

export interface DeviceKeyPackage {
  /** TLS-serialized KeyPackage bytes */
  key_package: Uint8Array;
  device_id: string;
}

export interface GetKeyPackagesResponse extends APIResponse {
  key_packages: DeviceKeyPackage[];
  user_id: string;
}

export interface MemberKeyPackages {
  user_id: string;
  key_packages: DeviceKeyPackage[];
}
export type KeyPackageConsumeOutcome = 'selected' | 'empty' | 'only_near_expiry' | 'expiry_unknown' | 'contended' | 'signer_conflict';
export interface DeviceKeyPackageOutcome {
  device_id: string;
  outcome: KeyPackageConsumeOutcome;
  requested: number;
  selected: number;
}
export interface MemberKeyPackageOutcome {
  user_id: string;
  outcome: KeyPackageConsumeOutcome;
  devices: DeviceKeyPackageOutcome[];
  truncated: boolean;
}
export interface GetKeyPackagesByCidResponse extends APIResponse {
  members: MemberKeyPackages[];
  outcomes: MemberKeyPackageOutcome[];
  trusted_now: string;
  usable_after: string;
  minimum_remaining_lifetime_secs: number;
}

// NOTE: AddMembersRequest has been removed — add_members is now handled
// through the standard edit_channel endpoint (POST /channels/{type}/{id})
// with encryption fields (commit, welcome, ratchet_tree, epoch, group_info)
// embedded alongside add_members in the request body.

// RemoveMemberRequest — REMOVED
// Merged into edit_channel_handler. Use channel.removeMembersE2ee() instead.
// See EncryptionManager.evictMember() in encryption/manager.ts for the updated flow.

export interface KeyRotationRequest {
  group_generation?: number;
  group_id?: Uint8Array;
  commit: Uint8Array;
  epoch: number;
  /** TLS-serialized GroupInfo bytes — required so server stores alongside epoch advance. */
  group_info: Uint8Array;
}

export interface EnableE2eeRequest {
  /** @deprecated Bootstrap commits are merged locally by the creator and ignored by Bellboy. */
  commit?: Uint8Array;
  /** TLS-serialized welcome bytes from WASM */
  welcome: Uint8Array;
  /** Exported ratchet tree bytes */
  ratchet_tree: Uint8Array;
  epoch: number;
  /**
   * TLS-serialized GroupInfo bytes — required so external join is possible
   * from the very first epoch without a separate upload.
   */
  group_info: Uint8Array;
  /** Channel recovery policy after enabling E2EE. Defaults to member_assisted. */
  e2ee_recovery_policy?: E2eeRecoveryPolicy;
}

export interface EncryptionOperationResponse extends APIResponse {
  status: string;
}

// GroupInfo & External Join types

export interface UploadGroupInfoRequest {
  expected?: {group_generation:number;group_id:Uint8Array|null};
  /** TLS-serialized GroupInfo bytes from WASM export_group_info */
  group_info: Uint8Array;
  epoch: number;
  observed_hash?: string | null;
  request_id?: string;
  lease_token?: string;
}
export interface UploadGroupInfoResponse extends EncryptionOperationResponse {
  request_id?: string | null;
  epoch: number;
  hash: string;
  idempotent: boolean;
}

export interface GetGroupInfoResponse extends APIResponse {
  group_info: Uint8Array;
  group_generation?: number;
  group_id?: Uint8Array | null;
  epoch: number;
  hash: string;
  /** true if stored GroupInfo is older than channel.mls_epoch. */
  is_stale?: boolean;
  external_join_prerequisite?: {
    reason: 'active_member_recovery';
  };
  channel?: unknown;
  messages?: unknown[];
  pinned_messages?: unknown[];
  watchers?: unknown[];
  read?: unknown[];
  membership?: unknown;
  is_pinned?: boolean;
}

export type MlsRebootstrapState =
  | 'repairing'
  | 'eligible'
  | 'preparing'
  | 'activated'
  | 'cancelled_repair_won'
  | 'preparation_failed_retryable'
  | 'delivery_failed_retryable'
  | 'upgrade_required'
  | 'incompatible_server_client';

export type MlsRebootstrapReason =
  | 'group_info_missing'
  | 'group_info_stale'
  | 'group_info_invalid'
  | 'repair_window_open'
  | 'repair_timeout_elapsed'
  | 'repair_won_race'
  | 'lease_unavailable'
  | 'lease_expired'
  | 'membership_changed'
  | 'generation_changed'
  | 'operation_conflict'
  | 'feature_disabled'
  | 'client_upgrade_required'
  | 'unsupported_protocol_version'
  | 'invalid_request'
  | 'infrastructure_unavailable'
  | 'delivery_pending'
  | 'history_incomplete';

export interface MlsGenerationStateResponse extends APIResponse {
  incident_id?: string | null;
  recovery_action?: RecoveryControlCheckpoint['recovery_action'];
  recovery_revision?: string;
  repair_retry_until?: string | null;
  group_generation: number;
  group_id: Uint8Array | null;
  current_epoch: number;
  membership_version: string;
  state: MlsRebootstrapState;
  reason: MlsRebootstrapReason;
  retryable: boolean;
  first_unresolved_at?: string | null;
  incident_deadline_at?: string | null;
  capability: {
    protocol_version: number;
    automatic_enabled: boolean;
    repair_timeout_seconds: number;
    max_group_info_bytes: number;
    max_ratchet_tree_bytes: number;
    max_welcome_recipients: number;
    max_welcome_bytes: number;
  };
}

export interface MlsRebootstrapClaimResponse extends APIResponse {
  operation_id: string;
  operation_key: string;
  expected_generation: number;
  next_generation: number;
  expected_epoch: number;
  membership_version: string;
  lease_token: string;
  lease_expires_at: string;
  incident_deadline_at: string;
  state: MlsRebootstrapState;
  reason: MlsRebootstrapReason;
  retryable: boolean;
  recipient_key_packages: Array<{
    key_package_id: string;
    user_id: string;
    device_id: string;
    key_package: Uint8Array;
  }>;
}

export interface CompleteMlsRebootstrapRequest {
  operation_id: string;
  operation_key: string;
  lease_token: string;
  expected_generation: number;
  expected_epoch: number;
  new_generation: number;
  new_epoch: 0 | 1;
  membership_version: string;
  group_id: Uint8Array;
  group_info: Uint8Array;
  ratchet_tree: Uint8Array;
  welcome?: Uint8Array;
  recipients: Array<{
    user_id: string;
    device_id: string;
    key_package_id: string;
  }>;
}

export interface MlsRebootstrapReceipt extends APIResponse {
  operation_id: string;
  operation_key: string;
  state: MlsRebootstrapState;
  reason: MlsRebootstrapReason;
  expected_generation: number;
  current_generation: number;
  current_epoch: number;
  group_id: Uint8Array | null;
  membership_version: string;
  activated_at?: string | null;
  delivery_pending: number;
  retryable: boolean;
}

export interface MlsGenerationRecoveryResult {
  cid: string;
  generation: number;
  epoch: number;
  status:
    | 'manual_intervention_required'
    | 'waiting_for_repair'
    | 'preparing'
    | 'recovered'
    | 'history_incomplete'
    | 'client_upgrade_required'
    | 'retryable_infrastructure_failure';
  reason: MlsRebootstrapReason;
  retryable: boolean;
  retry_at?: string;
  delivery_pending?: number;
}

/** Session-owned, read-only recovery information for presentation. */
export interface MlsRecoveryPresentation {
  readonly phase: 'checking' | 'waiting' | 'waiting_for_evidence' | 'eligible' | 'restoring' |
    'confirming' | 'syncing' | 'retry' | 'upgrade' | 'server_upgrade' | 'support';
  readonly actionable?: boolean;
  readonly startedAt?: number;
  readonly retryAt?: string;
}
export type GroupInfoRepairReason = 'external_join_deadline' | 'group_info_stale' | 'group_info_invalid';
export interface GroupInfoRefreshRequest {
  /** Missing on legacy servers/events means generation zero; never a GroupId proof. */
  group_generation?: number;
  request_id: string;
  minimum_epoch: number;
  deadline_at: string;
  expires_at: string;
  reason: GroupInfoRepairReason;
  attempt_count: number;
  lease_token?: string | null;
  lease_expires_at?: string | null;
}
export interface StoredGroupInfoRefreshRequest extends GroupInfoRefreshRequest {
  cid: string;
}
export interface GroupInfoRefreshResponse extends APIResponse {
  request: GroupInfoRefreshRequest | null;
}
export interface ReportGroupInfoFailureRequest {
  reason: 'group_info_stale' | 'group_info_invalid';
  observed_epoch: number;
  observed_hash: string;
}
export interface GroupInfoRefreshRequestedEvent extends GroupInfoRefreshRequest {
  type: 'group_info.refresh_requested';
  cid: string;
  version: number;
}
export interface GroupInfoUploadedEvent {
  group_generation?: number;
  type: 'group_info.uploaded';
  cid: string;
  request_id: string;
  epoch: number;
  hash: string;
  version: number;
}
export type GroupInfoRepairStatus = 'refreshing' | 'retryable' | 'ready' | 'removed' | 'unsupported';
export interface GroupInfoRepairState {
  cid: string;
  status: GroupInfoRepairStatus;
  request_id?: string;
  minimum_epoch?: number;
  reason?: string;
  retry_after_ms?: number;
  deadline_at?: string;
}
export interface ExternalJoinRequest {
  /** Stable UUID persisted with the isolated candidate; selects the bound-session receipt contract. */
  operation_id: string;
  /** External commit bytes from WASM Group.join_external */
  commit: Uint8Array;
  epoch: number;
  group_generation?: number;
  group_id?: Uint8Array;
  /** Next-epoch GI exported from the exact isolated candidate; atomic with commit. */
  group_info: Uint8Array;
  project_id?: string;
  members?: string[];
}

/**
 * CommitEvictionRequest — encryption-only commit for evicting users who already self-left.
 * Used by `POST /v1/e2ee/channels/{type}/{id}/commit_eviction`.
 * Does NOT touch channel membership (already handled by self_remove in edit_channel).
 */
export interface CommitEvictionRequest {
  group_generation?: number;
  group_id?: Uint8Array;
  /** All users removed by the composite inline commit. Must already be inactive in channel membership. */
  target_user_ids: string[];
  /** Encryption commit bytes from WASM commit_member_removals(target_user_ids) */
  commit: Uint8Array;
  /** Pre-merge epoch (must match DB epoch — CAS check) */
  epoch: number;
  /** Post-commit GroupInfo bytes (required) */
  group_info: Uint8Array;
}

export interface CommitEvictionResponse extends APIResponse {
  status: string;
  epoch: number;
}

export interface SendE2eeMessageRequest {
  message: {
    id: string;
    /** Encrypted message ciphertext from WASM `group.create_message()` */
    mls_ciphertext: Uint8Array;
    mls_epoch: number;
    /** Missing is generation 0 for old clients. */
    group_generation?: number;
    /** encryption group used to encrypt this message. Non-gated topics use the parent channel CID. */
    e2ee_group_id?: string;
    mentioned_all?: boolean;
    mentioned_users?: string[];
    parent_id?: string;
    quoted_message_id?: string;
    forward_cid?: string;
    forward_message_id?: string;
    forward_parent_cid?: string;
    e2ee_attachment_ids?: string[];
  };
}

export type E2eeAttachmentAssetKind = 'original' | 'preview';

export interface InitE2eeAttachmentRequest {
  idempotency_key: string;
  assets: Array<{
    kind: E2eeAttachmentAssetKind;
    cipher_size_estimate: number;
  }>;
}

export type E2eeAttachmentUploadMode = 'single_put' | 'multipart';

export interface InitE2eeAttachmentMultipartPartResponse {
  part_number: number;
  put_url: string;
}

export interface InitE2eeAttachmentMultipartResponse {
  multipart_upload_id: string;
  part_size: number;
  part_count: number;
  max_part_retries: number;
  retry_max_elapsed_secs: number;
  parts: InitE2eeAttachmentMultipartPartResponse[];
}

export interface InitE2eeAttachmentAssetResponse {
  asset_id: string;
  kind: E2eeAttachmentAssetKind;
  upload_mode?: E2eeAttachmentUploadMode;
  put_url?: string;
  multipart?: InitE2eeAttachmentMultipartResponse;
  object_key: string;
  cipher_size_estimate: number;
}

export interface InitE2eeAttachmentResponse extends APIResponse {
  attachment_id: string;
  status: string;
  upload_expires_at: string;
  assets: InitE2eeAttachmentAssetResponse[];
}

export interface CompleteE2eeAttachmentRequest {
  completion_lease_id: string;
  assets?: Array<{
    asset_id: string;
    multipart?: {
      parts: Array<{
        part_number: number;
        etag: string;
      }>;
    };
  }>;
}

export interface CompleteE2eeAttachmentResponse extends APIResponse {
  attachment_id: string;
  status: string;
  assets: unknown[];
}

export interface DownloadE2eeAttachmentGrantResponse extends APIResponse {
  attachment_id: string;
  asset_id: string;
  download_url: string;
  expires_at: string;
}

export interface QueryE2eeAttachmentsCursor {
  created_at: string;
  attachment_id: string;
}

export interface QueryE2eeAttachmentsRequest {
  limit?: number;
  cursor?: QueryE2eeAttachmentsCursor | null;
}

export interface QueryE2eeAttachmentAssetProjection {
  asset_id: string;
  kind: E2eeAttachmentAssetKind | string;
  cipher_size: number;
}

export interface QueryE2eeAttachmentProjection {
  attachment_id: string;
  message_id: string;
  cid: string;
  created_by_user_id: string;
  created_at: string;
  updated_at: string;
  assets: QueryE2eeAttachmentAssetProjection[];
}

export interface QueryE2eeAttachmentsResponse extends APIResponse {
  attachments: QueryE2eeAttachmentProjection[];
  next_cursor?: QueryE2eeAttachmentsCursor | null;
  has_more: boolean;
}

export interface DeleteE2eeAttachmentResponse extends APIResponse {
  attachment_id: string;
  status: string;
}

export interface E2eeAttachmentManifestAsset {
  asset_id: string;
  kind: E2eeAttachmentAssetKind;
  cipher_size: number;
  cipher_sha256: string;
  frame_size: number;
  content_key: string;
  nonce_prefix: string;
  plaintext_size?: number;
  plaintext_sha256?: string;
  display?: Record<string, unknown>;
}

export interface E2eeAttachmentManifest {
  version: 1;
  attachment_id: string;
  assets: E2eeAttachmentManifestAsset[];
}

export type PendingE2eeSendStatus =
  | 'generating_preview'
  | 'uploading'
  | 'uploaded'
  | 'encrypting'
  | 'sending'
  | 'sent'
  | 'failed_retryable'
  | 'failed_terminal'
  | 'canceled';

export interface PendingE2eeAttachmentFileFingerprint {
  name: string;
  size: number;
  type: string;
  last_modified: number;
}

export interface PendingE2eeMultipartCryptoCheckpoint {
  content_key: string;
  nonce_prefix: string;
  frame_size: number;
  completed_parts: Array<{
    part_number: number;
    etag: string;
  }>;
}

/**
 * Frontend-owned multipart checkpoint. It is optional so records written by
 * older SDK versions remain readable and restart once on upgrade.
 */
export interface PendingE2eeAttachmentUploadCheckpoint {
  version: 1;
  file: PendingE2eeAttachmentFileFingerprint;
  attachment_id: string;
  upload_expires_at: string;
  init: InitE2eeAttachmentResponse;
  original: PendingE2eeMultipartCryptoCheckpoint;
  completion_lease_id: string;
}

export interface PendingE2eeSendRecord {
  /** Durable dispatch fence. Absent legacy values have an unknown HTTP outcome. */
  application_http_started?: boolean;
  /** Original intent reserved before Ready or ciphertext; never an acceptance claim. */
  unsealed_intent_version?: 1;
  /** Omitted legacy records use the create-message endpoint. */
  operation_kind?: 'send' | 'update';
  checkpoint_user_id?: string;
  checkpoint_device_id?: string;
  signing_identity_sha256?: string;
  message_id: string;
  cid: string;
  e2ee_group_id: string;
  channel_type?: string;
  channel_id?: string;
  text?: string;
  files?: File[];
  display_overrides?: Array<Record<string, unknown> | undefined>;
  local_attachments?: unknown[];
  local_progress?: number;
  local_progress_by_file?: number[];
  mls_ciphertext?: Uint8Array;
  /** Full encrypted content for same-generation epoch-stale recovery. Legacy records use text/manifest. */
  payload?: E2eePayload;
  mls_ciphertext_sha256?: string;
  mls_epoch?: number;
  /** Missing on legacy records means generation 0. */
  group_generation?: number;
  e2ee_attachment_ids?: string[];
  aad_metadata?: Record<string, unknown>;
  send_envelope?: Record<string, unknown>;
  forward_cid?: string;
  forward_message_id?: string;
  forward_parent_cid?: string;
  manifest?: E2eeAttachmentManifest[];
  attachment_upload_checkpoints?: Array<PendingE2eeAttachmentUploadCheckpoint | undefined>;
  retry_count: number;
  /** Consecutive read-only /message/reconcile responses returning HTTP 503 message_delivery_unknown. */
  reconcile_unknown_count?: number;
  /** Epoch ms of first HTTP 503 message_delivery_unknown reconcile response for this sealed ciphertext. */
  reconcile_unknown_first_at?: number;
  /** True once a single bounded UUID-idempotent POST /message fallback has been attempted after reconcile exhaustion. */
  reconcile_fallback_attempted?: boolean;
  last_error?: string;
  status: PendingE2eeSendStatus;
  created_at: number;
  updated_at: number;
}

export interface UpdateE2eeMessageRequest {
  message: {
    /** Encrypted message ciphertext from WASM `group.create_message()` */
    mls_ciphertext: Uint8Array;
    mls_epoch: number;
    /** Missing is generation 0 for old clients. */
    group_generation?: number;
    /** encryption group used to encrypt this message. Non-gated topics use the parent channel CID. */
    e2ee_group_id?: string;
    mentioned_all?: boolean;
    mentioned_users?: string[];
  };
}

export interface UploadRecoveryVaultRequest {
  vault_bytes: Uint8Array;
  expected_revision?: number;
}

export interface UploadRecoveryVaultResponse extends APIResponse {
  status: 'created' | 'updated' | 'conflict';
  revision: number;
}

export interface RecoveryVaultResponse extends APIResponse {
  vault_bytes: Uint8Array;
  revision: number;
  recovery_key_id: string;
  ciphersuite: number;
  vault_format_version: number;
  kdf_metadata: {
    name: string;
    iterations: number;
  };
  updated_at: string;
}

export interface RecoveryPublicKeyResponse extends APIResponse {
  public_key: Uint8Array;
  key_id: string;
  ciphersuite: number;
}

export interface UploadEpochArchiveRequest {
  group_generation: number;
  epoch: number;
  archive_blob_id: string;
  idempotency_key: string;
  scope: 'account_owned' | 'group_sponsored';
  recipient_set_hash?: string;
  encrypted_archive: {
    ciphertext: Uint8Array;
    nonce: Uint8Array;
    aead_aad: Uint8Array;
  };
  snapshot: {
    snapshot_bytes: Uint8Array;
    snapshot_hash: string;
  };
  wraps: Array<{
    recipient_user_id: string;
    recipient_recovery_key_id: string;
    hpke_kem_output: Uint8Array;
    hpke_ciphertext: Uint8Array;
    ciphersuite: number;
    hpke_info: Uint8Array;
  }>;
}

export type UploadEpochArchiveReason = 'stored' | 'idempotent' | 'duplicate_cap' | 'recipient_set_stale';

export interface UploadEpochArchiveResponse extends APIResponse {
  status: 'stored' | 'duplicate' | 'rejected';
  reason_code: UploadEpochArchiveReason;
  message?: string;
}

export interface SponsoredArchiveRecipient {
  user_id: string;
  recovery_key_id: string;
  ciphersuite: number;
  public_key: Uint8Array;
  public_key_hash: string;
}

export interface QuerySponsoredArchiveRecipientsResponse extends APIResponse {
  recipient_set_hash?: string;
  recipients: SponsoredArchiveRecipient[];
  matching_candidate_exists: boolean;
  reason?: 'no_recovery_recipients' | 'recipient_limit';
}

export interface EpochIndexEntry {
  group_generation: number;
  epoch: number;
  scope: string;
  blob_id: string;
}

export interface ArchiveBlobRecord {
  group_generation: number;
  archive_blob_id: string;
  cid: string;
  epoch: number;
  archive_scope: string;
  exporter_user_id: string;
  exporter_device_id: string;
  member_snapshot_hash: string;
  encrypted_archive_bytes: Uint8Array;
  aead_nonce: Uint8Array;
  aead_aad: Uint8Array;
  created_at: string;
}

export interface ArchiveKeyWrapRecord {
  group_generation: number;
  archive_blob_id: string;
  recipient_user_id: string;
  recipient_recovery_key_id: string;
  hpke_kem_output: Uint8Array;
  hpke_ciphertext: Uint8Array;
  ciphersuite: number;
  hpke_info: Uint8Array;
  epoch: number;
  created_at: string;
}

export interface MemberSnapshotRecord {
  group_generation: number;
  snapshot_hash: string;
  cid: string;
  first_seen_epoch: number;
  last_seen_epoch: number;
  snapshot_bytes: Uint8Array;
  created_at: string;
}

export interface QueryEpochArchivesRequest {
  group_generation?: number;
  list_epochs?: boolean;
  epoch_from?: number;
  epoch_to?: number;
  include_snapshots?: boolean;
  include_wraps?: boolean;
}

export interface QueryEpochArchivesResponse extends APIResponse {
  epochs?: EpochIndexEntry[];
  blobs?: ArchiveBlobRecord[];
  wraps?: ArchiveKeyWrapRecord[];
  snapshots?: Record<string, MemberSnapshotRecord>;
}

export interface ListArchiveAvailabilityResponse extends APIResponse {
  epochs: EpochIndexEntry[];
  has_more: boolean;
  next_cursor?: string;
}

export interface QueryArchiveMaterialRequest {
  group_generation?: number;
  epoch_from: number;
  epoch_to: number;
  include_snapshots?: boolean;
  include_wraps?: boolean;
}

export interface CiphertextCursor {
  last_event_key: string;
}

export interface HistoricalCiphertext {
  cid?: string;
  parent_cid?: string;
  e2ee_group_id?: string;
  message_id: string;
  mls_ciphertext: Uint8Array;
  mls_epoch: number;
  group_generation: number;
  created_at: string;
  updated_at?: string;
  type?: string;
  user_id?: string;
  user?: { id: string; [key: string]: unknown };
  parent_id?: string;
  quoted_message_id?: string;
  mentioned_all?: boolean;
  mentioned_users?: string[];
}

export interface CiphertextQueryResponse extends APIResponse {
  ciphertexts: HistoricalCiphertext[];
  has_more: boolean;
  next_cursor?: CiphertextCursor;
}

// ============================================================
// Sync Types
// ============================================================

/** Protocol event types */
export type ProtocolType = 'commit' | 'welcome' | 'proposal' | 'external_commit';

/** Protocol message (commit, welcome, or proposal) */
export interface ProtocolMessage {
  epoch: number;
  group_generation?: number;
  group_id?: Uint8Array;
  user: { id: string; [key: string]: unknown };
  type: ProtocolType;
  commit?: Uint8Array;
  welcome?: Uint8Array;
  ratchet_tree?: Uint8Array;
  proposal?: Uint8Array;
  target_user_ids?: string[];
  target_device_ids?: string[];
}

/** A single item in a sync response — either a protocol event or an app message */
export type E2eeSyncEvent =
  | {
      type: 'application';
      /** Full Message object — `created_at` is at `data.created_at` */
      data: {
        id: string;
        created_at: string;
        content_type: string;
        mls_ciphertext?: Uint8Array;
        mls_epoch?: number;
        group_generation?: number;
        [key: string]: unknown;
      };
    }
  | {
      type: 'protocol';
      /** Encryption protocol payload — `created_at` is at `data.created_at` (consistent with application variant) */
      data: {
        epoch: number;
        group_generation?: number;
        group_id?: Uint8Array;
        user: { id: string; [key: string]: unknown };
        /** `commit` | `welcome` | `proposal` | `external_commit` */
        type: ProtocolType;
        commit?: Uint8Array;
        welcome?: Uint8Array;
        ratchet_tree?: Uint8Array;
        proposal?: Uint8Array;
        target_user_ids?: string[];
        target_device_ids?: string[];
        /** Timestamp when this event was stored — same location as Application.data.created_at */
        created_at: string;
      };
    }
  | {
      type: 'reaction';
      /** Reaction metadata — snapshot of current reaction state for a message */
      data: {
        /** "reaction.new" or "reaction.deleted" */
        action: 'reaction.new' | 'reaction.deleted';
        /** ID of the message that was reacted to */
        message_id: string;
        /** Current full list of reactions on the message (snapshot) */
        latest_reactions?: Array<{
          type: string;
          user_id: string;
          user?: { id: string; [key: string]: unknown };
          message_id: string;
          created_at: string;
          updated_at: string;
          [key: string]: unknown;
        }>;
        /** Current reaction counts (snapshot) */
        reaction_counts?: Record<string, number>;
        /** The specific reaction that triggered this event */
        reaction?: {
          type: string;
          user_id: string;
          user?: { id: string; [key: string]: unknown };
          message_id: string;
          created_at: string;
          updated_at: string;
          [key: string]: unknown;
        };
        /** Timestamp for timeline sorting */
        created_at: string;
      };
    }
  | {
      type: 'message_deleted';
      /** Message tombstone emitted while catching up events missed offline. */
      data: {
        event_seq: number;
        message_id: string;
        sender?: { id: string; [key: string]: unknown };
        created_at: string;
      };
    }
  | {
      type: 'message_deleted_for_me';
      /** User-scoped message tombstone emitted while catching up missed events. */
      data: {
        event_seq: number;
        message_id: string;
        sender?: { id: string; [key: string]: unknown };
        created_at: string;
      };
    }
  | {
      type: 'member_removed';
      /** Member removal metadata from event:{cid}; used to recover self-leave eviction after offline sync. */
      data: {
        member: {
          user_id?: string;
          channel_role?: string;
          [key: string]: unknown;
        };
        channel_id: string;
        channel_type: string;
        topic_cids?: string[];
        mls_enabled?: boolean;
        self_remove?: boolean;
        user?: { id: string; [key: string]: unknown };
        created_at: string;
      };
    };

/** Per-channel sync result (used by both syncChannel and syncAll) */
export interface ChannelSyncResult {
  events: E2eeSyncEvent[];
  has_more: boolean;
  /** RFC3339 timestamp of the last event — use this for the next sync cursor */
  next_cursor?: string;
}

export interface ScopeSyncEvent {
  type: E2eeSyncEvent['type'] | string;
  /** Canonical channel/timeline that owns the event payload. */
  cid: string;
  /** Parent/general channel for topic events. */
  parent_cid?: string;
  /** Canonical datastore event id, used with created_at for the composite cursor. */
  event_id: string;
  /** Canonical event timestamp used for scope ordering. */
  created_at: string;
  /** Raw application/protocol/metadata payload. */
  data: Record<string, unknown>;
}

export interface ScopeSyncResult {
  events: ScopeSyncEvent[];
  has_more: boolean;
  next_cursor?: EventCursor;
  filtered_cursor_safe?: boolean;
}

/** Generation snapshot returned by POST /v1/e2ee/mls/recovery/discover. */
export type MlsRecoveryDiscoveryGeneration = Omit<MlsGenerationStateResponse, 'capability'> & {
  /** Optional complete per-CID policy. Absent legacy servers use the batch default. */
  capability?: MlsGenerationStateResponse['capability'];
};

export interface MlsRecoveryDiscoveryState {
  result: 'state';
  generation: MlsRecoveryDiscoveryGeneration;
  group_info_refresh: GroupInfoRefreshRequest | null;
  publication_marker?: {request_id:string;group_generation:number;epoch:number;observed_hash:string|null}|null;
}

export interface MlsRecoveryDiscoveryError {
  result: 'error';
  reason: 'not_authorized' | 'state_unavailable' | 'infrastructure_unavailable' | 'client_upgrade_required';
  retryable: boolean;
}

export type MlsRecoveryDiscoveryItem = MlsRecoveryDiscoveryState | MlsRecoveryDiscoveryError;

/** @internal Discovery state after applying the top-level capability to each generation. */
export type MlsRecoveryDiscoveryAppliedItem =
  | MlsRecoveryDiscoveryError
  | (Omit<MlsRecoveryDiscoveryState, 'generation'> & { generation: MlsGenerationStateResponse });

export interface MlsRecoveryDiscoveryResponse extends APIResponse {
  protocol_version: number;
  capability: MlsGenerationStateResponse['capability'];
  states: Record<string, MlsRecoveryDiscoveryItem>;
}

export interface RemovedChannelSyncData {
  event_id: string;
  cid: string;
  channel_id: string;
  channel_type: string;
  parent_cid?: string;
  removed_at: string;
  removed_by: string;
  removal_type: 'self_remove' | 'kicked' | 'invite_rejected' | 'channel_deleted' | string;
  reason?: string | null;
  self_remove: boolean;
}

export interface RemovedChannelsSyncResult {
  events: RemovedChannelSyncData[];
  has_more: boolean;
  next_cursor?: RemovedSyncCursor;
}

/** Response from POST /v1/e2ee/sync */
export interface UnifiedSyncResponse extends APIResponse {
  removed_channels?: RemovedChannelsSyncResult;
  [cid: string]: ChannelSyncResult | RemovedChannelsSyncResult | unknown;
}

/** Response from POST /v1/e2ee/scope_sync */
export interface ScopeSyncResponse extends APIResponse {
  channels: Record<string, ScopeSyncResult>;
  removed_channels?: RemovedChannelsSyncResult;
}

// ============================================================
// Batch Topic E2EE Types
// ============================================================

export interface BatchAddMembersTopicBundle {
  group_generation?: number;
  group_id?: Uint8Array;
  topic_cid: string;
  commit: Uint8Array;
  welcome: Uint8Array;
  ratchet_tree: Uint8Array;
  group_info: Uint8Array;
  epoch: number;
}

export interface BatchAddMembersToTopicsRequest {
  target_user_ids: string[];
  topics: BatchAddMembersTopicBundle[];
}

export interface BatchExternalJoinTopicBundle {
  group_generation?: number;
  group_id?: Uint8Array;
  topic_cid: string;
  commit: Uint8Array;
  epoch: number;
  group_info?: Uint8Array;
}

export interface BatchExternalJoinTopicsRequest {
  topics: BatchExternalJoinTopicBundle[];
}

export interface BatchTopicResult {
  topic_cid: string;
  success: boolean;
  error?: string;
  epoch?: number;
}

export interface BatchTopicResponse extends APIResponse {
  results: BatchTopicResult[];
}

// ============================================================
// Types
// ============================================================

export type MlsRolloutMetricObservation =
  | {
      name: 'external_join_fallback';
      outcome: 'attempt' | 'success' | 'failure' | 'disabled';
      reason: 'no_matching_key_package' | 'active_member_recovery' | 'rollout_disabled';
    }
  | {
      name: 'delayed_commit';
      outcome: 'failure' | 'disabled';
      reason: 'process_error' | 'historical_replay_disabled';
    };

export interface MlsRolloutTelemetryResponse extends APIResponse {
  accepted: number;
}

export interface EncryptionManagerOptions {
  /** Show the authenticated list after identity checkpoint; publish packages through the existing startup owner after metadata hydration. */
  deferStartupKeyPackages?: boolean;
  /** SHA256 of actual loaded WASM bytes, provided by a verified loader. Required for validation ACK. */
  wasmArtifactSha256?: string;
  /** Explicit join-tree policy only; preserves not_before/range/crypto. Defaults to false. */
  allowExpiredJoinTreeLeaves?: boolean;
  /** Custom storage adapter. Defaults to IndexedDBEncryptionStorage. */
  storage?: EncryptionStorageAdapter;
  /** Path to the openmls WASM binary. Defaults to '/openmls_wasm_bg.wasm'. */
  wasmPath?: string;
  /**
   * Pre-loaded WASM module. If provided, skips dynamic import.
   * Prefer `loadOpenMlsWasm()` from `@ermis-network/ermis-chat-sdk` or
   * `@ermis-network/ermis-chat-sdk/encryption`, then pass the returned module as `wasmModule`.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  wasmModule?: any;
  /** Disable group-sponsored epoch archives for a staged rollout. Account-owned recovery remains enabled. */
  enableSponsoredArchives?: boolean;
  /**
   * Crypto provider for E2EE attachment asset encryption/hash/randomness.
   * Web defaults to WebCrypto + noble SHA-256. React Native must inject a
   * native-backed provider; AsyncStorage/plain JS crypto is not sufficient for
   * durable pending-send attachment state.
   */
  attachmentCryptoProvider?: E2eeAttachmentCryptoProvider;
  /**
   * Enables the client capability header for E2EE attachment multipart upload.
   * Defaults to false; production should keep this disabled until R2 multipart
   * smoke/lifecycle gates pass.
   */
  enableE2eeAttachmentMultipart?: boolean;
  /**
   * Max concurrent R2/S3 UploadPart PUTs for one E2EE multipart original.
   * Defaults to 3 and clamps to 1..4. Set to 1 to preserve the old
   * sequential upload behavior.
   */
  e2eeAttachmentMultipartUploadConcurrency?: number;
  /** Process ordered commits returned by reconnect/scope sync. Defaults to true. */
  enableHistoricalReplay?: boolean;
  /** Allow typed NoMatchingKeyPackage Welcome failures to trigger external join. Defaults to true. */
  enablePartialWelcomeFallback?: boolean;
  /** Run GroupInfo repair requests, claims, and retries. Defaults to true. */
  enableGroupInfoRepair?: boolean;
  /** Receives bounded rollout observations with no user, device, channel, or payload data. */
  onMlsRolloutMetric?: (observation: MlsRolloutMetricObservation) => void;
  /** Upload bounded rollout observations through the authenticated E2EE transport. Defaults to false. */
  enableMlsRolloutTelemetry?: boolean;
  /**
   * Maximum concurrent Web Workers for offline E2EE batch decryption (clamped 1..4).
   * Defaults to `min(4, max(2, cores - 1))`. Set to `1` for instant single-thread fallback.
   */
  maxDecryptWorkers?: number;
  /** Optional factory to create module Web Workers (e.g. Vite `new Worker(new URL(...), { type: 'module' })`). */
  decryptWorkerFactory?: () => Worker;
  /** Optional explicit URL for the OpenMLS decrypt Web Worker script. */
  decryptWorkerUrl?: string | URL;
  /** Optional injectable worker task runner (primarily for deterministic Node concurrency tests). */
  decryptWorkerRunner?: (task: {
    jobId: number;
    scopeCid: string;
    groupIdBytes: ArrayBuffer;
    groupBundle: ArrayBuffer;
    ciphertexts: ArrayBuffer[];
  }) => Promise<{
    jobId: number;
    scopeCid: string;
    messages: Array<{ content: ArrayBuffer; senderIndex: number; epoch: number; aad: ArrayBuffer }>;
    failedIndex?: number;
    errorCode?: string;
    errorMessage?: string;
    updatedGroupBundle: ArrayBuffer | null;
  }>;
}

/**
 * Structured payload encrypted inside mls_ciphertext.
 * Mirrors bellboy's MessageContent::Standard — the ENTIRE Standard
 * content variant is serialized to JSON, encrypted, and stored as
 * the opaque ciphertext blob. Server only sees envelope metadata.
 */
export interface E2eePayload {
  /** Message text */
  text: string;
  /** File/image/video attachments metadata */
  attachments?: E2eeAttachmentManifest[] | unknown[];
  /** Sticker URL */
  sticker_url?: string;
  /** Poll type: 'single' | 'multiple' */
  poll_type?: string;
  /** Poll choices vote counts */
  poll_choice_counts?: Record<string, number>;
  /** Latest poll choices */
  latest_poll_choices?: unknown[];
  /** Whether changing choices is allowed */
  allow_change_choice?: boolean;
  /** Whether the poll is closed */
  poll_closed?: boolean;
  /** E2EE edit history, encrypted inside the latest message snapshot */
  old_texts?: Array<{ text: string; created_at: string }>;
}

export interface DecryptResult {
  /** Parsed E2EE payload — full MessageContent::Standard */
  payload: E2eePayload;
  messageType: number;
  senderIndex: number;
  epoch: number;
  aad?: Uint8Array;
}

export interface WaterfallResult {
  decrypted: StoredMessage[];
  buffered: unknown[];
}

export type E2eeSyncStatus =
  | 'idle'
  | 'syncing'
  | 'needs_retry'
  | 'ready'
  | 'joined_welcome'
  | 'joined_external'
  | 'pending_external_join'
  | 'stale_group_info'
  | 'skipped'
  | 'failed';

export interface E2eeSyncState {
  cid: string;
  status: E2eeSyncStatus;
  started_cursor: string;
  processed_cursor: string;
  server_next_cursor?: string;
  started_event_cursor?: EventCursor;
  processed_event_cursor?: EventCursor;
  server_next_event_cursor?: EventCursor;
  has_more: boolean;
  needs_retry: boolean;
  processed_events: number;
  buffered_messages: number;
  max_observed_epoch?: number;
  error?: string;
}

export interface EnsureE2eeChannelResult {
  cid: string;
  status: E2eeSyncStatus;
  epoch?: number;
  sync_state?: E2eeSyncState;
  error?: string;
}

export type E2eeBootstrapStatus = 'idle' | 'running' | 'done' | 'failed';

export interface E2eeBootstrapProgress {
  total: number;
  completed: number;
  running_cid?: string;
  failed_cids: string[];
  status: E2eeBootstrapStatus;
}

export interface BootstrapKnownE2eeChannelsOptions {
  /** @internal Prepare local/retained/Welcome/join work; the session owner performs batch sync afterwards. */
  prepareOnly?: boolean;
  source?: 'startup' | 'channels_queried' | 'manual' | string;
  priorityActiveCid?: string;
  /** @internal Authoritative state captured after the final scope_sync page. */
  recoveryDiscoveryStates?: Record<string, MlsRecoveryDiscoveryAppliedItem>;
  /** @internal The server does not implement batch discovery for this session. */
  recoveryDiscoveryUnsupported?: boolean;
  /** @internal Restrict a scheduled deadline retry to these channels. */
  targetCids?: string[];
  /** @internal Scopes whose initial event page was already handled by the batch scope_sync. */
  scopeSyncedCids?: string[];
}

export interface BootstrapKnownE2eeChannelsResult extends E2eeBootstrapProgress {
  results: EnsureE2eeChannelResult[];
}

export type MessageDecryptionReason =
  | RepairIssueReason
  | NonNullable<RestoredMessage['reason']>
  | 'pin_locked'
  | 'no_recovery_vault'
  | 'invalid_envelope'
  | 'encryption_unavailable'
  | 'recovery_status_unavailable'
  | 'local_status_read_failed'
  | 'archive_check_incomplete'
  | 'recovered';

export interface RestoredMessage {
  epoch: number;
  messageId?: string;
  plaintext?: E2eePayload;
  source?: 'archive';
  createdAt?: string;
  message?: Record<string, unknown>;
  synced?: boolean;
  alreadyAvailable?: boolean;
  gap?: boolean;
  reason?:
    | 'no_archive'
    | 'no_matching_wrap'
    | 'missing_snapshot'
    | 'expired_restore_window'
    | 'adk_unwrap_error'
    | 'decrypt_error'
    | 'archive_access_denied'
    | 'archive_request_failed'
    | 'invalid_archive_material';
}

export type RepairMode = 'failed_only' | 'recheck_channel';

export interface RepairMessageResult {
  messageId: string;
  messageVersion: string;
  epoch?: number;
  createdAt?: string;
}

export interface RepairResult {
  newlyRepaired: RepairMessageResult[];
  stillFailed: RepairIssue[];
  alreadyAvailable: number;
  checked: number;
}

export type EncryptedChannelRepairMode = 'replay' | 'reset_local_state';

export interface EncryptedChannelRepairResult {
  cid: string;
  scopeCid: string;
  status: 'healthy' | 'replaying' | 'replay_failed' | 'reset_available' | 'resetting' | 'failed';
  requiresPin: boolean;
  resetAvailable: boolean;
  processedEvents: number;
  bufferedMessages: number;
  repairedMessages: number;
  stillFailed: number;
  messageRepair?: RepairResult;
  syncState?: E2eeSyncState;
  repairState?: ChannelRepairState;
  error?: string;
}

export interface RecoveryStatus {
  autoUnlockUnavailable?: boolean;
  hasVault: boolean;
  unlocked: boolean;
  hasIncompleteRestore: boolean;
  incompleteChannels: string[];
  channelsWithPermanentGaps: string[];
  restoreProgressWithIssues: RestoreProgressRecord[];
  e2eeBootstrapRunning?: boolean;
  e2eeBootstrapCompleted?: number;
  e2eeBootstrapTotal?: number;
}

/** Own-device, public-reference inventory; no private bytes leave the provider. */
export type KeyPackageOwnershipCursor = { created_at: string; id: string };
/** Exact signed public bytes for retry; matching private bundles stay only in provider storage. */
export type KeyPackageUploadOwner = {provider_bytes: Uint8Array; identity_bytes: Uint8Array; revision: string};
export type PendingKeyPackageUpload = {
  version: 1;
  operation_id: string;
  user_id: string;
  device_id: string;
  signing_identity_sha256: string;
  packages: Uint8Array[];
  package_sha256: string[];
  created_at: number;
  attempts?: number;
  retry_at?: number;
  disposition?: 'retained_invalid_or_expired' | 'retained_private_uncertain' | 'retained_server_rejected';
};
export type KeyPackageOwnershipRetry = {
  cursor: KeyPackageOwnershipCursor | null;
  attempts: number;
  next_retry_at: number;
};
/** Public metadata only. Never place provider, credential or private KeyPackage bytes here. */
export type KeyPackageOwnershipCheckpoint = {
  version: 1;
  user_id: string;
  device_id: string;
  signing_identity_sha256: string;
  scan_cursor: KeyPackageOwnershipCursor | null;
  scan_attempts: number;
  scan_next_retry_at: number;
  retry_queue: KeyPackageOwnershipRetry[];
  restart_scan_required: boolean;
  updated_at: number;
};
export type KeyPackageOwnershipEntry = { id: string; key_package_ref: Uint8Array; created_at: string };
export type KeyPackageOwnershipInventory = {
  version: 1;
  entries: KeyPackageOwnershipEntry[];
  next_cursor?: KeyPackageOwnershipCursor | null;
};
