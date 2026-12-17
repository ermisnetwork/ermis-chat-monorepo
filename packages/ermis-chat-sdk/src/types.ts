import { AxiosRequestConfig, AxiosResponse } from 'axios';
import { StableWSConnection } from './connection';
import { EVENT_MAP } from './events';

export type Role = 'owner' | 'moder' | 'member' | 'pending' | 'skipped' | string;
export type E2eeRecoveryPolicy = 'member_assisted' | 'self_owned_only';

/* Unknown Record */
export type UR = Record<string, unknown>;
export type DefaultGenerics = {
  attachmentType: UR;
  channelType: UR;
  commandType: LiteralStringForUnion;
  eventType: UR;
  messageType: UR;
  pollOptionType: UR;
  pollType: UR;
  reactionType: UR;
  userType: UR;
};

export type ExtendableGenerics = {
  attachmentType: UR;
  channelType: UR;
  commandType: string;
  eventType: UR;
  messageType: UR;
  pollOptionType: UR;
  pollType: UR;
  reactionType: UR;
  userType: UR;
};

/**
 * Response Types
 */

export type APIResponse = {
  duration?: string;
};

export type ChannelResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> =
  ErmisChatGenerics['channelType'] & {
    e2ee?: import('./encryption/channel_recovery').ChannelE2ee | null;
    cid: string;
    id: string;
    type: string;
    created_at?: string;
    created_by?: UserResponse<ErmisChatGenerics> | null;
    deleted_at?: string;
    last_message_at?: string;
    member_count?: number;
    members: ChannelMemberResponse<ErmisChatGenerics>[];
    name?: string;
    own_capabilities?: string[];
    updated_at?: string;
    image?: string;
    description?: string;
    member_message_cooldown?: number;
    member_capabilities?: string[];
    is_pinned?: boolean;
    topics_enabled?: boolean;
    parent_cid?: string;
    is_closed_topic?: boolean;
    gate?: boolean;
    mls_enabled?: boolean;
    mls_enabled_at?: string;
    mls_epoch?: number;
    e2ee_group_id?: string;
    e2ee_recovery_policy?: E2eeRecoveryPolicy;
    latest_event_seq?: number;
    last_msg_seq_before_chat_deleted?: number | null;
    last_msg_seq_before_truncate?: number | null;
    user_clear_seq?: number | null;
  };

export type QueryChannelsAPIResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = APIResponse & {
  /** Explicit server confirmation that this metadata-only query returned its complete matching set. */
  channels: Omit<ChannelAPIResponse<ErmisChatGenerics>, keyof APIResponse>[];
};

export type QueryChannelAPIResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = APIResponse &
  ChannelAPIResponse<ErmisChatGenerics>;

export type ChannelAPIResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = {
  channel: ChannelResponse<ErmisChatGenerics>;
  members: ChannelMemberResponse<ErmisChatGenerics>[];
  messages: MessageResponse<ErmisChatGenerics>[];
  pinned_messages: MessageResponse<ErmisChatGenerics>[];
  membership?: ChannelMembership<ErmisChatGenerics> | null;
  read?: ReadResponse<ErmisChatGenerics>[];
  topics?: QueryChannelAPIResponse<ErmisChatGenerics>[];
  watcher_count?: number;
  watchers?: UserResponse<ErmisChatGenerics>[];
  is_pinned?: boolean;
  last_msg_seq_before_chat_deleted?: number | null;
};

export type ChannelMemberResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = {
  banned?: boolean;
  blocked?: boolean;
  channel_role?: Role;
  created_at?: string;
  updated_at?: string;
  user?: UserResponse<ErmisChatGenerics>;
  user_id?: string;
};

export type ConnectAPIResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> =
  Promise<void | ConnectionOpen<ErmisChatGenerics>>;

export type FormatMessageResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = Omit<
  MessageResponse<{
    attachmentType: ErmisChatGenerics['attachmentType'];
    channelType: ErmisChatGenerics['channelType'];
    commandType: ErmisChatGenerics['commandType'];
    eventType: ErmisChatGenerics['eventType'];
    messageType: {};
    pollOptionType: ErmisChatGenerics['pollOptionType'];
    pollType: ErmisChatGenerics['pollType'];
    reactionType: ErmisChatGenerics['reactionType'];
    userType: ErmisChatGenerics['userType'];
  }>,
  'created_at' | 'pinned_at' | 'updated_at' | 'status'
> &
  ErmisChatGenerics['messageType'] & {
    created_at: Date;
    pinned_at: Date | null;
    status: string;
    updated_at: Date;
  };

export type MessageDisplayType = 'normal' | 'deleted' | 'unavailable';

export type MessageResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> =
  MessageResponseBase<ErmisChatGenerics> & {
    quoted_message?: MessageResponseBase<ErmisChatGenerics>;
  };

export type MessageResponseBase<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> =
  MessageBase<ErmisChatGenerics> & {
    type: MessageLabel;
    display_type?: MessageDisplayType;
    channel?: ChannelResponse<ErmisChatGenerics>;
    cid?: string;
    content_type?: 'standard' | 'mls';
    created_at?: string;
    deleted_at?: string;
    latest_reactions?: ReactionResponse<ErmisChatGenerics>[];
    mentioned_users?: string[];
    device_id?: string;
    mls_ciphertext?: Uint8Array;
    mls_epoch?: number;
    e2ee_group_id?: string;
    e2ee_attachment_ids?: string[];
    forward_parent_cid?: string;
    old_texts?: Array<{ text: string; created_at: string }>;
    e2ee_status?: string;
    own_reactions?: ReactionResponse<ErmisChatGenerics>[] | null;
    pinned_at?: string | null;
    pinned_by?: UserResponse<ErmisChatGenerics> | null;
    reaction_counts?: { [key: string]: number } | null;
    reaction_groups?: { [key: string]: unknown } | null;
    reaction_scores?: { [key: string]: number } | null;
    reply_count?: number;
    status?: string;
    updated_at?: string;
  };

export type ReactionAPIResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = APIResponse & {
  message: MessageResponse<ErmisChatGenerics>;
  reaction: ReactionResponse<ErmisChatGenerics>;
};

export type ReactionResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> =
  Reaction<ErmisChatGenerics> & {
    created_at: string;
    message_id: string;
    updated_at: string;
  };

export type ReadResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = {
  last_read: string;
  user: UserResponse<ErmisChatGenerics>;
  last_read_message_id?: string;
  unread_messages?: number;
  last_send?: string;
};

// Thumb URL(thumb_url) is added considering video attachments as the backend will return the thumbnail in the response.
export type SendFileAPIResponse = APIResponse & { file: string; thumb_url?: string };

export type SendMessageAPIResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = APIResponse & {
  message: MessageResponse<ErmisChatGenerics>;
};

export type UpdateChannelAPIResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = APIResponse & {
  channel: ChannelResponse<ErmisChatGenerics>;
  members: ChannelMemberResponse<ErmisChatGenerics>[];
  message?: MessageResponse<ErmisChatGenerics>;
};

export type UserResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> =
  ErmisChatGenerics['userType'] & {
    id: string;
    name?: string;
    avatar?: string;
    about_me?: string;
    project_id?: string;
    email?: string;
    phone?: string;
    display_name?: string | null;
    avatar_url?: string | null;
    status?: string;
    services?: string[];
  };
export type Contact = {
  project_id: string;
  user_id: string;
  other_id: string;
  relation_status: string;
  created_at: string;
  updated_at: string;
};

export type ContactResponse = APIResponse & {
  project_id_user_ids: {
    [key: string]: Contact[];
  };
};

export type ContactResult<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = APIResponse & {
  contact_users: UserResponse<ErmisChatGenerics>[];
  block_users: UserResponse<ErmisChatGenerics>[];
};

export type ChannelQueryOptions = {
  messages?: {
    limit?: number;
    id_lt?: string;
    id_gt?: string;
    id_around?: string;
  };
  messages_seq?: {
    seq?: number;
    anchor_seq?: number;
    before?: number;
    after?: number;
    limit?: number;
  };
};

export type ChannelStateOptions = {
  offlineMode?: boolean;
  skipInitialization?: string[];
};

export type RefreshTokenProvider = () => string | null | undefined | Promise<string | null | undefined>;
export type RefreshTokenInput = string | null | undefined | RefreshTokenProvider;
export type EndUserApiMode = 'legacy' | 'v1';
export type ConnectUserOptions = {
  externalAuth?: boolean;
  refreshToken?: RefreshTokenInput;
};
export type TokenRefreshResult = APIResponse & {
  token: string;
  access_token?: string;
  refresh_token?: string;
  user_id?: string;
};

export type ErmisChatOptions = AxiosRequestConfig & {
  /** Maximum total user attachments permitted per message (shared by Standard and E2EE; default 50). */
  maxAttachmentsPerMessage?: number;
  /** Maximum text length in Unicode characters permitted per message (default 10000). */
  maxMessageLength?: number;
  /**
   * Maximum number of parallel Web Workers used for offline E2EE MLS batch decryption.
   * Clamped to 1..4. Defaults to `min(4, max(2, cores - 1))`. Set to `1` as an instant kill-switch.
   */
  maxDecryptWorkers?: number;
  /**
   * Used to disable warnings that are triggered by using connectUser or connectAnonymousUser server-side.
   */
  allowServerSideConnect?: boolean;
  axiosRequestConfig?: AxiosRequestConfig;
  /**
   * Base URL for ermis_end_user API. Root host, /v1, and /uss/v1 inputs normalize to /uss/v1.
   */
  userBaseURL?: string;
  /** Opt-in local cache/MLS namespace. Does not change account identity or API credentials. */
  localStorageNamespace?: string;
  browser?: boolean;
  enableInsights?: boolean;
  /**
   * Set to true for single-tenant self-hosted Bellboy deployments. In this mode apiKey and projectId
   * are optional client configuration values and tenant scope is resolved from the user's JWT/license.
   */
  selfHosted?: boolean;
  /** Selects the end-user API contract independently from the deployment mode. */
  endUserApiMode?: EndUserApiMode;
  /**
   * Refresh token, or a function returning the latest refresh token. Used when the access token expires.
   */
  refreshToken?: RefreshTokenInput;
  /**
   * Called after the SDK refreshes an expired access token. Persist the returned tokens here.
   */
  onTokenRefresh?: (tokens: TokenRefreshResult) => void | Promise<void>;
  /** experimental feature, please contact support if you want this feature enabled for you */
  logger?: LoggerOption;
  /**
   * When network is recovered, we re-query the active channels on client. But in single query, you can recover
   * only 30 channels. So its not guaranteed that all the channels in activeChannels object have updated state.
   * Thus in UI sdks, state recovery is managed by components themselves, they don't rely on js client for this.
   *
   * `recoverStateOnReconnect` parameter can be used in such cases, to disable state recovery within js client.
   * When false, user/consumer of this client will need to make sure all the channels present on UI by
   * manually calling queryChannels endpoint.
   */
  recoverStateOnReconnect?: boolean;
  warmUp?: boolean;
  // Set the instance of StableWSConnection on chat client. Its purely for testing purpose and should
  // not be used in production apps.
  wsConnection?: StableWSConnection;
  recoveryConfig?: {
    filter?: ChannelFilters;
    sort?: ChannelSort;
    options?: { message_limit?: number };
  };
};

export type ErmisChatCloudConfig = ErmisChatOptions & {
  apiKey: string;
  projectId: string;
  baseURL: string;
  selfHosted?: false;
};

export type ErmisChatSelfHostedConfig = ErmisChatOptions & {
  baseURL: string;
  selfHosted: true;
  apiKey?: string;
  projectId?: string;
};

export type ErmisChatConfig = ErmisChatCloudConfig | ErmisChatSelfHostedConfig;

export type ErmisAuthProviderCloudConfig = ErmisChatOptions & {
  apiKey: string;
  baseURL: string;
  selfHosted?: false;
};

export type ErmisAuthProviderSelfHostedConfig = ErmisChatOptions & {
  baseURL: string;
  selfHosted: true;
  apiKey?: string;
};

export type ErmisAuthProviderConfig = ErmisAuthProviderCloudConfig | ErmisAuthProviderSelfHostedConfig;

/**
 * Event Types
 */

export type Event<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = ErmisChatGenerics['eventType'] & {
  type: EventTypes;
  channel?: ChannelResponse<ErmisChatGenerics>;
  channel_id?: string;
  channel_type?: string;
  cid?: string;
  created_at?: string;
  hard_delete?: boolean;
  last_read_at?: string;
  last_read_message_id?: string;
  me?: UserResponse<ErmisChatGenerics>;
  member?: ChannelMemberResponse<ErmisChatGenerics>;
  message?: MessageResponse<ErmisChatGenerics>;
  message_id?: string;
  online?: boolean;
  parent_id?: string;
  parent_cid?: string;
  project_id?: string;
  reason?: string;
  idempotency_key?: string;
  device_id?: string;
  usable_count?: number;
  target?: number;
  requested_delta?: number;
  generation?: number;
  version?: number;
  request_id?: string;
  minimum_epoch?: number;
  deadline_at?: string;
  expires_at?: string;
  attempt_count?: number;
  epoch?: number;
  hash?: string;
  retry_after_ms?: number;
  repair_status?: string;
  /** Local durable recovery control; server metadata alone does not establish Ready. */
  recovery_revision?: string | null;
  provider_revision?: string | null;
  state?: 'pending_external_join' | 'repairing' | 'manual_intervention_required' | 'upgrade_required' | 'ready';
  group_generation?: number;
  retryable?: boolean;
  reaction?: ReactionResponse<ErmisChatGenerics>;
  received_at?: string | Date;
  refresh_token?: string;
  status?: number;
  token?: string;
  unread_messages?: number;
  user?: UserResponse<ErmisChatGenerics>;
  user_id?: string;
  watcher_count?: number;
  protocol_data?: {
    type?: 'commit' | 'welcome' | 'external_commit' | 'proposal' | string;
    type_field?: string;
    cid?: string;
    commit?: Uint8Array;
    welcome?: Uint8Array;
    ratchet_tree?: Uint8Array;
    proposal?: Uint8Array;
    epoch?: number;
    target_user_ids?: string[];
    device_id?: string;
    user?: UserResponse<ErmisChatGenerics>;
    [key: string]: unknown;
  };
  topic_cids?: string[];
  mls_enabled?: boolean;
  self_remove?: boolean;
};

export type KeyPackageRefillEventType = 'key_packages.low' | 'key_packages.empty' | 'key_packages.expiring';

export interface KeyPackageRefillEvent {
  type: KeyPackageRefillEventType;
  idempotency_key: string;
  device_id: string;
  usable_count: number;
  target: number;
  requested_delta: number;
  reason: string;
  generation: number;
  version: number;
}

export type EventHandler<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = (
  event: Event<ErmisChatGenerics>,
) => void;

export type EventTypes = 'all' | keyof typeof EVENT_MAP;

/**
 * Filter Types
 */

export type AscDesc = 1 | -1;

export type ChannelFilters = {
  project_id?: string;
  type: ('messaging' | 'team' | 'topic')[];
  limit?: number;
  offset?: number;
  roles?: string[];
  other_roles?: string[];
  banned?: boolean;
  blocked?: boolean;
  include_pinned_messages?: boolean;
  parent_cid?: string;
  parent_id?: string;
  include_parent?: boolean;
  include_quoted_messages?: boolean;
};

export type CreateTopicData = {
  name: string;
  image?: string;
  gate?: boolean;
  mls_enabled?: boolean;
  e2ee_recovery_policy?: E2eeRecoveryPolicy;
  [key: string]: any;
};

export type EditTopicData = {
  name?: string;
  image?: string;
  description?: string;
};

export type ChannelSort = {
  field: string;
  direction: -1 | 1;
}[];

export type Attachment<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> =
  ErmisChatGenerics['attachmentType'] & {
    // main fields for ermis.
    id?: string;
    thumb_url?: string;
    content_disposition?: string;
    content_length?: number;
    content_type?: string;
    updated_at?: string;
    created_at?: string;
    message_id?: string;
    file_name?: string;
    url?: string;
    cid?: string;
    user_id?: string;
    asset_url?: string;
    author_icon?: string;
    author_link?: string;
    author_name?: string;
    color?: string;
    duration?: number;
    fallback?: string;
    file_size?: number | string;
    footer?: string;
    footer_icon?: string;
    image_url?: string;
    mime_type?: string;
    og_scrape_url?: string;
    original_height?: number;
    original_width?: number;
    pretext?: string;
    text?: string;
    title?: string;
    title_link?: string;
    type?: string;
    waveform_data?: Array<number>;
    link_url?: string;
  };

export type ChannelData<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> =
  ErmisChatGenerics['channelType'] & {
    members?: string[];
    name?: string;
    is_pinned?: boolean;
    mls_enabled?: boolean;
    e2ee_recovery_policy?: E2eeRecoveryPolicy;
    e2ee_group_id?: string;
    gate?: boolean;
    /** @deprecated Bootstrap commits are merged locally by the creator and ignored by Bellboy. */
    commit?: Uint8Array;
    welcome?: Uint8Array;
    ratchet_tree?: Uint8Array;
    group_info?: Uint8Array;
    epoch?: number;
  };

/** Encryption protocol fields required for E2EE add_members operations. */
export type E2EEAddMembersOptions = {
  group_generation?: number;
  group_id?: Uint8Array;
  commit: Uint8Array;
  welcome: Uint8Array;
  ratchet_tree: Uint8Array;
  epoch: number;
  group_info: Uint8Array;
};

/** Encryption protocol fields required for E2EE remove_members operations. */
export type E2EERemoveMembersOptions = {
  group_generation?: number;
  group_id?: Uint8Array;
  commit: Uint8Array;
  epoch: number;
  group_info: Uint8Array;
};

export type ChannelMembership<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = {
  banned?: boolean;
  blocked?: boolean;
  channel_role?: Role;
  created_at?: string;
  /** ISO 8601 timestamp indicating when the mute expires, or null if not muted. */
  muted?: string | null;
  updated_at?: string;
  user?: UserResponse<ErmisChatGenerics>;
};

export type ConnectionOpen<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = {
  cid?: string;
  created_at?: string;
  me?: UserResponse<ErmisChatGenerics>;
  type?: string;
};

export type LiteralStringForUnion = string & {};

export type LogLevel = 'info' | 'error' | 'warn';

export type Logger = (logLevel: LogLevel, message: string, extraData?: Record<string, unknown>) => void;

export type LoggerOption = Logger | LogLevel[];

export type Message<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = Partial<
  MessageBase<ErmisChatGenerics>
> & {
  id?: string;
  mentioned_all?: boolean;
  mentioned_users?: string[];
  cid?: string;
  forward_cid?: string;
  forward_message_id?: string;
  forward_parent_cid?: string;
  e2ee_attachment_ids?: string[];
  poll_type?: string; // single | multiple
  poll_choices?: string[];
  sticker_url?: string;
  allow_change_choice?: boolean;
};

export type EditMessage = {
  text: string;
  mentioned_all?: boolean;
  mentioned_users?: string[];
};

export type ForwardMessage<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = {
  cid: string;
  forward_cid: string;
  forward_message_id: string;
  forward_parent_cid?: string;
  e2ee_attachment_ids?: string[];
  id?: string;
  text?: string;
  attachments?: Attachment<ErmisChatGenerics>[];
  sticker_url?: string;
};

export type PollMessage = {
  id?: string;
  text: string;
  poll_type: string; // single | multiple
  poll_choices: string[];
  allow_change_choice?: boolean;
};

export type MessageBase<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> =
  ErmisChatGenerics['messageType'] & {
    id: string;
    attachments?: Attachment[];
    html?: string;
    mml?: string;
    parent_id?: string;
    pinned?: boolean;
    pinned_at?: string | null;
    quoted_message_id?: string;
    text?: string;
    user?: UserResponse | null;
    user_id?: string;
    allow_change_choice?: boolean;
    poll_type?: string;
    poll_choice_counts?: Record<string, number>;
    latest_poll_choices?: unknown[];
    poll_closed?: boolean;
  };

export type MessageLabel = 'regular' | 'system' | 'signal' | 'poll' | 'sticker' | 'error';

export type Reaction<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> =
  ErmisChatGenerics['reactionType'] & {
    type: string;
    message_id?: string;
    score?: number;
    user?: UserResponse | null;
    user_id?: string;
  };

export type MessageSetType = 'latest' | 'current' | 'new';

export type APIErrorResponse = {
  code: number;
  ermis_code?: number;
  duration: string;
  message: string;
  more_info: string;
  StatusCode: number;
};

export class ErrorFromResponse<T> extends Error {
  code?: number;
  response?: AxiosResponse<T>;
  status?: number;
}

export type UsersResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = {
  data: Array<UserResponse<ErmisChatGenerics>>;
  count: number;
  total: number;
  page: number;
  page_count: number;
};

export type AttachmentResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = APIResponse & {
  attachments: Attachment<ErmisChatGenerics>[];
};

export type SignalData = {
  cid?: string;
  is_video?: boolean;
  action?: string;
  signal?: Object;
  metadata?: Object;
};

export enum CallAction {
  CREATE_CALL = 'create-call',
  ACCEPT_CALL = 'accept-call',
  SIGNAL_CALL = 'signal-call',
  CONNECT_CALL = 'connect-call',
  HEALTH_CALL = 'health-call',
  END_CALL = 'end-call',
  REJECT_CALL = 'reject-call',
  MISS_CALL = 'miss-call',
  UPGRADE_CALL = 'upgrade-call',
}

export enum CallStatus {
  PREPARING = 'preparing',
  RINGING = 'ringing',
  ENDED = 'ended',
  CONNECTED = 'connected',
  ERROR = 'error',
}

export type CallEventType = 'incoming' | 'outgoing';

export type CallEventData = {
  type: CallEventType;
  callType: string;
  cid: string;
  callerInfo: UserCallInfo | undefined;
  receiverInfo: UserCallInfo | undefined;
  metadata?: Object;
};

export type UserCallInfo = {
  id: string;
  name?: string;
  avatar?: string;
};

export type Metadata = {
  address?: string;
};

export type INodeCall = {
  connect: (address: string) => Promise<void>;
  acceptConnection: () => Promise<void>;
  sendControlFrame: (packet: Uint8Array) => Promise<void>;
  sendAudioFrame: (packet: Uint8Array) => Promise<void>; // audio
  sendFrame: (packet: Uint8Array) => Promise<void>; // video delta
  beginWithGop: (packet: Uint8Array) => Promise<void>; // video key
  asyncRecv: () => Promise<Uint8Array>;
};

export type VideoConfig = {
  codec: string;
  codedWidth: number;
  codedHeight: number;
  frameRate?: number;
  orientation?: number;
  rotation?: number;
  description?: any;
};

export type AudioConfig = {
  codec: string;
  sampleRate: number;
  numberOfChannels: number;
  description?: string;
};

export type TransceiverState = {
  audio_enable: boolean;
  video_enable: boolean;
};

export interface IMediaReceiverEvents {
  onConnected?: () => void;
  onTransceiverState?: (state: any) => void;
  onRequestConfig?: () => void;
  onRequestKeyFrame?: () => void;
  onEndCall?: () => void;
  onPeerActivity?: () => void;
}

export enum FRAME_TYPE {
  VIDEO_CONFIG = 0,
  AUDIO_CONFIG = 1,
  VIDEO_KEY = 2,
  VIDEO_DELTA = 3,
  AUDIO = 4,
  ORIENTATION = 5,
  CONNECTED = 6,
  TRANSCEIVER_STATE = 7,
  REQUEST_CONFIG = 8,
  REQUEST_KEY_FRAME = 9,
  END_CALL = 10,
  HEALTH_CALL = 11,
}

export type ChannelSyncParams = {
  since_seq?: number;
  since?: string;
  limit?: number;
};

/** Raw event names returned by the message sync APIs before SDK normalization. */
export const SYNC_EVENT_TYPES = {
  MESSAGE_NEW: 'message_new',
  MESSAGE_UPDATED: 'message_updated',
  MESSAGE_DELETED: 'message_deleted',
  REACTION: 'reaction',
  POLL_CHOICES_UPDATED: 'poll_choices_updated',
} as const;

export type SyncEventType = (typeof SYNC_EVENT_TYPES)[keyof typeof SYNC_EVENT_TYPES];

/** Canonical realtime event emitted after a raw sync event is applied. */
export const SYNC_EVENT_TYPE_MAP = {
  [SYNC_EVENT_TYPES.MESSAGE_NEW]: 'message.new',
  [SYNC_EVENT_TYPES.MESSAGE_UPDATED]: 'message.updated',
  [SYNC_EVENT_TYPES.MESSAGE_DELETED]: 'message.deleted',
  [SYNC_EVENT_TYPES.REACTION]: 'reaction.new',
  [SYNC_EVENT_TYPES.POLL_CHOICES_UPDATED]: 'pollchoices.updated',
} as const satisfies Record<SyncEventType, Exclude<EventTypes, 'all'>>;

export type EventSyncEnvelope<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> =
  Omit<Event<ErmisChatGenerics>, 'type'> & {
    type: EventTypes | SyncEventType;
    event_seq?: number;
    message_id?: string;
    sender?: UserResponse<ErmisChatGenerics>;
    action?: 'reaction.new' | 'reaction.updated' | 'reaction.deleted';
    data?: {
      event_seq?: number;
      message_id?: string;
      message?: MessageResponse<ErmisChatGenerics>;
      sender?: UserResponse<ErmisChatGenerics>;
      created_at?: string;
      action?: 'reaction.new' | 'reaction.updated' | 'reaction.deleted';
      latest_reactions?: ReactionResponse<ErmisChatGenerics>[];
      reaction_counts?: Record<string, number>;
      added_poll_choices?: unknown[];
      deleted_poll_choices?: unknown[];
      [key: string]: unknown;
    };
  };

export type EventSyncResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = {
  events: EventSyncEnvelope<ErmisChatGenerics>[];
  has_more: boolean;
  next_cursor?: number | string | { created_at: string; event_id?: string };
  hidden_message_seqs?: number[];
  hidden_event_seqs?: number[];
  last_msg_seq_before_chat_deleted?: number | null;
};

export type GlobalSyncRequest = {
  project_id?: string;
  cursors: Record<string, number>;
  removed_cursor?: {
    removed_at: string;
    event_id: string;
  };
  limit?: number;
};

export type RemovedChannelEvent = {
  event_id: string;
  cid: string;
  channel_id: string;
  channel_type: string;
  parent_cid?: string | null;
  removed_at: string;
  removal_type?: string;
};

export type RemovedChannelsSyncResponse = {
  events: RemovedChannelEvent[];
  has_more?: boolean;
  next_cursor?: { removed_at: string; event_id: string };
};

export type GlobalSyncChannelResults<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> =
  Record<string, EventSyncResponse<ErmisChatGenerics>>;

/** Supports both the guide's flat response and the API's `{ channels: ... }` envelope. */
export type GlobalSyncResponse<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> = {
  channels?: GlobalSyncChannelResults<ErmisChatGenerics>;
  removed_channels?: RemovedChannelsSyncResponse;
  [key: string]:
    | EventSyncResponse<ErmisChatGenerics>
    | GlobalSyncChannelResults<ErmisChatGenerics>
    | RemovedChannelsSyncResponse
    | undefined;
};

export type ChannelQuerySeqOptions = {
  messages_seq?: {
    seq?: number;
    anchor_seq?: number;
    before?: number;
    after?: number;
    limit?: number;
  };
};

export interface SyncStateRecord {
  version?: number;
  cid: string;
  lastSyncedEventSeq: number;
  lastSyncedAt: string | null;
  hiddenEventSeqs: number[];
  hiddenMessageSeqs: number[];
  /** Query-only absences: [msg_seq, observed server latest_event_seq]. The hidden union remains conservative for older readers. */
  queryUnavailableMessageSeqs?: [number, number][];
  lastMsgSeqBeforeChatDeleted: number | null;
  removedSyncCursor?: { removed_at: string; event_id: string };
  updatedAt: string;
}
