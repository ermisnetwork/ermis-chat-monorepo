import {validateContinuationResponse} from "./channel_recovery";
import type {RecoveryContinuationRequest,RecoveryContinuationResponse} from "./channel_recovery";
import {MlsRequestProofCoordinator, type MlsProofOwner} from './mls_request_proof';
import {ScopeSyncCoordinator} from './scope_sync';
/**
 * E2EE (encryption) API methods for Ermis Chat
 *
 * All endpoints are under `/v1/e2ee/` and require JWT auth.
 * WASM module (openmls-wasm) handles the cryptographic operations client-side.
 */

import type { ErmisChat } from '../client';
import type {GroupInfoValidationAckRequest, GroupInfoValidationAckResponse} from './validation_ack';
import {
  E2EE_BYTES_HEADER,
  E2EE_BYTES_WIRE_FORMAT,
  encodeBytesToBase64,
  normalizeE2eeSyncEventBytes,
  normalizeMlsRecoveryDiscoveryResponseBytes,
  normalizeRequiredBytes,
  normalizeScopeSyncResponseBytes,
} from './encoding';
import type { APIResponse, ExtendableGenerics, DefaultGenerics } from '../types';
import type {
  ArchiveBlobRecord,
  ArchiveKeyWrapRecord,
  BatchAddMembersToTopicsRequest,
  BatchExternalJoinTopicsRequest,
  BatchTopicResponse,
  ChannelSyncResult,
  CiphertextCursor,
  CiphertextQueryResponse,
  CommitEvictionRequest,
  CommitEvictionResponse,
  DeviceKeyPackage,
  E2eeSyncEvent,
  EnableE2eeRequest,
  ExternalJoinRequest,
  ExternalJoinReceipt,
  GetGroupInfoResponse,
  GetKeyPackagesByCidResponse,
  GetKeyPackagesResponse,
  HistoricalCiphertext,
  CompleteE2eeAttachmentRequest,
  CompleteE2eeAttachmentResponse,
  DeleteE2eeAttachmentResponse,
  DownloadE2eeAttachmentGrantResponse,
  InitE2eeAttachmentRequest,
  InitE2eeAttachmentResponse,
  KeyPackageCountResponse,
  KeyPackageOwnershipCursor,
  KeyPackageOwnershipEntry,
  KeyPackageOwnershipInventory,
  KeyRotationRequest,
  ListArchiveAvailabilityResponse,
  MemberKeyPackages,
  MemberSnapshotRecord,
  MlsRolloutMetricObservation,
  MlsRolloutTelemetryResponse,
  EncryptionOperationResponse,
  QueryArchiveMaterialRequest,
  QueryEpochArchivesRequest,
  QueryEpochArchivesResponse,
  QueryE2eeAttachmentsRequest,
  QueryE2eeAttachmentsResponse,
  QuerySponsoredArchiveRecipientsResponse,
  RecoveryPublicKeyResponse,
  RecoveryVaultResponse,
  RemovedChannelsSyncResult,
  ScopeSyncResponse,
  SendE2eeMessageRequest,
  SponsoredArchiveRecipient,
  UnifiedSyncResponse,
  UpdateE2eeMessageRequest,
  UploadEpochArchiveRequest,
  UploadEpochArchiveResponse,
  UploadGroupInfoRequest,
  UploadGroupInfoResponse,
  GroupInfoRefreshResponse,
  GroupInfoRefreshRequest,
  ReportGroupInfoFailureRequest,
  UploadKeyPackagesRequest,
  UploadKeyPackagesResponse,
  UploadRecoveryVaultRequest,
  UploadRecoveryVaultResponse,
  EventCursor,
  RemovedSyncCursor,
  CompleteMlsRebootstrapRequest,
  MlsGenerationStateResponse,
  MlsRecoveryDiscoveryGeneration,
  MlsRecoveryDiscoveryResponse,
  MlsRebootstrapClaimResponse,
  MlsRebootstrapReceipt,
} from './types';

// ============================================================
// E2EE API Client
// ============================================================

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = any;
const scopeSyncCoordinators = new WeakMap<object, ScopeSyncCoordinator>();
type Base64Bytes = string;
type RawDeviceKeyPackage = Omit<DeviceKeyPackage, 'key_package'> & { key_package: Base64Bytes };
type RawMemberKeyPackages = Omit<MemberKeyPackages, 'key_packages'> & { key_packages: RawDeviceKeyPackage[] };
type RawGetKeyPackagesResponse = Omit<GetKeyPackagesResponse, 'key_packages'> & { key_packages: RawDeviceKeyPackage[] };
type RawGetKeyPackagesByCidResponse = Omit<GetKeyPackagesByCidResponse, 'members'> & {
  members: RawMemberKeyPackages[];
};
type RawGetGroupInfoResponse = Omit<GetGroupInfoResponse, 'group_info' | 'group_id'> & {
  group_info: Base64Bytes;
  group_id?: unknown;
};
type RawRecoveryVaultResponse = Omit<RecoveryVaultResponse, 'vault_bytes'> & { vault_bytes: Base64Bytes };
type RawRecoveryPublicKeyResponse = Omit<RecoveryPublicKeyResponse, 'public_key'> & { public_key: Base64Bytes };
type RawArchiveBlobRecord = Omit<ArchiveBlobRecord, 'encrypted_archive_bytes' | 'aead_nonce' | 'aead_aad'> & {
  encrypted_archive_bytes: Base64Bytes;
  aead_nonce: Base64Bytes;
  aead_aad: Base64Bytes;
};
type RawArchiveKeyWrapRecord = Omit<ArchiveKeyWrapRecord, 'hpke_kem_output' | 'hpke_ciphertext' | 'hpke_info'> & {
  hpke_kem_output: Base64Bytes;
  hpke_ciphertext: Base64Bytes;
  hpke_info: Base64Bytes;
};
type RawMemberSnapshotRecord = Omit<MemberSnapshotRecord, 'snapshot_bytes'> & { snapshot_bytes: Base64Bytes };
type RawQueryEpochArchivesResponse = Omit<QueryEpochArchivesResponse, 'blobs' | 'wraps' | 'snapshots'> & {
  blobs?: RawArchiveBlobRecord[];
  wraps?: RawArchiveKeyWrapRecord[];
  snapshots?: Record<string, RawMemberSnapshotRecord>;
};

type RawSponsoredArchiveRecipient = Omit<SponsoredArchiveRecipient, 'public_key'> & { public_key: unknown };
type RawQuerySponsoredArchiveRecipientsResponse = Omit<QuerySponsoredArchiveRecipientsResponse, 'recipients'> & {
  recipients: RawSponsoredArchiveRecipient[];
};
type RawHistoricalCiphertext = Omit<HistoricalCiphertext, 'mls_ciphertext'> & { mls_ciphertext: Base64Bytes };
type RawCiphertextQueryResponse = Omit<CiphertextQueryResponse, 'ciphertexts'> & {
  ciphertexts: RawHistoricalCiphertext[];
};
type RawMlsGenerationStateResponse = Omit<MlsGenerationStateResponse, 'group_id'> & { group_id?: unknown };
type RawMlsRecoveryDiscoveryResponse = Omit<MlsRecoveryDiscoveryResponse, 'states'> & {
  states: Record<
    string,
    | {
        result: 'state';
        generation: Omit<MlsRecoveryDiscoveryGeneration, 'group_id'> & {
          group_id?: unknown;
        };
        group_info_refresh: GroupInfoRefreshRequest | null;
      }
    | { result: 'error'; reason: string; retryable: boolean }
  >;
};
type RawMlsRebootstrapClaimResponse = Omit<MlsRebootstrapClaimResponse, 'recipient_key_packages'> & {
  recipient_key_packages: Array<Omit<MlsRebootstrapClaimResponse['recipient_key_packages'][number], 'key_package'> & {
    key_package: unknown;
  }>;
};
type RawMlsRebootstrapReceipt = Omit<MlsRebootstrapReceipt, 'group_id'> & { group_id?: unknown };

function encodeBytesField(bytes: Uint8Array, fieldName: string): Base64Bytes {
  return encodeBytesToBase64(normalizeRequiredBytes(bytes, fieldName));
}

function decodeBytesField(bytes: unknown, fieldName: string): Uint8Array {
  return normalizeRequiredBytes(bytes, fieldName);
}

function encodeKeyRotationRequest(data: KeyRotationRequest): Record<string, unknown> {
  return {
    ...data,
    ...(data.group_id ? { group_id: encodeBytesField(data.group_id, 'group_id') } : {}),
    commit: encodeBytesField(data.commit, 'commit'),
    group_info: encodeBytesField(data.group_info, 'group_info'),
  };
}

function encodeEnableE2eeRequest(data: EnableE2eeRequest): Record<string, unknown> {
  return {
    ...data,
    ...(data.commit ? { commit: encodeBytesField(data.commit, 'commit') } : {}),
    welcome: encodeBytesField(data.welcome, 'welcome'),
    ratchet_tree: encodeBytesField(data.ratchet_tree, 'ratchet_tree'),
    group_info: encodeBytesField(data.group_info, 'group_info'),
  };
}

function encodeGroupInfoRequest(data: UploadGroupInfoRequest): Record<string, unknown> {
  return { ...data, group_info: encodeBytesField(data.group_info, 'group_info'), ...(data.expected?{expected:{...data.expected,group_id:data.expected.group_id?encodeBytesField(data.expected.group_id,'group_id'):null}}:{}) };
}

function encodeExternalJoinRequest(data: ExternalJoinRequest): Record<string, unknown> {
  return {
    ...data,
    commit: encodeBytesField(data.commit, 'commit'),
    ...(data.group_id ? { group_id: encodeBytesField(data.group_id, 'group_id') } : {}),
    ...(data.group_info ? { group_info: encodeBytesField(data.group_info, 'group_info') } : {}),
  };
}

function encodeMlsRebootstrapCompletion(data: CompleteMlsRebootstrapRequest): Record<string, unknown> {
  return {
    ...data,
    group_id: encodeBytesField(data.group_id, 'group_id'),
    group_info: encodeBytesField(data.group_info, 'group_info'),
    ratchet_tree: encodeBytesField(data.ratchet_tree, 'ratchet_tree'),
    ...(data.welcome ? { welcome: encodeBytesField(data.welcome, 'welcome') } : {}),
    recipients: data.recipients.map((recipient) => ({
      ...recipient,
    })),
  };
}

function encodeCommitEvictionRequest(data: CommitEvictionRequest): Record<string, unknown> {
  return {
    ...data,
    ...(data.group_id ? { group_id: encodeBytesField(data.group_id, 'group_id') } : {}),
    commit: encodeBytesField(data.commit, 'commit'),
    group_info: encodeBytesField(data.group_info, 'group_info'),
  };
}

function encodeSendMessageRequest(data: SendE2eeMessageRequest): Record<string, unknown> {
  return {
    ...data,
    message: {
      ...data.message,
      mls_ciphertext: encodeBytesField(data.message.mls_ciphertext, 'mls_ciphertext'),
    },
  };
}

function encodeUpdateMessageRequest(data: UpdateE2eeMessageRequest): Record<string, unknown> {
  return {
    ...data,
    message: {
      ...data.message,
      mls_ciphertext: encodeBytesField(data.message.mls_ciphertext, 'mls_ciphertext'),
    },
  };
}

function encodeArchiveUploadRequest(data: UploadEpochArchiveRequest): Record<string, unknown> {
  return {
    ...data,
    encrypted_archive: {
      ciphertext: encodeBytesField(data.encrypted_archive.ciphertext, 'encrypted_archive.ciphertext'),
      nonce: encodeBytesField(data.encrypted_archive.nonce, 'encrypted_archive.nonce'),
      aead_aad: encodeBytesField(data.encrypted_archive.aead_aad, 'encrypted_archive.aead_aad'),
    },
    snapshot: {
      ...data.snapshot,
      snapshot_bytes: encodeBytesField(data.snapshot.snapshot_bytes, 'snapshot.snapshot_bytes'),
    },
    wraps: data.wraps.map((wrap) => ({
      ...wrap,
      hpke_kem_output: encodeBytesField(wrap.hpke_kem_output, 'wrap.hpke_kem_output'),
      hpke_ciphertext: encodeBytesField(wrap.hpke_ciphertext, 'wrap.hpke_ciphertext'),
      hpke_info: encodeBytesField(wrap.hpke_info, 'wrap.hpke_info'),
    })),
  };
}

function encodeBatchAddMembersToTopicsRequest(data: BatchAddMembersToTopicsRequest): Record<string, unknown> {
  return {
    ...data,
    topics: data.topics.map((topic) => ({
      ...topic,
    ...(topic.group_id ? { group_id: encodeBytesField(topic.group_id, 'group_id') } : {}),
      commit: encodeBytesField(topic.commit, 'topic.commit'),
      welcome: encodeBytesField(topic.welcome, 'topic.welcome'),
      ratchet_tree: encodeBytesField(topic.ratchet_tree, 'topic.ratchet_tree'),
      group_info: encodeBytesField(topic.group_info, 'topic.group_info'),
    })),
  };
}

function encodeBatchExternalJoinTopicsRequest(data: BatchExternalJoinTopicsRequest): Record<string, unknown> {
  return {
    ...data,
    topics: data.topics.map((topic) => ({
      ...topic,
    ...(topic.group_id ? { group_id: encodeBytesField(topic.group_id, 'group_id') } : {}),
      commit: encodeBytesField(topic.commit, 'topic.commit'),
      ...(topic.group_info ? { group_info: encodeBytesField(topic.group_info, 'topic.group_info') } : {}),
    })),
  };
}

function decodeDeviceKeyPackage(raw: RawDeviceKeyPackage): DeviceKeyPackage {
  return { ...raw, key_package: decodeBytesField(raw.key_package, 'key_package') };
}

function decodeKeyPackagesByCidResponse(raw: RawGetKeyPackagesByCidResponse): GetKeyPackagesByCidResponse {
  return {
    ...raw,
    members: raw.members.map((member) => ({
      ...member,
      key_packages: member.key_packages.map(decodeDeviceKeyPackage),
    })),
  };
}

function decodeArchiveBlob(raw: RawArchiveBlobRecord): ArchiveBlobRecord {
  return {
    ...raw,
    encrypted_archive_bytes: decodeBytesField(raw.encrypted_archive_bytes, 'encrypted_archive_bytes'),
    aead_nonce: decodeBytesField(raw.aead_nonce, 'aead_nonce'),
    aead_aad: decodeBytesField(raw.aead_aad, 'aead_aad'),
  };
}

function decodeArchiveKeyWrap(raw: RawArchiveKeyWrapRecord): ArchiveKeyWrapRecord {
  return {
    ...raw,
    hpke_kem_output: decodeBytesField(raw.hpke_kem_output, 'hpke_kem_output'),
    hpke_ciphertext: decodeBytesField(raw.hpke_ciphertext, 'hpke_ciphertext'),
    hpke_info: decodeBytesField(raw.hpke_info, 'hpke_info'),
  };
}

function decodeMemberSnapshot(raw: RawMemberSnapshotRecord): MemberSnapshotRecord {
  return { ...raw, snapshot_bytes: decodeBytesField(raw.snapshot_bytes, 'snapshot_bytes') };
}

/**
 * E2EE API wrapper — instantiate via `new E2eeClient(ermisChatClient)`
 *
 * @example
 * ```ts
 * const e2ee = new E2eeClient(chatClient);
 * await e2ee.uploadKeyPackages({ key_packages: [kpBytes1, kpBytes2] });
 * ```
 */
export class E2eeClient<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> {
  private client: AnyClient;
  private proofCoordinator?: MlsRequestProofCoordinator;

  constructor(client: ErmisChat<ErmisChatGenerics>, captureProofOwner?: () => MlsProofOwner) {
    this.client = client;
    const capture = captureProofOwner || (() => {
      const manager = (client as any).encryptionManager;
      if (typeof manager?.captureMlsRequestProofOwner !== 'function') throw Object.assign(new Error('client_upgrade_required'), {code:'client_upgrade_required'});
      return manager.captureMlsRequestProofOwner();
    });
    this.proofCoordinator = new MlsRequestProofCoordinator(client, capture);
  }

  async initializeMlsRequestProof(): Promise<void> {
    await this.proofCoordinator!.ensureRegistration();
  }

  private _signedRequest<T>(operation: number, type: string, url: string, data?: unknown, options: any = {}): Promise<T> {
    return this.client.doAxiosRequest(type, url, data, {timeout: 5000, ...options,
      headers: {...this.deviceHeaders, ...(options.headers || {})},
      __mlsDeadline: Math.min(options.__mlsDeadline ?? Infinity, Date.now() + 5000),
      __mlsRequestProof: this.proofCoordinator!.prepare(operation, options.__mlsRequestId)});
  }

  private get baseURL(): string {
    return this.client.baseURL;
  }

  /** Build headers with X-Device-ID if available */
  private get deviceHeaders(): Record<string, string> {
    const deviceId = (this.client as any).deviceId;
    return {
      [E2EE_BYTES_HEADER]: E2EE_BYTES_WIRE_FORMAT,
      ...(deviceId ? { 'X-Device-ID': deviceId } : {}),
    };
  }

  /** POST with X-Device-ID header */
  private async _post<T>(url: string, data?: unknown, headers?: Record<string, string>, timeout?: number): Promise<T> {
    return await (this.client as any).doAxiosRequest('post', url, data, {
      headers: { ...this.deviceHeaders, ...(headers || {}) },
      ...(timeout ? {timeout} : {}),
    });
  }

  /** GET with X-Device-ID header */
  private async _get<T>(url: string, params?: Record<string, unknown>): Promise<T> {
    return await (this.client as any).doAxiosRequest('get', url, null, {
      params: params || {},
      headers: this.deviceHeaders,
    });
  }

  /** DELETE with X-Device-ID header */
  private async _delete<T>(url: string): Promise<T> {
    return await (this.client as any).doAxiosRequest('delete', url, null, {
      headers: this.deviceHeaders,
    });
  }

  // ---- KeyPackage Management ----

  /** Upload TLS-serialized KeyPackages for the current device. Requires `X-Device-ID` header. */
  async uploadKeyPackages(data: UploadKeyPackagesRequest, operationId?: string, budget?: {signal: AbortSignal; deadline: number}): Promise<UploadKeyPackagesResponse> {
    return await this._signedRequest(6, 'post', this.baseURL + '/v1/e2ee/key_packages', {
      key_packages: data.key_packages.map((kp) => encodeBytesField(kp, 'key_package')),
    }, {__mlsRequestId: operationId, signal: budget?.signal, __mlsDeadline: budget?.deadline});
  }

  /** Check remaining KeyPackage count for the current user. */
  async getKeyPackageCount(reason: 'manual' | 'group_join' = 'manual'): Promise<KeyPackageCountResponse> {
    return await this._get(this.baseURL + '/v1/e2ee/key_packages/count', { reason });
  }

  async getKeyPackageOwnership(cursor?: KeyPackageOwnershipCursor, budget?: {signal: AbortSignal; deadline: number}): Promise<KeyPackageOwnershipInventory> {
    const raw = await this._signedRequest<KeyPackageOwnershipInventory>(1, 'get', this.baseURL + '/v1/e2ee/key_packages/ownership/inventory', undefined,
      {params: cursor ? { after_created_at: cursor.created_at, after_id: cursor.id } : {}, signal: budget?.signal, __mlsDeadline: budget?.deadline});
    return { ...raw, entries: raw.entries.map((entry) => ({ ...entry,
      key_package_ref: normalizeRequiredBytes(entry.key_package_ref, 'key_package_ref'),
    })) };
  }

  async reconcileKeyPackageOwnership(missing: Pick<KeyPackageOwnershipEntry, 'id' | 'key_package_ref'>[], budget?: {signal: AbortSignal; deadline: number}): Promise<{ retired: number }> {
    return this._signedRequest(2, 'post', this.baseURL + '/v1/e2ee/key_packages/ownership/reconcile', {
      missing: missing.map((entry) => ({ id: entry.id, key_package_ref: encodeBytesField(entry.key_package_ref, 'key_package_ref') })),
    }, {signal: budget?.signal, __mlsDeadline: budget?.deadline});
  }

  /** Submit a privacy-bounded batch through the authenticated device transport. */
  async reportMlsRolloutTelemetry(
    observations: MlsRolloutMetricObservation[],
  ): Promise<MlsRolloutTelemetryResponse> {
    return await this._post(this.baseURL + '/v1/e2ee/rollout/telemetry', {
      platform: 'web',
      observations,
    });
  }

  /** Consume one KeyPackage per device of the target user. */
  async getKeyPackages(targetUserId: string): Promise<GetKeyPackagesResponse> {
    const raw = await this._get<RawGetKeyPackagesResponse>(this.baseURL + `/v1/e2ee/key_packages/${targetUserId}`);
    return {
      ...raw,
      key_packages: raw.key_packages.map(decodeDeviceKeyPackage),
    };
  }

  /**
   * Consume one KeyPackage per device for channel members.
   * Always excludes the sender (caller). Optionally filter by specific user IDs.
   *
   * @param channelType - e.g. "messaging"
   * @param channelId - channel ID
   * @param targetUserIds - optional: only fetch KPs for these users (for add_members).
   *                        If omitted, returns KPs for ALL members except sender (for enable E2EE).
   */
  async getKeyPackagesByCid(
    channelType: string,
    channelId: string,
    targetUserIds?: string[],
  ): Promise<GetKeyPackagesByCidResponse> {
    const raw = await this._post<RawGetKeyPackagesByCidResponse>(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/key_packages`,
      {
        target_user_ids: targetUserIds,
      },
    );
    return decodeKeyPackagesByCidResponse(raw);
  }

  /**
   * Fetch and consume one KeyPackage per device for a list of user IDs.
   * Does NOT require a channel to exist — use this when creating a new E2EE channel.
   * Sender is auto-excluded server-side (also skipped if listed explicitly).
   *
   * @param userIds - List of user IDs to fetch KPs for (sender will be excluded server-side)
   */
  async getKeyPackagesByUserIds(userIds: string[], countPerDevice?: number): Promise<GetKeyPackagesByCidResponse> {
    const raw = await this._post<RawGetKeyPackagesByCidResponse>(this.baseURL + '/v1/e2ee/key_packages/batch', {
      user_ids: userIds,
      ...(countPerDevice && countPerDevice > 1 ? { count_per_device: countPerDevice } : {}),
    });
    return decodeKeyPackagesByCidResponse(raw);
  }

  // ---- Recovery Vault ----

  async uploadRecoveryVault(data: UploadRecoveryVaultRequest): Promise<UploadRecoveryVaultResponse> {
    return await this._post<UploadRecoveryVaultResponse>(this.baseURL + '/v1/e2ee/recovery/vault', {
      vault_bytes: encodeBytesField(data.vault_bytes, 'vault_bytes'),
      ...(data.expected_revision !== undefined ? { expected_revision: data.expected_revision } : {}),
    });
  }

  async getRecoveryVault(): Promise<RecoveryVaultResponse> {
    const raw = await this._get<RawRecoveryVaultResponse>(this.baseURL + '/v1/e2ee/recovery/vault');
    return { ...raw, vault_bytes: decodeBytesField(raw.vault_bytes, 'vault_bytes') };
  }

  async getRecoveryPublicKey(userId: string): Promise<RecoveryPublicKeyResponse> {
    const raw = await this._get<RawRecoveryPublicKeyResponse>(this.baseURL + `/v1/e2ee/recovery/public_key/${userId}`);
    return { ...raw, public_key: decodeBytesField(raw.public_key, 'public_key') };
  }

  // ---- Epoch Archives ----

  async uploadEpochArchive(
    channelType: string,
    channelId: string,
    data: UploadEpochArchiveRequest,
  ): Promise<UploadEpochArchiveResponse> {
    return await this._post(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/epoch_archives`,
      encodeArchiveUploadRequest(data),
    );
  }

  async querySponsoredArchiveRecipients(
    channelType: string,
    channelId: string,
    groupGeneration: number,
    epoch: number,
  ): Promise<QuerySponsoredArchiveRecipientsResponse> {
    const raw = await this._post<RawQuerySponsoredArchiveRecipientsResponse>(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/epoch_archives/recipients/query`,
      { group_generation: groupGeneration, epoch },
    );
    return {
      ...raw,
      recipients: raw.recipients.map((recipient) => ({
        ...recipient,
        public_key: decodeBytesField(recipient.public_key, 'recipient.public_key'),
      })),
    };
  }

  async queryEpochArchives(
    channelType: string,
    channelId: string,
    data: QueryEpochArchivesRequest,
    timeout?: number,
  ): Promise<QueryEpochArchivesResponse> {
    const raw = await this._post<RawQueryEpochArchivesResponse>(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/epoch_archives/query`,
      data,
      undefined,
      timeout,
    );
    return {
      ...raw,
      blobs: raw.blobs?.map(decodeArchiveBlob),
      wraps: raw.wraps?.map(decodeArchiveKeyWrap),
      snapshots: raw.snapshots
        ? Object.fromEntries(
            Object.entries(raw.snapshots).map(([hash, snapshot]) => [hash, decodeMemberSnapshot(snapshot)]),
          )
        : undefined,
    };
  }

  async listArchiveAvailability(
    channelType: string,
    channelId: string,
    data: { group_generation?: number; cursor?: string; limit?: number } = {},
  ): Promise<ListArchiveAvailabilityResponse> {
    return await this._post<ListArchiveAvailabilityResponse>(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/epoch_archives/availability/query`,
      data,
    );
  }

  async queryArchiveMaterial(
    channelType: string,
    channelId: string,
    data: QueryArchiveMaterialRequest,
  ): Promise<QueryEpochArchivesResponse> {
    const raw = await this._post<RawQueryEpochArchivesResponse>(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/epoch_archives/material/query`,
      data,
    );
    return {
      ...raw,
      blobs: raw.blobs?.map(decodeArchiveBlob),
      wraps: raw.wraps?.map(decodeArchiveKeyWrap),
      snapshots: raw.snapshots
        ? Object.fromEntries(
            Object.entries(raw.snapshots).map(([hash, snapshot]) => [hash, decodeMemberSnapshot(snapshot)]),
          )
        : undefined,
    };
  }

  async getArchiveSnapshot(
    channelType: string,
    channelId: string,
    hash: string,
    groupGeneration = 0,
  ): Promise<MemberSnapshotRecord> {
    const raw = await this._get<RawMemberSnapshotRecord>(
      this.baseURL +
        `/v1/e2ee/channels/${channelType}/${channelId}/epoch_archives/snapshot/${hash}?group_generation=${groupGeneration}`,
    );
    return decodeMemberSnapshot(raw);
  }

  async queryArchiveCiphertexts(
    channelType: string,
    channelId: string,
    data: {
      group_generation?: number;
      epoch_from: number;
      epoch_to: number;
      cursor?: CiphertextCursor;
      limit?: number;
    },
  ): Promise<CiphertextQueryResponse> {
    const raw = await this._post<RawCiphertextQueryResponse>(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/epoch_archives/ciphertexts/query`,
      data,
    );
    return {
      ...raw,
      ciphertexts: raw.ciphertexts.map((ciphertext) => ({
        ...ciphertext,
        mls_ciphertext: decodeBytesField(ciphertext.mls_ciphertext, 'mls_ciphertext'),
      })),
    };
  }

  // ---- Enable E2EE ----

  /** Upgrade a standard channel to E2EE. Admin or channel Owner only. All members must have accepted their invites. */
  async enableE2ee(
    channelType: string,
    channelId: string,
    data: EnableE2eeRequest,
  ): Promise<EncryptionOperationResponse> {
    return await this._post(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/enable`,
      encodeEnableE2eeRequest(data),
    );
  }

  // NOTE: addMembers has been removed — add_members is now handled through
  // the standard edit_channel endpoint (POST /channels/{type}/{id}).
  // See EncryptionManager.addMembers() in encryption/manager.ts for the updated flow.

  // removeMember — REMOVED
  // Merged into edit_channel_handler (RemoveMembers branch).
  // Use channel.removeMembersE2ee() which calls the standard POST /channels/{type}/{id} endpoint.
  // See EncryptionManager.evictMember() in encryption/manager.ts for the updated flow.

  /** Key rotation (self update): rotate own key material for forward secrecy. */
  async keyRotation(
    channelType: string,
    channelId: string,
    data: KeyRotationRequest,
  ): Promise<EncryptionOperationResponse> {
    return await this._post(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/key_rotation`,
      encodeKeyRotationRequest(data),
    );
  }

  // ---- E2EE Messaging & Sync ----

  /** Send an encrypted E2EE message. */
  async sendMessage(channelType: string, channelId: string, data: SendE2eeMessageRequest, options: {reconcileOnly?: boolean} = {}): Promise<APIResponse> {
    const response = await this._post<APIResponse>(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/message${options.reconcileOnly ? '/reconcile' : ''}`,
      encodeSendMessageRequest(data),
    );
    if (options.reconcileOnly) {
      // A generic HTTP200 or optimistic/local record cannot settle an unknown
      // ciphertext. The new endpoint must return the canonical bound message.
      const value = (response as any)?.message;
      let matches = false;
      try {
        const cipher = decodeBytesField(value?.mls_ciphertext, 'message.mls_ciphertext');
        matches = value?.id === data.message.id && value.cid === `${channelType}:${channelId}` &&
          value.device_id === this.client.deviceId && value.content_type === 'mls' &&
          value.mls_epoch === data.message.mls_epoch && (value.group_generation || 0) === (data.message.group_generation || 0) &&
          (!data.message.e2ee_group_id || value.e2ee_group_id === data.message.e2ee_group_id) &&
          Number.isSafeInteger(value.msg_seq) && value.msg_seq > 0 &&
          Number.isSafeInteger(value.last_event_seq) && value.last_event_seq > 0 &&
          typeof value.created_at === 'string' && Number.isFinite(Date.parse(value.created_at)) &&
          cipher.length === data.message.mls_ciphertext.length && cipher.every((byte, i) => byte === data.message.mls_ciphertext[i]);
      } catch { matches = false; }
      if (!matches) throw Object.assign(new Error('Canonical application receipt is missing or invalid'), {code: 'application_receipt_invalid', retryable: true});
    }
    return response;
  }

  /** Initialize E2EE attachment upload and receive presigned PUT URLs. */
  async initAttachment(
    channelType: string,
    channelId: string,
    data: InitE2eeAttachmentRequest,
    options: { multipart?: boolean } = {},
  ): Promise<InitE2eeAttachmentResponse> {
    return await this._post(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/attachments/init`,
      data,
      options.multipart ? { 'X-Ermis-E2EE-Attachment-Upload': 'multipart-v1' } : undefined,
    );
  }

  /** Query confirmed E2EE attachment projections for Channel Info media/files tabs. */
  async queryE2eeAttachments(
    channelType: string,
    channelId: string,
    data: QueryE2eeAttachmentsRequest = {},
  ): Promise<QueryE2eeAttachmentsResponse> {
    return await this._post(this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/attachments/query`, data);
  }

  /** Complete an E2EE attachment after direct object upload. */
  async completeAttachment(
    channelType: string,
    channelId: string,
    attachmentId: string,
    data: CompleteE2eeAttachmentRequest,
  ): Promise<CompleteE2eeAttachmentResponse> {
    return await this._post(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/attachments/${attachmentId}/complete`,
      data,
    );
  }

  /** Request a presigned GET URL for a confirmed E2EE attachment asset. */
  async downloadAttachmentGrant(
    channelType: string,
    channelId: string,
    attachmentId: string,
    assetId: string,
  ): Promise<DownloadE2eeAttachmentGrantResponse> {
    return await this._post(
      this.baseURL +
        `/v1/e2ee/channels/${channelType}/${channelId}/attachments/${attachmentId}/assets/${assetId}/download-grant`,
      {},
    );
  }

  /** Cancel an unbound E2EE attachment. */
  async deleteAttachment(
    channelType: string,
    channelId: string,
    attachmentId: string,
  ): Promise<DeleteE2eeAttachmentResponse> {
    return await this._delete(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/attachments/${attachmentId}`,
    );
  }

  /** Update an encrypted E2EE message snapshot. */
  async updateMessage(
    channelType: string,
    channelId: string,
    messageId: string,
    data: UpdateE2eeMessageRequest,
  ): Promise<APIResponse> {
    return await this._post(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/${messageId}`,
      encodeUpdateMessageRequest(data),
    );
  }

  /**
   * Per-channel sync: fetch protocol + application events for a single channel.
   * @param since RFC3339 timestamp cursor
   * @param limit Max events to return (default 100, server caps at 200)
   */
  async syncChannel(
    channelType: string,
    channelId: string,
    since: string,
    limit: number = 100,
  ): Promise<ChannelSyncResult> {
    const raw = await this._get<ChannelSyncResult>(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/sync`,
      {
        since,
        limit,
      },
    );
    raw.events = raw.events.map(normalizeE2eeSyncEventBytes);
    return raw;
  }

  /**
   * Unified sync: fetch all protocol + application events across multiple E2EE channels.
   * @param cursors Map of CID → last sync timestamp (RFC3339)
   * @param limit Max events per channel (default 100, server caps at 200)
   */
  async syncAll(
    cursors: Record<string, string>,
    limit: number = 100,
    removedCursor?: RemovedSyncCursor,
  ): Promise<UnifiedSyncResponse> {
    const body: { cursors: Record<string, string>; limit: number; removed_cursor?: RemovedSyncCursor } = {
      cursors,
      limit,
    };
    if (removedCursor !== undefined) {
      body.removed_cursor = removedCursor;
    }
    const raw = await this._post<UnifiedSyncResponse>(this.baseURL + '/v1/e2ee/sync', body);
    for (const value of Object.values(raw)) {
      const result = value as { events?: unknown[] } | undefined;
      if (result && 'events' in result && Array.isArray(result.events)) {
        result.events = result.events.map(normalizeE2eeSyncEventBytes);
      }
    }
    return raw;
  }

  /**
   * Scope sync: fetch ordered protocol, application, and metadata events for each E2EE scope.
   * Non-gated topics inherit their parent scope, so clients keep one composite cursor per scope.
   */
  async scopeSync(
    cursors: Record<string, EventCursor>,
    limit: number = 100,
    removedCursor?: RemovedSyncCursor | null,
  ): Promise<ScopeSyncResponse> {
    const body: {
      cursors: Record<string, EventCursor>;
      limit: number;
      removed_cursor?: RemovedSyncCursor | null;
    } = {
      cursors: Object.fromEntries(Object.entries(cursors).map(([cid, cursor]) => [cid, {...cursor}])),
      limit,
    };
    if (removedCursor !== undefined) {
      body.removed_cursor = removedCursor ? {...removedCursor} : removedCursor;
    }
    let coordinator = scopeSyncCoordinators.get(this.client);
    if (!coordinator) { coordinator = new ScopeSyncCoordinator(); scopeSyncCoordinators.set(this.client, coordinator); }
    // Canonical full request identity: subset, cursor, limit and removed stream
    // must all agree. Never reuse successful pages across observations.
    const key = JSON.stringify([this.baseURL, Object.entries(body.cursors).sort(([a], [b]) => a.localeCompare(b))
      .map(([cid, cursor]) => [cid, cursor.created_at, cursor.event_id]), limit,
      removedCursor === undefined ? ['omitted'] : removedCursor === null ? ['initial'] : [removedCursor.removed_at, removedCursor.event_id]]);
    const capture = () => {
      const client = this.client, auth = client._captureAuthScope?.(),
        manager = client.encryptionManager,
        values = [client.baseURL, client.userID, client.deviceId, manager, client.tokenManager, manager?.identity,
          manager?.storage, manager?.e2eeClient, manager?._wasmArtifactSha256, manager?.storage?.storageScopeRevision];
      return () => {
        auth?.assertCurrent();
        const current = client.encryptionManager;
        if (values.some((value, i) => value !== [client.baseURL, client.userID, client.deviceId, current, client.tokenManager, current?.identity,
          current?.storage, current?.e2eeClient, current?._wasmArtifactSha256, current?.storage?.storageScopeRevision][i])) {
          throw Object.assign(new Error('Scope sync session changed'), {code: 'recovery_scope_changed'});
        }
      };
    };
    return coordinator.run(key, capture, async () => {
      // A successful status line is insufficient: an incomplete response body
      // must not hold the manager's global receive gate indefinitely. The host
      // carries this read budget through token renewal and any auth retry.
      const scopeCount = Object.keys(body.cursors).length;
      const raw = await (this.client as any).doAxiosRequest('post', this.baseURL + '/sync', {...body, project_id: this.client.projectId}, {
        headers: this.deviceHeaders,
        timeout: Math.min(30000, Math.max(5000, scopeCount * 500)),
      });
      return normalizeScopeSyncResponseBytes(raw);
    });
  }

  /** Discover authoritative generation and repair state for up to 200 E2EE channels. */
  async discoverMlsRecovery(cids: string[], protocolVersion = 1): Promise<MlsRecoveryDiscoveryResponse> {
    if (cids.length > 200) throw new Error('Recovery discovery exceeds CID bound');
    // One durable read observation maps to one POST; host auth renewal is separate.
    const raw: RawMlsRecoveryDiscoveryResponse = await (this.client as any).doAxiosRequest('post',
      this.baseURL + '/v1/e2ee/mls/recovery/discover', {protocol_version: protocolVersion, cids},
      {headers: this.deviceHeaders, timeout: 5000, maxBodyLength: 131072, maxContentLength: 1048576, __tokenRefreshAttempted: true});
    return normalizeMlsRecoveryDiscoveryResponseBytes(raw) as MlsRecoveryDiscoveryResponse;
  }

  // ============================================================
  // GroupInfo & External Join
  // ============================================================

  /**
   * Upload GroupInfo for a channel (UPSERT — overwrites old)
   * Called after every successful commit to enable External Join
   */
  async uploadGroupInfo(
    channelType: string,
    channelId: string,
    data: UploadGroupInfoRequest,
  ): Promise<UploadGroupInfoResponse> {
    return await this._post(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/group_info`,
      encodeGroupInfoRequest(data),
    );
  }

  /** One HTTP step per durable GI reservation; host credential renewal is independent. */
  async observeGroupInfoRefresh(channelType:string,channelId:string):Promise<GroupInfoRefreshResponse> {
    return (this.client as any).doAxiosRequest('get',this.baseURL+`/v1/e2ee/channels/${channelType}/${channelId}/group_info/refresh`,undefined,
      {headers:this.deviceHeaders,timeout:5000,maxContentLength:65536,__tokenRefreshAttempted:true});
  }
  async reserveGroupInfoRefreshClaim(channelType:string,channelId:string,requestId:string):Promise<GroupInfoRefreshRequest> {
    return (this.client as any).doAxiosRequest('post',this.baseURL+`/v1/e2ee/channels/${channelType}/${channelId}/group_info/refresh/claim`,{request_id:requestId},
      {headers:this.deviceHeaders,timeout:5000,maxBodyLength:4096,maxContentLength:65536,__tokenRefreshAttempted:true});
  }
  async submitReservedGroupInfo(channelType:string,channelId:string,body:UploadGroupInfoRequest):Promise<UploadGroupInfoResponse> {
    return (this.client as any).doAxiosRequest('post',this.baseURL+`/v1/e2ee/channels/${channelType}/${channelId}/group_info`,encodeGroupInfoRequest(body),
      {headers:this.deviceHeaders,timeout:5000,maxBodyLength:2097152,maxContentLength:65536,__tokenRefreshAttempted:true});
  }

  async getGroupInfoRefresh(channelType: string, channelId: string): Promise<GroupInfoRefreshResponse> {
    return await this._get(this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/group_info/refresh`);
  }

  async continueRecovery(channelType:string,channelId:string,body:RecoveryContinuationRequest):Promise<RecoveryContinuationResponse> {
    const result=await this._signedRequest<RecoveryContinuationResponse>(8,'post',this.baseURL+`/v1/e2ee/channels/${channelType}/${channelId}/recovery/continue`,body,
      {timeout:5000,maxBodyLength:4096,maxContentLength:16384,__tokenRefreshAttempted:true});
    validateContinuationResponse(result,`${channelType}:${channelId}`);return result;
  }

  async acknowledgeGroupInfoValidation(body: GroupInfoValidationAckRequest): Promise<GroupInfoValidationAckResponse> {
    // Every ACK POST consumes a durable reservation. Credential renewal stays
    // in the host auth flow; do not hide a second POST inside one reservation.
    return this._signedRequest(3, 'post',this.baseURL + '/v1/e2ee/group_info/validation_ack',body,
      {headers:this.deviceHeaders,timeout:5000,maxBodyLength:1024,maxContentLength:1024,__tokenRefreshAttempted:true});
  }

  async claimGroupInfoRefresh(
    channelType: string,
    channelId: string,
    requestId: string,
  ): Promise<GroupInfoRefreshRequest> {
    return await this._post(this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/group_info/refresh/claim`, {
      request_id: requestId,
    });
  }

  async getGroupInfoPublicationMarker(channelType:string,channelId:string):Promise<{marker:null|{request_id:string;group_generation:number;epoch:number;observed_hash:string|null}}> {
    return (this.client as any).doAxiosRequest('get',this.baseURL+`/v1/e2ee/channels/${channelType}/${channelId}/group_info/refresh`,undefined,
      {headers:this.deviceHeaders,timeout:5000,maxContentLength:65536,__tokenRefreshAttempted:true});
  }

  async reportGroupInfoFailure(
    channelType: string,
    channelId: string,
    data: ReportGroupInfoFailureRequest,
  ): Promise<GroupInfoRefreshResponse> {
    return await this._post(this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/group_info/refresh`, data);
  }

  /**
   * Get GroupInfo for a channel (for External Join)
   * Multi-device: must be member. Public channel: anyone.
   */
  async getGroupInfo(channelType: string, channelId: string): Promise<GetGroupInfoResponse> {
    const raw = await this._get<RawGetGroupInfoResponse>(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/group_info`,
    );
    return {
      ...raw,
      group_info: decodeBytesField(raw.group_info, 'group_info'),
      group_id: raw.group_id == null ? null : decodeBytesField(raw.group_id, 'group_id'),
    };
  }

  /**
   * Submit external join commit to server
   * Multi-device: only broadcast commit. Public channel: insert member + system msg + commit.
   */
  async externalJoin(
    channelType: string,
    channelId: string,
    data: ExternalJoinRequest,
  ): Promise<EncryptionOperationResponse> {
    const url = this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/external_join`;
    if (!data.operation_id || !(data.group_info instanceof Uint8Array) || !data.group_info.length) {
      throw Object.assign(new Error('External join requires an operation UUID and GroupInfo'), {code: 'client_upgrade_required'});
    }
    const body = encodeExternalJoinRequest(data);
    return this._signedRequest(4, 'post', url, this.client._withProjectId?.(body) ?? body);
  }

  async getExternalJoinReceipt(channelType: string, channelId: string, operationId: string): Promise<ExternalJoinReceipt> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(operationId)) {
      throw new Error('[Encryption] Invalid External Join operation UUID');
    }
    const raw = await this._signedRequest<Omit<ExternalJoinReceipt, 'group_id'> & {group_id: unknown}>(5, 'get',
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/external_join/operations/${operationId}`,
    );
    return {...raw, group_id: raw.group_id == null ? null : decodeBytesField(raw.group_id, 'group_id')};
  }

  async getMlsGenerationState(
    channelType: string,
    channelId: string,
    protocolVersion = 1,
  ): Promise<MlsGenerationStateResponse> {
    const raw: RawMlsGenerationStateResponse = await this.client.doAxiosRequest('get',
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/generation`, null, {
        params: {protocol_version: protocolVersion}, headers: this.deviceHeaders, timeout: 5000,
        __mlsDeadline: Date.now() + 5000,
      });
    return {
      ...raw,
      group_id: raw.group_id == null ? null : decodeBytesField(raw.group_id, 'group_id'),
    };
  }

  async claimMlsRebootstrap(
    channelType: string,
    channelId: string,
    request: {
      operation_key: string;
      expected_generation: number;
      expected_epoch: number;
      protocol_version: number;
    },
  ): Promise<MlsRebootstrapClaimResponse> {
    const raw = await this._post<RawMlsRebootstrapClaimResponse>(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/rebootstrap/claim`,
      request,
    );
    return {
      ...raw,
      recipient_key_packages: raw.recipient_key_packages.map((recipient) => ({
        ...recipient,
        key_package: decodeBytesField(recipient.key_package, 'key_package'),
      })),
    };
  }

  async completeMlsRebootstrap(
    channelType: string,
    channelId: string,
    request: CompleteMlsRebootstrapRequest,
  ): Promise<MlsRebootstrapReceipt> {
    const raw = await this._post<RawMlsRebootstrapReceipt>(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/rebootstrap/complete`,
      encodeMlsRebootstrapCompletion(request),
    );
    return { ...raw, group_id: raw.group_id == null ? null : decodeBytesField(raw.group_id, 'group_id') };
  }

  async getMlsRebootstrapReceipt(
    channelType: string,
    channelId: string,
    operationId: string,
  ): Promise<MlsRebootstrapReceipt> {
    const raw = await this._get<RawMlsRebootstrapReceipt>(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/rebootstrap/operations/${operationId}`,
    );
    return { ...raw, group_id: raw.group_id == null ? null : decodeBytesField(raw.group_id, 'group_id') };
  }

  /**
   * Commit the encryption eviction of a user who already self-left the channel.
   *
   * Called by the designated evictor (owner/moder) after receiving `member.removed`
   * triggered by a `self_remove=true` leave. The target user is already removed from
   * channel DB — this endpoint only processes the encryption commit (no membership check).
   *
   * `POST /v1/e2ee/channels/{type}/{id}/commit_eviction`
   */
  // ---- Batch Topic E2EE Operations ----

  /**
   * Batch add members to N E2EE topics at once.
   * Each topic has its own encryption bundle (commit + welcome + ratchet_tree + group_info + epoch).
   * Independent processing: one topic failure does NOT affect others.
   *
   * `POST /v1/e2ee/channels/{type}/{id}/topics/batch_add_members`
   */
  async batchAddMembersToTopics(
    channelType: string,
    channelId: string,
    data: BatchAddMembersToTopicsRequest,
  ): Promise<BatchTopicResponse> {
    return await this._post(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/topics/batch_add_members`,
      encodeBatchAddMembersToTopicsRequest(data),
    );
  }

  /**
   * Batch external join for N E2EE topics (multi-device).
   * Lightweight: only commit + epoch + optional group_info per topic.
   *
   * `POST /v1/e2ee/channels/{type}/{id}/topics/batch_external_join`
   */
  async batchExternalJoinTopics(
    channelType: string,
    channelId: string,
    data: BatchExternalJoinTopicsRequest,
  ): Promise<BatchTopicResponse> {
    return await this._post(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/topics/batch_external_join`,
      encodeBatchExternalJoinTopicsRequest(data),
    );
  }

  // ---- Eviction ----

  async commitEviction(
    channelType: string,
    channelId: string,
    data: CommitEvictionRequest,
  ): Promise<CommitEvictionResponse> {
    return await this._post(
      this.baseURL + `/v1/e2ee/channels/${channelType}/${channelId}/commit_eviction`,
      encodeCommitEvictionRequest(data),
    );
  }
}
