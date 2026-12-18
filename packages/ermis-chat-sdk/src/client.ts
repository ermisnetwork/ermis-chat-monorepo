import {SessionReadinessProgress, SessionScopeResult, STANDARD_CHANNEL_SCOPE, sessionChannelIndex, sessionApplicationInventory, standardMessagingReady, inheritTopicMemberCapabilities} from './session_readiness';
import {SessionNetworkBudget} from './network_budget';
/* eslint no-unused-vars: "off" */
/* global process */

import axios, { AxiosError, AxiosInstance, AxiosRequestConfig, AxiosResponse } from 'axios';
import https from 'https';
import { awaitRequestBudget } from './request_budget';
import WebSocket from 'isomorphic-ws';

import { Channel } from './channel';
import { ClientState } from './client_state';
import { StableWSConnection } from './connection';
import { E2EE_BYTES_HEADER, E2EE_BYTES_WIRE_FORMAT, normalizeE2eeEventBytes } from './encryption/encoding';
import { IndexedDBEncryptionStorage } from './encryption/storage';
import { recoveryControlError } from './encryption/recovery_control';
import { IndexedDBUserCache } from './user_cache';
import { apiErrorLogDetails, getLogger, sanitizeUrlForLog, setSdkLogger } from './logger';
import { StandardAttachmentUploadStorage } from './standard_attachment_upload_storage';

import { TokenManager } from './token_manager';

import { isErrorResponse } from './errors';
import { EventSourcePolyfill } from 'event-source-polyfill';
import {
  createEndUserClientApi,
  resolveEndUserApiMode,
  resolveEndUserBaseURL,
  type EndUserClientApi,
  type EndUserRequestMethod,
} from './end_user';
import {
  addFileToFormData,
  axiosParamsSerializer,
  chatCodes,
  enrichWithUserInfo,
  ensureMembersUserInfoLoaded,
  getDirectChannelImage,
  getDirectChannelName,
  getLatestCreatedAt,
  randomId,
} from './utils';

import {
  APIErrorResponse,
  APIResponse,
  ChannelAPIResponse,
  ChannelData,
  ChannelFilters,
  ChannelSort,
  ChannelStateOptions,
  ConnectAPIResponse,
  ConnectUserOptions,
  DefaultGenerics,
  EndUserApiMode,
  ErrorFromResponse,
  Event,
  EventHandler,
  ExtendableGenerics,
  Logger,
  KeyPackageRefillEvent,
  QueryChannelsAPIResponse,
  RefreshTokenInput,
  SendFileAPIResponse,
  TokenRefreshResult,
  ErmisChatOptions,
  UserResponse,
  ContactResponse,
  UsersResponse,
  ContactResult,
  Contact,
  ErmisChatConfig,
  GlobalSyncRequest,
  GlobalSyncResponse,
  EventSyncResponse,
  type SyncStateRecord,
} from './types';

function isString(x: unknown): x is string {
  return typeof x === 'string' || x instanceof String;
}

const SYNC_STATE_VERSION = 2;

type ResolvedErmisChatConfig = {
  apiKey: string;
  projectId: string;
  baseURL: string;
  options: ErmisChatOptions;
  selfHosted: boolean;
};

function resolveErmisChatConfig(
  apiKeyOrConfig: string | ErmisChatConfig,
  projectId?: string,
  baseURL?: string,
  options?: ErmisChatOptions,
): ResolvedErmisChatConfig {
  if (typeof apiKeyOrConfig === 'object' && apiKeyOrConfig !== null) {
    const { apiKey = '', projectId: configProjectId = '', baseURL: configBaseURL, ...inputOptions } = apiKeyOrConfig;
    const selfHosted = inputOptions.selfHosted === true;

    if (!configBaseURL) {
      throw new Error('ErmisChat config requires baseURL');
    }
    if (!selfHosted && (!apiKey || !configProjectId)) {
      throw new Error('ErmisChat cloud mode requires apiKey and projectId');
    }

    return {
      apiKey,
      projectId: configProjectId,
      baseURL: configBaseURL,
      options: inputOptions,
      selfHosted,
    };
  }

  const inputOptions = options || {};
  const selfHosted = inputOptions.selfHosted === true;

  if (!baseURL) {
    throw new Error('ErmisChat constructor requires baseURL');
  }
  if (!selfHosted && (!apiKeyOrConfig || !projectId)) {
    throw new Error('ErmisChat cloud mode requires apiKey and projectId');
  }

  return {
    apiKey: apiKeyOrConfig || '',
    projectId: projectId || '',
    baseURL,
    options: inputOptions,
    selfHosted,
  };
}

/**
 * The ErmisChat Client represents the connection securely established between your application
 * and the Ermis core servers. It acts as the primary access point for real-time messaging,
 * presence updates, call management, and channel querying.
 *
 * It is highly recommended to instantiate this class as a Singleton via `ErmisChat.getInstance()`.
 */
export class ErmisChat<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics> {
  private static _instance?: unknown | ErmisChat; // type is undefined|ErmisChat, unknown is due to TS limitations with statics

  /** A map of active channels currently tracked by the client, keyed by Channel ID. */
  activeChannels: {
    [key: string]: Channel<ErmisChatGenerics>;
  };
  /** The internal configured Axios instance used for REST API requests. */
  axiosInstance: AxiosInstance;
  /** The primary base URL for REST API communication. */
  baseURL?: string;
  /** The specific base URL for standard user-focused REST calls. */
  userBaseURL?: string;
  /** True when the SDK is executed inside a browser environment. */
  browser: boolean;
  cleaningIntervalRef?: NodeJS.Timeout;
  clientID?: string;
  apiKey: string;
  projectId: string;
  selfHosted: boolean;
  endUserApiMode: EndUserApiMode;
  /** Internal mapped registry of event listeners. */
  listeners: Record<string, Array<(event: Event<ErmisChatGenerics>) => void>>;
  logger: Logger;
  /** Whether the client should automatically fetch missing messages upon unexpected disconnects. */
  recoverStateOnReconnect?: boolean;
  /** True when the SDK is executed in a NodeJS environment constraint. */
  node: boolean;
  /** Custom options passed during client initialization. */
  options: ErmisChatOptions;
  setUserPromise: ConnectAPIResponse<ErmisChatGenerics> | null;
  /** Centralized global state orchestrating user and client metadata. */
  state: ClientState<ErmisChatGenerics>;
  tokenManager: TokenManager<ErmisChatGenerics>;
  /** The globally authenticated current user object. */
  user?: UserResponse<ErmisChatGenerics>;
  userAgent?: string;
  /** The unique ID of the current authenticated user. */
  userID?: string;
  /** The configured WebSocket endpoint base URL for realtime subscriptions. */
  wsBaseURL?: string;
  /** The active WebSocket connection controller. */
  wsConnection: StableWSConnection<ErmisChatGenerics> | null;
  wsPromise: ConnectAPIResponse<ErmisChatGenerics> | null;
  /** Tracks consecutive REST API failures for exponential backoff purposes. */
  consecutiveFailures: number;
  defaultWSTimeout: number;
  /** Device ID used by encryption/E2EE sessions and sent to Bellboy over WS/HTTP. */
  deviceId?: string;
  /** Latest current-device KeyPackage count reported by health.check. */
  latestKeyPackagesRemaining?: number;
  /** Latest durable current-device refill demand, cached until encryption initializes. */
  latestKeyPackageRefill?: KeyPackageRefillEvent;
  /** GroupInfo refresh hints received before the encryption manager is ready. */
  pendingGroupInfoRefreshEvents: Array<Record<string, unknown>> = [];
  /** Encryption Manager instance set by EncryptionManager.initialize() for E2EE event handling. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  encryptionManager?: any;
  /** Message storage for offline persistence. Initialized on connectUser() for ALL channels. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  messageStorage?: any;
  /** Browser persistence for resumable non-E2EE attachment uploads. */
  standardAttachmentUploadStorage?: StandardAttachmentUploadStorage;
  private userCache?: IndexedDBUserCache<ErmisChatGenerics>;
  private userCacheKey?: string;
  private refreshTokenPromise: Promise<TokenRefreshResult> | null = null;
  private _refreshScopeIsCurrent: (() => boolean) | null = null;
  private _connectAttempt: { userId: string; promise: ConnectAPIResponse<ErmisChatGenerics>; isCurrent: () => boolean } | null = null;
  private endUserApi!: EndUserClientApi<ErmisChatGenerics>;
  private _blockedUserIds = new Set<string>();

  private eventSource: EventSourcePolyfill | null = null;

  // ─── Event Sourcing Sync State ──────────────────────────────────────────────
  /** Cursor for incremental removed-channels sync across performSync() calls. */
  private _removedSyncCursor?: { removed_at: string; event_id: string };
  /** Guard to prevent concurrent performSync() calls (debounce). */
  private _syncInProgress = false;
  private _hostSyncScopeEpoch = 0;
  /** One teardown owner; new login admission waits for captured resources to finish. */
  private _disconnectPromise: Promise<void> | null = null;
  private _syncScopeIsCurrent: (() => boolean) | null = null;
  private _lastSyncScopeIsCurrent: (() => boolean) | null = null;
  private _coldStartScopeIsCurrent: (() => boolean) | null = null;
  /** Promise for the currently running sync, so callers can await the same run. */
  private _syncPromise: Promise<void> | null = null;
  /** Timestamp of the last successful performSync to throttle redundant bursts. */
  private _lastSyncCompletedAt = 0;
  /** Client-owned cold-start state; UI and EncryptionManager never subscribe to channel hydration to start sync. */
  private _coldStartSyncState: 'waiting_for_channels' | 'running' | 'ready' | 'retryable' =
    'waiting_for_channels';
  /** The Client-owned cold-start run. Channel-open readiness may await it, but never starts it. */
  private _coldStartSyncPromise: Promise<void> | null = null;

  /**
   * Initializes a new Ermis Chat Client instance.
   *
   * @param apiKey    - Your public Sub2s API Key.
   * @param projectId - Your specific Project UUID pointing to the app config.
   * @param baseURL   - The API base endpoint assigned to your project.
   * @param options   - Additional connection rules and configuration options.
   */
  constructor(config: ErmisChatConfig);
  constructor(apiKey: string, projectId: string, baseURL: string, options?: ErmisChatOptions);
  constructor(
    apiKeyOrConfig: string | ErmisChatConfig,
    projectId?: string,
    baseURL?: string,
    options?: ErmisChatOptions,
  ) {
    const resolvedConfig = resolveErmisChatConfig(apiKeyOrConfig, projectId, baseURL, options);

    this.apiKey = resolvedConfig.apiKey;
    this.projectId = resolvedConfig.projectId;
    this.selfHosted = resolvedConfig.selfHosted;
    this.listeners = {};
    this.state = new ClientState<ErmisChatGenerics>();

    const inputOptions = resolvedConfig.options;
    this.endUserApiMode = resolveEndUserApiMode(inputOptions.endUserApiMode, this.selfHosted);

    this.browser = typeof inputOptions.browser !== 'undefined' ? inputOptions.browser : typeof window !== 'undefined';
    this.node = !this.browser;

    this.options = {
      withCredentials: false,
      warmUp: false,
      recoverStateOnReconnect: true,
      ...inputOptions,
    };

    if (this.node && !this.options.httpsAgent) {
      this.options.httpsAgent = new https.Agent({
        keepAlive: true,
        keepAliveMsecs: 3000,
      });
    }

    this.axiosInstance = axios.create(this.options);

    this.setBaseURL(resolvedConfig.baseURL);

    // WS connection is initialized when setUser is called
    this.wsConnection = null;
    this.wsPromise = null;
    this.setUserPromise = null;
    // keeps a reference to all the channels that are in use
    this.activeChannels = {};

    this.tokenManager = new TokenManager();
    this.tokenManager.setRefreshTokenOrProvider(this.options.refreshToken);
    this.consecutiveFailures = 0;
    this.defaultWSTimeout = 15000;

    this.axiosInstance.defaults.paramsSerializer = axiosParamsSerializer;

    this.logger = getLogger(inputOptions.logger);
    setSdkLogger(inputOptions.logger);
    this.logger('info', 'client:constructor - end-user API selected', { endUserApiMode: this.endUserApiMode });
    this.recoverStateOnReconnect = this.options.recoverStateOnReconnect;
  }

  /**
   * Retrieves the globally registered Singleton instance of the ErmisChat client.
   * If the instance lacks existence, it initializes a new one.
   *
   * @param key       - Your public Sub2s API Key.
   * @param projectId - Your specific Project UUID.
   * @param baseURL   - The API base endpoint.
   * @param options   - Connection options.
   * @returns           The shared ErmisChat client instance.
   */
  public static getInstance<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics>(
    config: ErmisChatConfig,
  ): ErmisChat<ErmisChatGenerics>;
  public static getInstance<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics>(
    key: string,
    projectId: string,
    baseURL: string,
    options?: ErmisChatOptions,
  ): ErmisChat<ErmisChatGenerics>;
  public static getInstance<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics>(
    keyOrConfig: string | ErmisChatConfig,
    projectId?: string,
    baseURL?: string,
    options?: ErmisChatOptions,
  ): ErmisChat<ErmisChatGenerics> {
    if (!ErmisChat._instance) {
      ErmisChat._instance =
        typeof keyOrConfig === 'object'
          ? new ErmisChat<ErmisChatGenerics>(keyOrConfig)
          : new ErmisChat<ErmisChatGenerics>(keyOrConfig, projectId as string, baseURL as string, options);
    }

    return ErmisChat._instance as ErmisChat<ErmisChatGenerics>;
  }

  async refreshNewToken(refreshToken: string): Promise<TokenRefreshResult> {
    return this.endUserApi.refreshToken(refreshToken);
  }

  setRefreshToken(refreshTokenOrProvider?: RefreshTokenInput) {
    this.tokenManager.setRefreshTokenOrProvider(refreshTokenOrProvider);
  }

  private _dispatchRefreshFailed(error: unknown, reason = 'refresh_failed') {
    const status = (error as any)?.response?.status || (error as any)?.status;
    // This classification is scoped to the generated refresh operation, never
    // a business endpoint's 400 or an ambiguous websocket close.
    const body = (error as any)?.response?.data;
    const code = body?.code || body?.error?.code || body?.error;
    if ([401, 403].includes(status) || status === 400 &&
        ['REFRESH_TOKEN_INVALID', 'REFRESH_TOKEN_EXPIRED', 'invalid_grant'].includes(code)) reason = 'refresh_rejected';
    this.dispatchEvent({ type: 'auth.refresh_failed', reason, status } as Event<ErmisChatGenerics>);
  }

  /** Host session/routing identity; authentication does not infer MLS Ready. */
  private _captureAuthScope() {
    const epoch = this._hostSyncScopeEpoch, tokens = this.tokenManager, api = this.endUserApi;
    const values = [this.userID, this.deviceId, this.projectId, this.baseURL, this.userBaseURL, this.state, this.activeChannels, tokens.user];
    const isCurrent = () => !this._disconnectPromise && epoch === this._hostSyncScopeEpoch && tokens === this.tokenManager && api === this.endUserApi &&
      values.every((value, index) => value === [this.userID, this.deviceId, this.projectId, this.baseURL, this.userBaseURL, this.state, this.activeChannels, tokens.user][index]);
    const assertCurrent = () => { if (!isCurrent()) throw recoveryControlError('recovery_scope_changed'); };
    return {tokens, api, isCurrent, assertCurrent};
  }

  /** @internal Captured account/backend owner for delayed metadata-profile batches. */
  _captureUserMetadataScope(): () => void { return this._captureAuthScope().assertCurrent; }

  async refreshAccessToken(): Promise<TokenRefreshResult> {
    if (this.refreshTokenPromise && this._refreshScopeIsCurrent?.()) return this.refreshTokenPromise;
    const scope = this._captureAuthScope(), tokens = scope.tokens;
    let credentials = [tokens.token, tokens.refreshToken, tokens.refreshTokenProvider, tokens.user];
    const isCurrent = () => scope.isCurrent() && credentials.every((value, index) => value ===
      [tokens.token, tokens.refreshToken, tokens.refreshTokenProvider, tokens.user][index]);
    const assertCurrent = () => { if (!isCurrent()) throw recoveryControlError('recovery_scope_changed'); };
    assertCurrent();
    const deadline = Date.now() + 5000;
    const assertLive = () => {
      assertCurrent();
      if (Date.now() >= deadline) throw Object.assign(new Error('auth_refresh_timeout'), {code: 'auth_refresh_timeout'});
    };
    const refreshPromise = awaitRequestBudget(async () => {
      assertLive();
      const refreshToken = await tokens.getRefreshToken(); assertLive();
      if (!refreshToken) throw new Error('No refresh token available');
      const refreshed = await this.refreshNewToken(refreshToken); assertLive();
      tokens.setToken(refreshed.token);
      if (refreshed.refresh_token) tokens.setRefreshTokenOrProvider(refreshed.refresh_token);
      credentials = [tokens.token, tokens.refreshToken, tokens.refreshTokenProvider, tokens.user];
      assertLive();
      if (this.options.onTokenRefresh) {
        try { await this.options.onTokenRefresh(refreshed); assertLive(); }
        catch (callbackError) {
          assertLive();
          this.logger('warn', 'client:refreshAccessToken() - onTokenRefresh callback failed', {
            tags: ['api', 'auth', 'client'], error: callbackError,
          });
          assertLive();
        }
      }
      this.logger('info', 'client:refreshAccessToken() - refreshed access token', { tags: ['api', 'auth', 'client'] });
      assertLive();
      this.dispatchEvent({type: 'auth.token_refreshed', token: refreshed.token,
        refresh_token: refreshed.refresh_token, user_id: refreshed.user_id} as unknown as Event<ErmisChatGenerics>);
      assertLive();
      return refreshed;
    }, deadline, undefined, 'auth_refresh_timeout').catch((error) => {
      assertCurrent();
      this._dispatchRefreshFailed(error, (error as Error).message === 'No refresh token available' ? 'missing_refresh_token' : 'refresh_failed');
      assertCurrent(); throw error;
    });
    this.refreshTokenPromise = refreshPromise;
    this._refreshScopeIsCurrent = isCurrent;
    try { return await refreshPromise; }
    finally {
      if (this.refreshTokenPromise === refreshPromise) { this.refreshTokenPromise = null; this._refreshScopeIsCurrent = null; }
    }
  }

  getAuthType() {
    return 'jwt';
  }

  setBaseURL(baseURL: string) {
    this.baseURL = baseURL;
    this.userBaseURL = resolveEndUserBaseURL(this.options.userBaseURL || baseURL, this.endUserApiMode);

    this.endUserApi = createEndUserClientApi<ErmisChatGenerics>({
      mode: this.endUserApiMode,
      baseURL: this.userBaseURL,
      apiKey: this.apiKey,
      getProjectId: () => this._projectIdForInternalUse(),
      transport: {
        request: <T>(method: EndUserRequestMethod, url: string, data?: unknown, requestOptions = {}) =>
          this.doAxiosRequest<T>(method, url, data, requestOptions),
        publicRequest: <T>(method: EndUserRequestMethod, url: string, data?: unknown, requestOptions = {}) =>
          this._doPublicEndUserRequest<T>(method, url, data, requestOptions),
      },
    });

    this.wsBaseURL = this.baseURL.replace('http', 'ws').replace(':3030', ':8800');
  }

  _projectIdForInternalUse() {
    return this.projectId || undefined;
  }

  _requireProjectId(context: string) {
    if (this.projectId) return this.projectId;

    throw new Error(
      `${context} requires projectId. In self-hosted mode, call connectUser first so Bellboy returns project_id via health.check, or pass projectId in the ErmisChat config.`,
    );
  }

  _withProjectId<T extends Record<string, unknown>>(payload: T): T & { project_id?: string } {
    if (this.selfHosted) return payload;

    return {
      ...payload,
      project_id: this.projectId,
    };
  }

  async getExternalAuthToken(user: UserResponse<ErmisChatGenerics>, token: string | null) {
    return this.endUserApi.externalAuth(user, token);
  }

  /**
   * Connects a user to the Sub2s and establishes the WebSocket connection.
   * This is the primary method to authenticate your client application.
   *
   * @param user                - The User object containing `id`, `name`, and optional `avatar`.
   * @param userTokenOrProvider - The JWT token or an async token provider function.
   * @param options             - External auth and refresh token options.
   * @returns                     A promise resolving to the API connection response once authenticated.
   */
  connectUser = async (
    user: UserResponse<ErmisChatGenerics>, userTokenOrProvider: string | null, options: ConnectUserOptions = {},
  ) => {
    while (this._disconnectPromise) await this._disconnectPromise;
    const existing = this._connectAttempt;
    if (existing?.isCurrent()) {
      if (existing.userId === user.id) return existing.promise;
      throw new Error('Use client.disconnect() before connecting a different user');
    }
    const epoch = this._hostSyncScopeEpoch, tokens = this.tokenManager, api = this.endUserApi;
    const baseURL = this.baseURL, userBaseURL = this.userBaseURL, state = this.state, channels = this.activeChannels;
    const expected = {userID: this.userID, deviceId: this.deviceId, messageStorage: this.messageStorage,
      projectId: this.projectId, connection: this.wsConnection};
    let attempt: NonNullable<typeof this._connectAttempt>;
    const isCurrent = (allowFirstHealthProject = false) => !this._disconnectPromise && this._connectAttempt === attempt && epoch === this._hostSyncScopeEpoch &&
      tokens === this.tokenManager && api === this.endUserApi && baseURL === this.baseURL && userBaseURL === this.userBaseURL &&
      state === this.state && channels === this.activeChannels && expected.userID === this.userID && expected.deviceId === this.deviceId &&
      expected.messageStorage === this.messageStorage && (expected.projectId === this.projectId || (allowFirstHealthProject && this.selfHosted && !expected.projectId)) && expected.connection === this.wsConnection;
    const assertCurrent = (allowFirstHealthProject = false) => { if (!isCurrent(allowFirstHealthProject)) throw recoveryControlError('recovery_scope_changed'); };
    const promise = Promise.resolve().then(async () => {
      assertCurrent();
      this.logger('info', 'client:connectUser() - started', {
        tags: ['connection', 'client'],
      });
      assertCurrent();
      if (!user.id) {
        throw new Error('The "id" field on the user is missing');
      }

      let connectionUser = user;
      let connectionToken = userTokenOrProvider;
      let connectionRefreshToken = options.refreshToken;

      if (options.externalAuth) {
        const externalUser = await this.getExternalAuthToken(user, userTokenOrProvider).catch((error) => { assertCurrent(); throw error; }); assertCurrent();
        connectionUser = { ...user, ...(externalUser.user || {}), id: externalUser.user_id || user.id };
        connectionToken = externalUser.token || externalUser.access_token || userTokenOrProvider;
        if (typeof externalUser.refresh_token === 'string') connectionRefreshToken = externalUser.refresh_token;
      }

      /**
       * Calling connectUser multiple times is potentially the result of a  bad integration, however,
       * If the user id remains the same we don't throw error
       */
      if (this.userID === connectionUser.id && this.setUserPromise) {
        this.logger(
          'warn',
          'Consecutive calls to connectUser is detected, ideally you should only call this function once in your app.',
          { tags: ['connection', 'client'] },
        );
        return this.setUserPromise;
      }

      if (this.userID) {
        throw new Error(
          'Use client.disconnect() before trying to connect as a different user. connectUser was called twice.',
        );
      }

      if (this.node && !this.options.allowServerSideConnect) {
        this.logger(
          'warn',
          'Please do not use connectUser server side. connectUser impacts MAU and concurrent connection usage and thus your bill. If you have a valid use-case, add "allowServerSideConnect: true" to the client options to disable this warning.',
          { tags: ['connection', 'client'] },
        );
      }

      if (this.browser && !this.deviceId) {
        // The account checkpoint owns the logical ID. A global preference can
        // belong to another account or survive restoration of a different DB.
        const encryptionStorage = new IndexedDBEncryptionStorage(connectionUser.id, this.logger, this.options.localStorageNamespace);
        try {
          const deviceId = await encryptionStorage.getDeviceId(); assertCurrent();
          this.deviceId = deviceId; expected.deviceId = deviceId;
          this.logger('info', `client:connectUser() - deviceId initialized: ${this.deviceId}`, {
            tags: ['connection', 'client', 'e2ee'],
          });
        } catch (err) {
          assertCurrent();
          if ((err as {code?: string})?.code === 'provider_checkpoint_invalid') throw err;
          this.logger('warn', 'client:connectUser() - Failed to initialize deviceId from storage', {
            tags: ['connection', 'client', 'e2ee'],
            err,
          });
        } finally {
          await encryptionStorage.close();
        }
      }

      // we generate the client id client side
      assertCurrent();
      this.userID = connectionUser.id; expected.userID = connectionUser.id;

      // Initialize message storage for offline persistence (works for ALL channels, not just E2EE).
      // Uses the same IndexedDB database as encryptionManager (ermis_data_{userId})
      // so E2EE and standard messages share the same `messages` table.
      if (this.browser && !this.messageStorage) {
        try {
          const { IndexedDBEncryptionStorage } = await import('./encryption/storage'); assertCurrent();
          this.messageStorage = new IndexedDBEncryptionStorage(connectionUser.id, this.logger, this.options.localStorageNamespace); expected.messageStorage = this.messageStorage;
        } catch (err) {
          assertCurrent();
          this.logger('warn', 'client:connectUser() - Failed to initialize messageStorage', {
            err,
            tags: ['storage'],
          });
        }
      }

      if (this.browser && !this.standardAttachmentUploadStorage && this.messageStorage) {
        try {
          // Reuse the shared ermis_data_{userId} DB — no separate DB created
          const messageStorage = this.messageStorage;
          const dbProvider = () => messageStorage.getDB();
          this.standardAttachmentUploadStorage = new StandardAttachmentUploadStorage(dbProvider, this.logger);
        } catch (err) {
          assertCurrent();
          this.logger('warn', 'client:connectUser() - Failed to initialize standard attachment upload storage', {
            err,
            tags: ['storage', 'attachment'],
          });
        }
      }

      assertCurrent();
      await this._hydrateUserCacheFromStorage(); assertCurrent();

      const setTokenPromise = this._setToken(connectionUser, connectionToken, connectionRefreshToken);
      this._setUser(connectionUser);
      this._upsertUser(
        {
          id: connectionUser.id,
          name: connectionUser?.name || connectionUser.id,
          avatar: connectionUser?.avatar || '',
        } as UserResponse<ErmisChatGenerics>,
        { updateReferences: false },
      );

      assertCurrent();
      const wsPromise = this.openConnection();
      expected.connection = this.wsConnection; assertCurrent(this.selfHosted && !expected.projectId);

      const ownedConnection = Promise.all([setTokenPromise, wsPromise]).then(
        (result) => result[1], // We only return connection promise;
      );

      this.setUserPromise = ownedConnection;
      try {
        const result = await ownedConnection;
        // Self-hosted first health.check learns project identity from this owned connection.
        if (this.selfHosted && !expected.projectId && (result as {project_id?: string} | undefined)?.project_id === this.projectId) expected.projectId = this.projectId;
        assertCurrent();
        const profileScope = this._captureAuthScope();
        // Automatically fetch full profile asynchronously and dispatch event
        this.queryUser(connectionUser.id)
          .then((fullProfile) => {
            profileScope.assertCurrent();
            const mergedUser = { ...(this.user || connectionUser), ...fullProfile } as UserResponse<ErmisChatGenerics>;
            this.user = mergedUser;
            this._upsertUser(mergedUser, { updateReferences: true });
            profileScope.assertCurrent();
            this.dispatchEvent({
              type: 'user.updated',
              me: this.user,
            } as unknown as Event<ErmisChatGenerics>);
          })
          .catch((err) => {
            if (profileScope.isCurrent()) this.logger('error', 'client:connectUser() - failed to fetch full user profile', { err });
          });

        // Refresh blocked-user list in the background so group/topic filtering has
        // current state even before the user opens the Contacts panel.
        this.refreshBlockedUsers().catch((err) => {
          if (profileScope.isCurrent()) {
            this.logger('warn', 'client:connectUser() - failed to refresh blocked users', { err });
          }
        });

        await this._restorePendingStandardAttachmentUploads(); assertCurrent();
        return result;
      } catch (err) {
        if (!isCurrent()) throw recoveryControlError('recovery_scope_changed');
        // Only this connection owner may tear down a failed current login.
        try { await this.disconnectUser(); } catch { /* Original connection failure remains the caller's result. */ }
        throw err;
      }
    }).finally(() => { if (this._connectAttempt === attempt) this._connectAttempt = null; });
    attempt = {userId: user.id, promise, isCurrent}; this._connectAttempt = attempt;
    return promise;
  };

  setUser = this.connectUser;

  _setToken = (
    user: UserResponse<ErmisChatGenerics>,
    userTokenOrProvider: string | null,
    refreshTokenOrProvider: RefreshTokenInput = this.options.refreshToken,
  ) => this.tokenManager.setTokenOrProvider(userTokenOrProvider, user, refreshTokenOrProvider);

  _setUser(user: UserResponse<ErmisChatGenerics>) {
    if (this.userID !== user.id) {
      this._presentedHistoryCids.clear();
      this._blockedUserIds.clear();
      if (this._historyProgress) {
        this._historyProgress = null;
        this._sessionProgressSnapshot = null;
      }
    }
    this.user = { ...user };
    this.userID = user.id;
  }

  private _getUserCache(): IndexedDBUserCache<ErmisChatGenerics> | null {
    if (!this.browser || !this.userID) return null;
    const namespace = `${this.projectId || this.userBaseURL || this.baseURL || 'default'}:${this.endUserApiMode}`;
    const key = `${namespace}:${this.userID}`;
    if (!this.userCache || this.userCacheKey !== key) {
      this.userCache = new IndexedDBUserCache<ErmisChatGenerics>(namespace, this.userID);
      this.userCacheKey = key;
    }
    return this.userCache;
  }

  private _persistUsersToCache(users: Array<UserResponse<ErmisChatGenerics>>): void {
    const cache = this._getUserCache();
    const validUsers = users.filter((user) => user?.id);
    if (!cache || validUsers.length === 0) return;

    cache.saveUsers(validUsers).catch((err) => {
      this.logger('warn', 'client:userCache - failed to persist users', { err });
    });
  }

  private _shouldRefreshUserReferences(
    existing: UserResponse<ErmisChatGenerics> | undefined,
    incoming: UserResponse<ErmisChatGenerics>,
  ): boolean {
    if (!existing) return true;
    return (
      existing.name !== incoming.name ||
      existing.avatar !== incoming.avatar ||
      existing.about_me !== incoming.about_me ||
      existing.email !== incoming.email ||
      existing.phone !== incoming.phone
    );
  }

  private _upsertUsers(
    users: Array<UserResponse<ErmisChatGenerics>>,
    options: { persist?: boolean; updateReferences?: boolean } = {},
  ): void {
    const scope = this._captureAuthScope(); scope.assertCurrent();
    const { persist = true, updateReferences = true } = options;
    const validUsers = users.filter((user) => user?.id);
    if (validUsers.length === 0) return;
    const usersNeedingReferenceUpdate = updateReferences
      ? validUsers.filter((user) => this._shouldRefreshUserReferences(this.state.users[user.id], user))
      : [];

    this.state.updateUsers(validUsers); scope.assertCurrent();
    if (persist) {
      this._persistUsersToCache(validUsers);
    }

    for (const user of validUsers) {
      scope.assertCurrent();
      if (this.user?.id === user.id) {
        this.user = { ...this.user, ...user };
      }
    }

    for (const user of usersNeedingReferenceUpdate) {
      scope.assertCurrent();
      const updatedUser = this.state.users[user.id] || user;
      this._updateMemberWatcherReferences(updatedUser); scope.assertCurrent();
      this._updateUserMessageReferences(updatedUser); scope.assertCurrent();
    }

    scope.assertCurrent();
    if (usersNeedingReferenceUpdate.length > 0) {
      this.dispatchEvent({
        type: 'users.updated' as any,
        users: usersNeedingReferenceUpdate,
      } as any);
    }
  }

  private _upsertUser(
    user: UserResponse<ErmisChatGenerics>,
    options: { persist?: boolean; updateReferences?: boolean } = {},
  ): void {
    this._upsertUsers([user], options);
  }

  private async _hydrateUserCacheFromStorage(): Promise<void> {
    const scope = this._captureAuthScope(), cache = this._getUserCache();
    if (!cache) return;

    try {
      const cachedUsers = await cache.loadUsers(); scope.assertCurrent();
      if (this.userCache !== cache) throw recoveryControlError('recovery_scope_changed');
      this._upsertUsers(cachedUsers, { persist: false, updateReferences: false });
    } catch (err) {
      scope.assertCurrent();
      this.logger('warn', 'client:userCache - failed to hydrate users from IndexedDB', { err });
    }
  }

  closeConnection = async (timeout?: number) => {
    if (this.cleaningIntervalRef != null) {
      clearInterval(this.cleaningIntervalRef);
      this.cleaningIntervalRef = undefined;
    }

    await this.wsConnection?.disconnect(timeout);
    return Promise.resolve();
  };

  openConnection = async () => {
    if (!this.userID) {
      throw Error('User is not set on client, use client.connectUser instead');
    }

    if (this.wsConnection?.isConnecting && this.wsPromise) {
      this.logger('info', 'client:openConnection() - connection already in progress', {
        tags: ['connection', 'client'],
      });
      return this.wsPromise;
    }

    if (this.wsConnection?.isHealthy) {
      this.logger('info', 'client:openConnection() - openConnection called twice, healthy connection already exists', {
        tags: ['connection', 'client'],
      });

      return Promise.resolve();
    }

    this.clientID = `${this.userID}--${randomId()}`;
    this.wsPromise = this.connect();
    this._startCleaning();
    return this.wsPromise;
  };

  _setupConnection = this.openConnection;

  /**
   * Gracefully disconnects the current user, terminates the WebSocket connection,
   * cleans up listeners, and resets the client's internal references.
   *
   * @param timeout - Optional timeout in milliseconds before forcing the disconnect.
   */
  disconnectUser = (timeout?: number): Promise<void> => {
    if (this._disconnectPromise) return this._disconnectPromise;
    const manager = this.encryptionManager, storage = this.messageStorage, cache = this.userCache;
    const channels = this.activeChannels, connection = this.wsConnection, tokens = this.tokenManager;
    const channelHandles = Object.entries(channels);
    const userId = this.userID, deviceId = this.deviceId, uploads = this.standardAttachmentUploadStorage;
    const interval = this.cleaningIntervalRef;
    const epoch = ++this._hostSyncScopeEpoch;
    if (this._prioritizeChannelReadinessRetryTimer) {
      clearTimeout(this._prioritizeChannelReadinessRetryTimer);
      this._prioritizeChannelReadinessRetryTimer = undefined;
    }
    this._sessionReadiness = undefined; this._dismissedSessionProgress = undefined; this._sessionEncryptionInitialization = undefined; this._sessionProgressSnapshot = null; this._progressJobs.clear(); this._progressCycle = null; this._historyProgress = null; this._presentedHistoryCids.clear(); this._blockedUserIds.clear(); this._mlsRemovalQueues.clear(); this._startupMetadata.clear(); this._metadataQueries.clear(); this.pendingGroupInfoRefreshEvents = []; this.latestKeyPackagesRemaining = undefined; this.latestKeyPackageRefill = undefined;
    const ownsHost = () => epoch === this._hostSyncScopeEpoch && this.userID === userId && this.deviceId === deviceId &&
      this.encryptionManager === manager && this.messageStorage === storage && this.userCache === cache &&
      this.activeChannels === channels && this.wsConnection === connection && this.tokenManager === tokens &&
      this.standardAttachmentUploadStorage === uploads && Object.keys(channels).length === channelHandles.length &&
      channelHandles.every(([cid, channel]) => channels[cid] === channel);
    this._syncInProgress = false;
    this._syncPromise = null;
    this._syncScopeIsCurrent = null;
    this._lastSyncScopeIsCurrent = null;
    this._coldStartScopeIsCurrent = null;
    this._coldStartSyncState = 'waiting_for_channels';
    this._coldStartSyncPromise = null;

    // Install the owner before any user adapter/logger can reenter logout/login.
    let teardown: Promise<void>;
    teardown = Promise.resolve().then(async () => {
      const failures: unknown[] = [];
      const attempt = async (cleanup: () => unknown) => {
        try { await cleanup(); } catch (error) { failures.push(error); }
      };
      await attempt(() => this.logger('info', 'client:disconnect() - Disconnecting the client', {
        tags: ['connection', 'client'],
      }));
      if (ownsHost()) await attempt(() => this._pausePendingStandardAttachmentUploads());
      if (interval != null) clearInterval(interval);
      if (this.cleaningIntervalRef === interval) this.cleaningIntervalRef = undefined;
      for (const [, channel] of channelHandles) await attempt(() => channel._disconnect());
      // Close the captured WS, never a connection installed during a slow destroy.
      // Observe rejection immediately; token reset waits for close acknowledgement.
      const closeConnection = attempt(() => connection?.disconnect(timeout));
      await attempt(() => manager?.destroy());
      await attempt(() => storage?.close?.());
      await attempt(() => cache?.close());
      await closeConnection;
      if (!ownsHost()) throw recoveryControlError('recovery_scope_changed');

      this.encryptionManager = undefined;
      this.messageStorage = undefined;
      this.standardAttachmentUploadStorage = undefined;
      this.deviceId = undefined;
      this.userCache = undefined;
      this.userCacheKey = undefined;
      this._coldStartSyncState = 'waiting_for_channels';
      this._coldStartSyncPromise = null;
      this._lastSyncCompletedAt = 0;
      this._removedSyncCursor = undefined;
      delete this.user;
      delete this.userID;
      this.activeChannels = {};
      this.state = new ClientState();
      this.wsConnection = null;
      this.wsPromise = null;
      this.setUserPromise = null;
      // No delayed callback can erase tokens supplied by the next connectUser.
      await attempt(() => tokens.reset());
      if (failures.length) throw failures[0];
    }).finally(() => {
      if (this._disconnectPromise === teardown) this._disconnectPromise = null;
    });
    this._disconnectPromise = teardown;
    return teardown;
  };

  disconnect = this.disconnectUser;

  /**
   * Attaches an event listener to the client connection.
   * Listeners can be scoped to specific event types (e.g. `message.new`) or listen to `all` events.
   *
   * @param callback - The handler invoked when the event is emitted.
   * @returns An object containing an `unsubscribe` method to detach the listener.
   */
  on(callback: EventHandler<ErmisChatGenerics>): { unsubscribe: () => void };
  /**
   * Attaches an event listener filtered by a specific event type.
   *
   * @param eventType - The specific event name to listen for (e.g., `'notification.message_new'`).
   * @param callback  - The handler invoked when the event is emitted.
   * @returns An object containing an `unsubscribe` method to detach the listener.
   */
  on(eventType: string, callback: EventHandler<ErmisChatGenerics>): { unsubscribe: () => void };
  on(
    callbackOrString: EventHandler<ErmisChatGenerics> | string,
    callbackOrNothing?: EventHandler<ErmisChatGenerics>,
  ): { unsubscribe: () => void } {
    const key = callbackOrNothing ? (callbackOrString as string) : 'all';
    const callback = callbackOrNothing ? callbackOrNothing : (callbackOrString as EventHandler<ErmisChatGenerics>);
    if (!(key in this.listeners)) {
      this.listeners[key] = [];
    }
    this.logger('info', `Attaching listener for ${key} event`, {
      tags: ['event', 'client'],
    });
    this.listeners[key].push(callback);
    return {
      unsubscribe: () => {
        this.logger('info', `Removing listener for ${key} event`, {
          tags: ['event', 'client'],
        });
        this.listeners[key] = this.listeners[key].filter((el) => el !== callback);
      },
    };
  }

  /**
   * Detaches a previously registered general event listener.
   * @param callback - The original handler reference to remove.
   */
  off(callback: EventHandler<ErmisChatGenerics>): void;
  /**
   * Detaches a previously registered event listener scoped to a specific event type.
   * @param eventType - The specific event name.
   * @param callback  - The original handler reference to remove.
   */
  off(eventType: string, callback: EventHandler<ErmisChatGenerics>): void;
  off(callbackOrString: EventHandler<ErmisChatGenerics> | string, callbackOrNothing?: EventHandler<ErmisChatGenerics>) {
    const key = callbackOrNothing ? (callbackOrString as string) : 'all';
    const callback = callbackOrNothing ? callbackOrNothing : (callbackOrString as EventHandler<ErmisChatGenerics>);
    if (!(key in this.listeners)) {
      this.listeners[key] = [];
    }

    this.logger('info', `Removing listener for ${key} event`, {
      tags: ['event', 'client'],
    });
    this.listeners[key] = this.listeners[key].filter((value) => value !== callback);
  }

  _logApiRequest(
    type: string,
    url: string,
    data: unknown,
    config: AxiosRequestConfig & {
      config?: AxiosRequestConfig & { maxBodyLength?: number };
    },
  ) {
    const loggedUrl = sanitizeUrlForLog(url);
    this.logger(
      'info',
      `client:${type} - Request - url: ${loggedUrl}`,
      {
        tags: ['api', 'api_request', 'client'],
        url: loggedUrl,
      },
    );
  }

  _logApiResponse<T>(type: string, url: string, response: AxiosResponse<T>) {
    const loggedUrl = sanitizeUrlForLog(url);
    this.logger('info', `client:${type} - Response - url: ${loggedUrl} > status ${response.status}`, {
      tags: ['api', 'api_response', 'client'],
      url: loggedUrl,
      status: response.status,
    });
  }

  _logApiError(type: string, url: string, error: unknown, _options: unknown) {
    const loggedUrl = sanitizeUrlForLog(url);
    const details = apiErrorLogDetails(error);
    const statusSuffix = details.status === undefined ? '' : ` - status: ${details.status}`;
    this.logger(
      'error',
      `client:${type} - Error - url: ${loggedUrl} - category: ${details.category}${statusSuffix}`,
      {
        tags: ['api', 'api_response', 'client'],
        url: loggedUrl,
        ...details,
      },
    );
  }

  private _isTokenExpiredResponse(response?: AxiosResponse<unknown>) {
    if (!response) return false;
    const data = (response.data || {}) as Partial<APIErrorResponse> & {reason?: string};
    if (data.reason === 'mls_device_unauthorized') return false;
    const isExpiredCode = (code: unknown) => code === 'TOKEN_EXPIRED' || Number(code) === chatCodes.TOKEN_EXPIRED;
    return (
      response.status === 401 || response.status === 403 || isExpiredCode(data.code) || isExpiredCode(data.ermis_code)
    );
  }

  private async _doPublicEndUserRequest<T>(
    method: EndUserRequestMethod,
    url: string,
    data?: unknown,
    options: AxiosRequestConfig = {},
  ): Promise<T> {
    const scope = this._captureAuthScope(); scope.assertCurrent();
    const requestConfig = this._enrichPublicAxiosOptions(options);
    try {
    let response: AxiosResponse<T>;
    this._logApiRequest(method, url, data, requestConfig); scope.assertCurrent();
    switch (method) {
      case 'get':
        response = await this.axiosInstance.get(url, requestConfig);
        break;
      case 'post':
        response = await this.axiosInstance.post(url, data, requestConfig);
        break;
      case 'postForm':
        response = await this.axiosInstance.postForm(url, data, requestConfig);
        break;
      case 'patch':
        response = await this.axiosInstance.patch(url, data, requestConfig);
        break;
      default:
        throw new Error(`Unsupported public end-user request method: ${method}`);
    }
    scope.assertCurrent();
    this._logApiResponse(method, url, response); scope.assertCurrent();
    return this.handleResponse(response);
    } catch (error) { scope.assertCurrent(); throw error; }
  }

  private readonly sessionNetworkBudget = new SessionNetworkBudget(8);

  doAxiosRequest = async <T>(
    type: string,
    url: string,
    data?: unknown,
    options: AxiosRequestConfig & {
      config?: AxiosRequestConfig & { maxBodyLength?: number };
      __tokenRefreshAttempted?: boolean;
      __mlsDeadline?: number;
      __mlsRequestGuard?: () => Promise<void>;
      __mlsRequestProof?: (request: {type: string; url: string; data: unknown; config: AxiosRequestConfig}) => Promise<{
        data: unknown; assertCurrent(): void; verifyDurable(): Promise<void>;
      }>;
    } = {},
  ): Promise<T> => {
    const deadline = options.__mlsDeadline ?? (options.timeout && options.timeout > 0 ? Date.now() + options.timeout : undefined);
    const signal = options.signal || options.config?.signal;
    const wait = <R>(work: () => Promise<R> | R) => awaitRequestBudget(work, deadline, signal);
    const assertTransport = () => {
      if (signal?.aborted || (deadline !== undefined && Date.now() >= deadline)) {
        throw Object.assign(new Error('MLS operation deadline or cancellation'), {code: 'key_package_ownership_deadline'});
      }
    };
    assertTransport();
    const scope = this._captureAuthScope(); scope.assertCurrent();
    await wait(() => scope.tokens.tokenReady()); scope.assertCurrent(); assertTransport();

    const requestConfig = this._enrichAxiosOptions(options);
    (requestConfig as any).__mlsDeadline = deadline;
    let prepared: Awaited<ReturnType<NonNullable<typeof options.__mlsRequestProof>>> | undefined;
    let wireData=data;
    prepared = options.__mlsRequestProof
      ? await wait(() => options.__mlsRequestProof!({type, url, data, config: requestConfig})) : undefined;
    scope.assertCurrent(); assertTransport();
    if (prepared) { wireData = prepared.data; await wait(() => prepared.verifyDurable()); prepared.assertCurrent(); scope.assertCurrent(); }
    if (options.__mlsRequestGuard) { await wait(() => options.__mlsRequestGuard!()); scope.assertCurrent(); }

    const releaseNetwork=await this.sessionNetworkBudget.acquire(deadline,signal);
    let released=false;
    const release=()=>{if(released)return;released=true;releaseNetwork();};
    // Queue waiting may retire account/proof ownership. Recheck immediately before HTTP.
    let networkStarted=false;
    const send=<R>(work:()=>Promise<R>)=>wait(()=>{
      networkStarted=true;
      try{return work().finally(release);}catch(error){release();throw error;}
    });
    try {
      scope.assertCurrent();prepared?.assertCurrent();assertTransport();
      if(prepared){await wait(()=>prepared!.verifyDurable());prepared.assertCurrent();scope.assertCurrent();}
      if(options.__mlsRequestGuard){await wait(()=>options.__mlsRequestGuard!());scope.assertCurrent();}
      if (deadline !== undefined) requestConfig.timeout = Math.max(1, Math.min(requestConfig.timeout || 5000, deadline - Date.now()));
      let response: AxiosResponse<T>;
      this._logApiRequest(type, url, data, requestConfig); scope.assertCurrent();
      switch (type) {
        case 'get':
          response = await send(() => this.axiosInstance.get(url, requestConfig));
          break;
        case 'delete':
          response = await send(() => this.axiosInstance.delete(url, requestConfig));
          break;
        case 'post':
          response = await send(() => this.axiosInstance.post(url, wireData, requestConfig));
          break;
        case 'postForm':
          response = await send(() => this.axiosInstance.postForm(url, data, requestConfig));
          break;
        case 'put':
          response = await send(() => this.axiosInstance.put(url, data, requestConfig));
          break;
        case 'patch':
          response = await send(() => this.axiosInstance.patch(url, data, requestConfig));
          break;
        case 'options':
          response = await send(() => this.axiosInstance.options(url, requestConfig));
          break;
        default:
          networkStarted=false;throw new Error('Invalid request type');
      }
      scope.assertCurrent(); prepared?.assertCurrent();
      this._logApiResponse<T>(type, url, response); scope.assertCurrent();
      this.consecutiveFailures = 0;
      return this.handleResponse(response);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (e: any /**TODO: generalize error types  */) {
      // A still-running Axios promise owns its permit until its own finally.
      scope.assertCurrent();
      e.client_request_id = requestConfig.headers?.['x-client-request-id'];
      this._logApiError(type, url, e, options); scope.assertCurrent();
      this.consecutiveFailures += 1;
      if (e.response) {
        if (this._isTokenExpiredResponse(e.response) && !options.__tokenRefreshAttempted) {
          await wait(() => this.refreshAccessToken()); scope.assertCurrent(); assertTransport();
          const retryOptions = {
            ...options,
            __tokenRefreshAttempted: true,
            __mlsDeadline: deadline,
            headers: { ...(options.headers || {}) },
          };
          delete (retryOptions.headers as Record<string, unknown>).Authorization;
          delete (retryOptions.headers as Record<string, unknown>).authorization;
          return this.doAxiosRequest<T>(type, url, data, retryOptions);
        }
        return this.handleResponse(e.response);
      } else {
        throw e as AxiosError<APIErrorResponse>;
      }
    } finally { if(!networkStarted)release(); }
  };

  get<T>(url: string, params?: AxiosRequestConfig['params']) {
    return this.doAxiosRequest<T>('get', url, null, { params });
  }

  put<T>(url: string, data?: unknown) {
    return this.doAxiosRequest<T>('put', url, data);
  }

  post<T>(url: string, data?: unknown, params?: AxiosRequestConfig['params'], requestOptions?: AxiosRequestConfig) {
    return this.doAxiosRequest<T>('post', url, data, { ...requestOptions, params });
  }

  patch<T>(url: string, data?: unknown) {
    return this.doAxiosRequest<T>('patch', url, data);
  }

  delete<T>(url: string, params?: AxiosRequestConfig['params']) {
    return this.doAxiosRequest<T>('delete', url, null, { params });
  }

  sendFile(
    url: string,
    uri: string | NodeJS.ReadableStream | Buffer | File,
    name?: string,
    contentType?: string,
    user?: UserResponse<ErmisChatGenerics>,
  ) {
    const data = addFileToFormData(uri, name, contentType || 'multipart/form-data');
    if (user != null) data.append('user', JSON.stringify(user));

    return this.doAxiosRequest<SendFileAPIResponse>('postForm', url, data, {
      headers: data.getHeaders ? data.getHeaders() : {}, // node vs browser
      config: {
        timeout: 0,
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
      },
    });
  }

  /**
   * Downloads a media file as a Blob via the SDK's configured axiosInstance.
   * This avoids CORS issues that arise when using `fetch()` directly from the browser,
   * because axios is routed through the SDK's authenticated transport layer.
   *
   * @param url - The full URL of the media file to download.
   * @returns A Blob of the file content.
   */
  async downloadMedia(url: string): Promise<Blob> {
    const response = await fetch(url, { mode: 'cors', cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`Failed to download media: ${response.statusText}`);
    }
    return await response.blob();
  }

  errorFromResponse(response: AxiosResponse<APIErrorResponse>): ErrorFromResponse<APIErrorResponse> {
    let err: ErrorFromResponse<APIErrorResponse>;
    err = new ErrorFromResponse(`ErmisChat error HTTP code: ${response.status}`);
    if (response.data && response.data.code) {
      err = new Error(`ErmisChat error code ${response.data.code}: ${response.data.message}`);
      err.code = response.data.code;
    }
    err.response = response;
    err.status = response.status;
    return err;
  }

  handleResponse<T>(response: AxiosResponse<T>) {
    const data = response.data;
    if (isErrorResponse(response)) {
      throw this.errorFromResponse(response);
    }
    return data;
  }

  dispatchEvent = (event: Event<ErmisChatGenerics>) => {
    if (!event.received_at) event.received_at = new Date();
    if ((event.type === 'channel.deleted' || event.type === 'notification.channel_deleted') && !event.cid) {
      const derivedCid =
        event.channel?.cid ||
        (event.channel_type && event.channel_id ? `${event.channel_type}:${event.channel_id}` : undefined);
      if (derivedCid) event.cid = derivedCid;
    }
    if (this._isMlsRemovalClientEvent(event)) {
      const cid = event.cid!;
      const prev = this._mlsRemovalQueues.get(cid) ?? Promise.resolve();
      const next = prev
        .catch(() => undefined)
        .then(() => this._dispatchMlsRemovalEvent(event))
        .catch(err => {
          this.logger('error', 'client: durable MLS removal deferred', {err, cid: event.cid});
          if ((event.type === 'channel.deleted' || event.type === 'notification.channel_deleted') && cid) {
            this.state.deleteAllChannelReference(cid);
            this.activeChannels[cid]?.state.clearMessages();
            this.activeChannels[cid]?.state.resetSyncState();
            this.activeChannels[cid]?._disconnect();
            this._callClientListeners(event);
            this.activeChannels[cid]?._callChannelListeners(event);
            delete this.activeChannels[cid];
          }
        })
        .finally(() => {
          if (this._mlsRemovalQueues.get(cid) === next) {
            this._mlsRemovalQueues.delete(cid);
          }
        });
      this._mlsRemovalQueues.set(cid, next);
      return;
    }

    // If the event is channel.created or channel.topic.created, handle it asynchronously
    if (event.type === 'channel.created' || event.type === 'channel.topic.created') {
      this._handleChannelCreatedEvent(event).then(() => {
        this._afterDispatchEvent(event);
      });
    } else {
      const postListenerCallbacks = this._handleClientEvent(event);

      // channel event handlers
      const cid = event.cid;
      const channel =
        (cid ? this.activeChannels[cid] : undefined) ||
        (event.type === 'protocol' && cid?.startsWith('mls:') ? this.activeChannels[cid.slice(4)] : undefined);
      if (channel) {
        // _handleChannelEvent is async (e.g. message.new may await queryUser).
        // We MUST wait for it to finish mutating channel state BEFORE calling
        // listeners, otherwise React listeners (syncMessages) will read stale state.
        const result = channel._handleChannelEvent(event);
        if (result && typeof (result as any).then === 'function') {
          // Async path: defer listeners until state mutations complete
          (result as Promise<void>)
            .then(() => {
              this._callClientListeners(event);
              if (channel) {
                channel._callChannelListeners(event);
              }
              postListenerCallbacks.forEach((c) => c());
            })
            .catch((err) => {
              this.logger('error', 'client:_handleChannelEvent() failed', { err, event });
              // Even if state mutation failed partially, we must still notify listeners
              // otherwise UI gets permanently stuck and misses the event.
              this._callClientListeners(event);
              if (channel) {
                channel._callChannelListeners(event);
              }
              postListenerCallbacks.forEach((c) => c());
            });
          return;
        }
      }

      this._callClientListeners(event);

      if (channel) {
        channel._callChannelListeners(event);
      }

      postListenerCallbacks.forEach((c) => c());
    }
  };

  _afterDispatchEvent(event: Event<ErmisChatGenerics>) {
    const postListenerCallbacks = this._handleClientEvent(event);

    const cid = event.cid;
    const channel =
      (cid ? this.activeChannels[cid] : undefined) ||
      (event.type === 'protocol' && cid?.startsWith('mls:') ? this.activeChannels[cid.slice(4)] : undefined);
    if (channel) {
      const result = channel._handleChannelEvent(event);
      if (result && typeof (result as any).then === 'function') {
        (result as Promise<void>).then(() => {
          this._callClientListeners(event);
          if (channel) {
            channel._callChannelListeners(event);
          }
          postListenerCallbacks.forEach((c) => c());
        });
        return;
      }
    }

    this._callClientListeners(event);

    if (channel) {
      channel._callChannelListeners(event);
    }

    postListenerCallbacks.forEach((c) => c());
  }

  private async _handleChannelCreatedEvent(event: Event<ErmisChatGenerics>) {
    const members = event.channel?.members || [];
    // Ensure all members' user info are loaded in state.users
    await ensureMembersUserInfoLoaded(this, members);

    // Get the latest users after updating
    const updatedUsers = Object.values(this.state.users);

    const enrichedMembers = enrichWithUserInfo(members, updatedUsers);
    const channelName =
      event.channel_type === 'messaging'
        ? getDirectChannelName(enrichedMembers, this.userID || '')
        : event.channel?.name;
    const channel = {
      ...event.channel,
      members: enrichedMembers,
      name: channelName,
    };
    const selfMember = this.userID
      ? enrichedMembers.find((m: any) => (m?.user_id || m?.user?.id) === this.userID)
      : undefined;
    const parentMembership =
      event.type === 'channel.topic.created' && typeof channel.parent_cid === 'string'
        ? this.activeChannels[channel.parent_cid]?.state?.membership
        : undefined;
    const resolvedMembership = selfMember || parentMembership;
    const channelState: any = {
      channel,
      members: enrichedMembers,
      ...(resolvedMembership ? { membership: resolvedMembership } : {}),
      messages: [],
      pinned_messages: [],
    };
    const c = this.channel(event.channel_type || '', event.channel_id || '');
    c.data = channel;
    if (event.type === 'channel.topic.created') {
      c.offlineMode = false;
      c.initialized = true;
    }
    c._initializeState(channelState, 'latest');
  }

  handleEvent = (messageEvent: WebSocket.MessageEvent) => {
    // dispatch the event to the channel listeners
    const jsonString = messageEvent.data as string;
    const event = normalizeE2eeEventBytes(JSON.parse(jsonString) as Event<ErmisChatGenerics>);
    this.dispatchEvent(event);
  };

  _updateMemberWatcherReferences = (user: UserResponse<ErmisChatGenerics>) => {
    const scope = this._captureAuthScope(); scope.assertCurrent();
    const selfMemberUpdates: string[] = [];
    // Iterate through all active channels to ensure we update members even if they haven't sent messages yet
    Object.values(this.activeChannels).forEach((channel) => {
      if (channel?.state) {
        let hasChange = false;
        if (channel.state.members[user.id]) {
          if (user.id === this.userID) selfMemberUpdates.push(channel.cid);
          channel.state.members = {
            ...channel.state.members,
            [user.id]: {
              ...channel.state.members[user.id],
              user,
            },
          };
          hasChange = true;

          // Update display name/image for 1-1 Messaging Channels
          if (channel.data?.type === 'messaging') {
            const members = Object.values(channel.state.members);
            if (members.length === 2) {
              const otherMember = members.find((m) => m.user?.id !== this.userID);
              if (otherMember && otherMember.user?.id === user.id) {
                channel.data.name = user.name || user.id;
                channel.data.image = user.avatar || '';
              }
            }
          }
        }
        if (channel.state.watchers[user.id]) {
          channel.state.watchers = {
            ...channel.state.watchers,
            [user.id]: user,
          };
          hasChange = true;
        }
        if (channel.state.read[user.id]) {
          channel.state.read = {
            ...channel.state.read,
            [user.id]: {
              ...channel.state.read[user.id],
              user,
            },
          };
          hasChange = true;
        }

        if (hasChange) {
          // Trigger channel update for Sidebar and Header
          channel._callChannelListeners({
            type: 'channel.updated',
            channel: channel.data,
            cid: channel.cid,
          } as any);
          scope.assertCurrent();

          // Trigger member update specifically for Member List components
          if (channel.state.members[user.id]) {
            channel._callChannelListeners({
              type: 'member.updated',
              member: channel.state.members[user.id],
              cid: channel.cid,
            } as any);
            scope.assertCurrent();
          }

          // Trigger general user update at channel level
          channel._callChannelListeners({
            type: 'user.updated',
            user: user,
            cid: channel.cid,
          } as any);
          scope.assertCurrent();
        }
      }
    });
    scope.assertCurrent();
    if (selfMemberUpdates.length) this.encryptionManager?.handleSelfMemberReadSetUpdated?.(selfMemberUpdates);
  };

  _updateUserReferences = this._updateMemberWatcherReferences;

  _updateUserMessageReferences = (user: UserResponse<ErmisChatGenerics>) => {
    const scope = this._captureAuthScope(); scope.assertCurrent();
    const refMap = this.state.userChannelReferences[user.id] || {};

    for (const channelID in refMap) {
      scope.assertCurrent();
      const channel = this.activeChannels[channelID];
      if (!channel) continue;

      const state = channel.state;

      /** Update the message objects from this user in the state. */
      state?.updateUserMessages(user);

      // Trigger re-render for message list components
      channel._callChannelListeners({
        type: 'channel.updated',
        channel: channel.data,
        cid: channel.cid,
      } as any);
      scope.assertCurrent();

      // Force MessageList refresh by dispatching an update for the last message
      const lastMessage = state?.messages[state.messages.length - 1];
      if (lastMessage) {
        channel._callChannelListeners({
          type: 'message.updated',
          message: lastMessage,
          cid: channel.cid,
        } as any);
        scope.assertCurrent();
      }
    }
  };
  private _restorePendingStandardAttachmentUploads = async () => {
    const scope = this._captureAuthScope(), storage = this.standardAttachmentUploadStorage;
    const assertCurrent = () => { scope.assertCurrent(); if (storage !== this.standardAttachmentUploadStorage) throw recoveryControlError('recovery_scope_changed'); };
    if (!storage) return;
    try {
      const records = await storage.list(); assertCurrent();
      for (const record of records) {
        assertCurrent();
        if (!record.channel_type || !record.channel_id || !record.message_id) {
          await storage.delete(record.message_id).catch(() => undefined); assertCurrent();
          continue;
        }
        const channel = this.channel(record.channel_type, record.channel_id);
        await channel.restorePendingStandardAttachmentUpload(record); assertCurrent();
      }
    } catch (error) {
      assertCurrent();
      this.logger('warn', 'Failed to restore pending standard attachment uploads', {
        err: error,
        tags: ['storage', 'attachment'],
      });
    }
  };

  _resumePendingStandardAttachmentUploads = async () => {
    await Promise.all(
      Object.values(this.activeChannels).map((channel) => channel.resumePendingStandardAttachmentUploads()),
    );
  };

  _pausePendingStandardAttachmentUploads = () => {
    let paused = 0;
    Object.values(this.activeChannels).forEach((channel) => {
      paused += channel.pausePendingStandardAttachmentUploads();
    });
    return paused;
  };

  _deleteUserMessageReference = (user: UserResponse<ErmisChatGenerics>, hardDelete = false) => {
    const refMap = this.state.userChannelReferences[user.id] || {};

    for (const channelID in refMap) {
      const channel = this.activeChannels[channelID];
      const state = channel.state;

      /** deleted the messages from this user. */
      state?.deleteUserMessages(user, hardDelete);
    }
  };

  _abortPendingAttachmentUploads = () => {
    Object.values(this.activeChannels).forEach((channel) => {
      channel.abortPendingAttachmentUploads();
    });
  };

  private _mlsRemovalQueues = new Map<string, Promise<void>>();

  _waitForMlsRemoval(cid?: string): Promise<void> {
    if (!cid) return Promise.resolve();
    return this._mlsRemovalQueues.get(cid) ?? Promise.resolve();
  }

  private _isMlsRemovalClientEvent(event: Event<ErmisChatGenerics>): boolean {
    return !!event.cid && !!this.encryptionManager?.initialized &&
      (!!event.mls_enabled || !!this.activeChannels[event.cid]?.data?.mls_enabled || !!this.encryptionManager.hasLocalMlsCleanupState?.(event.cid)) &&
      (event.type === 'channel.deleted' || event.type === 'notification.channel_deleted' ||
       (event.type === 'notification.invite_rejected' && (event.member?.user_id || event.member?.user?.id) === this.userID) ||
       (event.type === 'member.removed' && (event.member?.user_id || event.user?.id) === this.userID));
  }

  /** Fail closed before cache/membership/listener publication on abort or unknown proof. */
  private async _dispatchMlsRemovalEvent(event: Event<ErmisChatGenerics>): Promise<void> {
    const scope = this._captureHostSyncScope(), channels = this.activeChannels, manager = this.encryptionManager!;
    const cid = event.cid!, channel = channels[cid], membership = channel?.state.membership;
    const assertCurrent = () => {
      scope.assertCurrent();
      if (this.activeChannels !== channels || channels[cid] !== channel || channel?.state.membership !== membership) throw recoveryControlError('recovery_scope_changed');
    };
    const removedAt = event.created_at || event.createdAt || event.message?.created_at;
    if (manager.isObsoleteMlsRemoval(cid, this.userID!, removedAt)) return;
    const cids = [cid, ...(event.topic_cids || []).filter(key => manager.ownsE2eeGroup(key))];
    const expectedGeneration =
      (event as any).group_generation ??
      (event.channel as any)?.group_generation ??
      (event.type === 'channel.deleted' || event.type === 'notification.channel_deleted'
        ? (manager as any)._groupGenerations?.get?.(cid)?.group_generation
        : undefined);
    await manager.leaveGroups(cids, removedAt, {kind: 'canonical_removal', event_id: (event as any).event_id,
      removed_at: typeof removedAt === 'string' ? removedAt : undefined, expected_generation: expectedGeneration});
    assertCurrent();
    const post = this._handleClientEvent(event, true);
    if (channel) { await channel._handleChannelEvent(event); assertCurrent(); }
    this._callClientListeners(event); assertCurrent();
    channel?._callChannelListeners(event); assertCurrent();
    post.forEach(callback => { assertCurrent(); callback(); });
  }

  _handleClientEvent(event: Event<ErmisChatGenerics>, durableRemoval = false) {
    if (this._isMlsRemovalClientEvent(event) && !durableRemoval) throw recoveryControlError('mls_cleanup_durable_boundary_required');
    const client = this;
    const postListenerCallbacks = [];
    this.logger('info', `client:_handleClientEvent - Received event of type { ${event.type} }`, {
      tags: ['event', 'client'],
      event,
    });

    if (event.type === 'health.check' && typeof event.project_id === 'string' && event.project_id) {
      this._updateProjectID(event.project_id);
    }

    if (event.type === 'health.check' && event.me) {
      const remaining = (event.me as any).key_packages_remaining;
      const target = (event.me as any).key_package_refill_target;
      const lowWatermark = (event.me as any).key_package_refill_low_watermark;
      if (typeof remaining === 'number') {
        this.latestKeyPackagesRemaining = remaining;
      }
      if (this.encryptionManager?.initialized && typeof remaining === 'number') {
        this.encryptionManager.ensureKeyPackages(remaining, target, lowWatermark).catch((err: unknown) => {
          this.logger('warn', '[Encryption] Failed to top up key packages', { err });
        });
      }
    }

    if (event.type === 'connection.changed' && event.online === false) {
      this._abortPendingAttachmentUploads();
    } else if (event.type === 'connection.changed' && event.online === true) {
      void this._resumePendingStandardAttachmentUploads().catch((error) => {
        this.logger('warn', 'Failed to resume standard attachment uploads', { err: error });
      });
      void this.encryptionManager?.resumePendingE2eeSends().catch((error: unknown) => {
        this.logger('warn', 'Failed to resume E2EE attachment uploads', { err: error });
      });
    }

    if (
      event.type === 'key_packages.low' ||
      event.type === 'key_packages.empty' ||
      event.type === 'key_packages.expiring'
    ) {
      const refill = event as unknown as KeyPackageRefillEvent;
      if (
        typeof refill.idempotency_key === 'string' &&
        typeof refill.device_id === 'string' &&
        typeof refill.usable_count === 'number' &&
        typeof refill.target === 'number' &&
        typeof refill.requested_delta === 'number' &&
        typeof refill.generation === 'number' &&
        typeof refill.version === 'number'
      ) {
        this.latestKeyPackageRefill = refill;
        if (this.encryptionManager?.initialized) {
          this.encryptionManager.handleKeyPackageRefill(refill).catch((err: unknown) => {
            this.logger('warn', '[Encryption] Failed to process key package refill demand', { err });
          });
        }
      }
    }
    if (event.type === 'group_info.publish_requested' && typeof event.cid === 'string') {
      void this.encryptionManager?.handleGroupInfoPublicationRequested(event.cid).catch(() => undefined);
    }
    if (event.type === 'group_info.refresh_requested') {
      const refresh = event as any;
      if (
        typeof refresh.cid === 'string' &&
        typeof refresh.request_id === 'string' &&
        typeof refresh.minimum_epoch === 'number' &&
        typeof refresh.deadline_at === 'string' &&
        typeof refresh.expires_at === 'string' &&
        typeof refresh.reason === 'string' &&
        typeof refresh.attempt_count === 'number' &&
        refresh.version === 1
      ) {
        if (this.encryptionManager?.initialized) {
          this.encryptionManager.handleGroupInfoRefreshRequested(refresh).catch((err: unknown) => {
            this.logger('warn', '[Encryption] Failed to process GroupInfo refresh request', { err });
          });
        } else {
          const duplicate = this.pendingGroupInfoRefreshEvents.some(
            (candidate) => candidate.cid === refresh.cid && candidate.request_id === refresh.request_id,
          );
          if (!duplicate) this.pendingGroupInfoRefreshEvents.push(refresh);
        }
      }
    }

    if (event.type === 'mls.recovery.changed') {
      const pending = this.encryptionManager?.handleMlsRecoveryChanged?.(event);
      void pending?.catch?.(() => this.logger('warn', '[Encryption] Durable recovery hint admission deferred'));
    }

    if (event.type === 'group_info.uploaded') {
      const uploaded = event as any;
      if (
        typeof uploaded.cid === 'string' &&
        typeof uploaded.request_id === 'string' &&
        typeof uploaded.epoch === 'number' &&
        typeof uploaded.hash === 'string' &&
        uploaded.version === 1 &&
        this.encryptionManager?.initialized
      ) {
        this.encryptionManager.handleGroupInfoUploaded(uploaded).catch((err: unknown) => {
          this.logger('warn', '[Encryption] Failed to acknowledge GroupInfo upload', { err });
        });
      }
    }

    if ((event.type === 'member.blocked' || event.type === 'member.unblocked') && event.cid) {
      const currentUserId = this.userID || this.user?.id;
      const actorId = event.member?.user_id || event.member?.user?.id || event.user?.id;
      const isDirect = event.channel_type === 'messaging' || event.cid.startsWith('messaging:');
      if (isDirect && actorId && currentUserId && actorId === currentUserId) {
        const channel = this.activeChannels[event.cid];
        const peerId = this._resolveDirectPeerUserId(channel, (event as any).channel?.members);
        if (peerId) {
          this._setUserBlocked(peerId, event.type === 'member.blocked');
        } else {
          // Multi-device fallback when DM channel isn't hydrated in activeChannels yet.
          this.refreshBlockedUsers().catch((err) => {
            this.logger('warn', 'client:_handleClientEvent() - failed to refresh blocked users', { err });
          });
        }
      }
    }

    if ((event.type === 'channel.deleted' || event.type === 'notification.channel_deleted') && event.cid) {
      client.state.deleteAllChannelReference(event.cid);
      this.activeChannels[event.cid]?.state.clearMessages();
      this.activeChannels[event.cid]?.state.resetSyncState();
      this.activeChannels[event.cid]?._disconnect();
      if (!durableRemoval) void this._clearChannelLocalStorage(event.cid).catch(err => this.logger('warn', 'Deleted channel storage cleanup failed', {err, cid: event.cid}));

      postListenerCallbacks.push(() => {
        if (!event.cid) return;

        delete this.activeChannels[event.cid];
      });

      for (const channel of Object.values(this.activeChannels)) {
        if (channel.type === 'team' && channel.state.topics?.some((t) => t.cid === event.cid)) {
          // Remove the topic with matching cid from the topics array
          channel.state.topics = channel.state.topics.filter((t) => t.cid !== event.cid);
        }
      }
    }
    if (event.type === 'notification.invite_rejected') {
      const rejectedUserId = event.member?.user_id || event.member?.user?.id;
      if (rejectedUserId === this.userID && event.cid) {
        client.state.deleteAllChannelReference(event.cid);
        const rejectedChannel = this.activeChannels[event.cid];
        if (rejectedChannel?.state?.membership) {
          rejectedChannel.state.membership = {
            ...rejectedChannel.state.membership,
            ...(event.member || {}),
            user_id: rejectedUserId,
            channel_role: 'rejected',
          } as any;
        }
        rejectedChannel?.state.clearMessages();
        rejectedChannel?.state.resetSyncState();
        rejectedChannel?._disconnect();
        if (!durableRemoval) void this._clearChannelLocalStorage(event.cid).catch(err => this.logger('warn', 'Rejected channel storage cleanup failed', {err, cid: event.cid}));

        postListenerCallbacks.push(() => {
          if (!event.cid) return;

          delete this.activeChannels[event.cid];
        });
      }
    }
    if (event.type === 'notification.invite_accepted') {
      // If another device accepted an invite for a channel not yet registered in
      // activeChannels (Bellboy sends cid without channel_type/channel_id), watch
      // it after listeners finish and join its MLS group via Welcome.
      const acceptedUserId = event.member?.user_id || event.member?.user?.id;
      const acceptedCid = event.cid;
      if (acceptedUserId === this.userID && acceptedCid && !this.activeChannels[acceptedCid]) {
        const colonIdx = acceptedCid.indexOf(':');
        if (colonIdx > 0 && colonIdx < acceptedCid.length - 1) {
          const channelType = event.channel_type || acceptedCid.slice(0, colonIdx);
          const channelId = event.channel_id || acceptedCid.slice(colonIdx + 1);
          postListenerCallbacks.push(() => {
            const c = this.channel(channelType, channelId);
            const prepareAcceptedChannel = () => {
              const mgr = this.encryptionManager;
              const isE2ee =
                event.mls_enabled === true ||
                c.data?.mls_enabled === true ||
                (typeof c.data?.parent_cid === 'string' &&
                  c.data?.gate !== true &&
                  this.activeChannels[c.data.parent_cid]?.data?.mls_enabled === true);
              if (
                isE2ee &&
                mgr?.initialized &&
                this.activeChannels[c.cid] === c &&
                (!mgr.ownsE2eeGroup?.(c.cid) || mgr.getE2eeState?.(c.cid)?.state !== 'ready')
              ) {
                void mgr
                  .ensureChannelReady(c.type, c.id, c.cid, { source: 'invite_accepted' })
                  .catch((err: unknown) => {
                    const code = (err as { code?: string } | null)?.code;
                    if (
                      code === 'mls_readd_reconciliation_required' &&
                      typeof mgr.reconcileReaddOnInviteAccepted === 'function' &&
                      this.encryptionManager === mgr &&
                      mgr.initialized &&
                      this.activeChannels[c.cid] === c
                    ) {
                      return mgr.reconcileReaddOnInviteAccepted(c.type, c.id, c.cid);
                    }
                    throw err;
                  })
                  .catch((err: unknown) => {
                    this.logger('error', '[Encryption Event] Failed to join channel after remote invite_accepted', {
                      err,
                      cid: c.cid,
                    });
                  });
              }
            };
            if (!c.initialized) {
              c.watch()
                .then(prepareAcceptedChannel)
                .catch((err) => {
                  this.logger('error', 'Failed to watch channel after notification.invite_accepted', { err, event });
                });
            } else {
              prepareAcceptedChannel();
            }
          });
        }
      }
    }

    if (event.type === 'member.added') {
      if (event.member?.user_id === this.userID) {
        const c = this.channel(event.channel_type || '', event.channel_id || '');
        // Gọi watch để lấy đầy đủ thông tin channel từ server
        c.watch().catch((err) => {
          this.logger('error', 'Failed to watch channel after member.added', { err, event });
        });
      }
    }

    if (event.type === 'message.new' && event.channel_type === 'topic') {
      postListenerCallbacks.push(() => {
        const parentCid = event.parent_cid || event.channel?.parent_cid;
        if (parentCid && this.activeChannels[parentCid]) {
          const parentChannel = this.activeChannels[parentCid];
          if (parentChannel.state.topics) {
            parentChannel.state.topics.sort((a, b) => {
              const aLatest = a.state?.latestMessages?.[a.state.latestMessages.length - 1]?.created_at;
              const bLatest = b.state?.latestMessages?.[b.state.latestMessages.length - 1]?.created_at;
              const aTime = aLatest ? new Date(aLatest).getTime() : 0;
              const bTime = bLatest ? new Date(bLatest).getTime() : 0;
              return bTime - aTime;
            });
            parentChannel._callChannelListeners({
              ...event,
              type: 'channel.updated',
              channel: parentChannel.data,
            } as any);
          }
        }
      });
    }
    if (event.type === 'channel.topic.updated') {
      postListenerCallbacks.push(() => {
        const parentCid = event.parent_cid || event.channel?.parent_cid;
        if (parentCid && this.activeChannels[parentCid]) {
          const parentChannel = this.activeChannels[parentCid];
          if (parentChannel.state?.topics && event.channel) {
            const topicIndex = parentChannel.state.topics.findIndex(
              (t: any) => t.cid === event.cid || t.channel?.cid === event.cid,
            );
            if (topicIndex !== -1) {
              const t = parentChannel.state.topics[topicIndex] as any;
              if (t.data) {
                t.data = { ...t.data, ...event.channel };
              } else if (t.channel) {
                t.channel = { ...t.channel, ...event.channel };
              } else {
                Object.assign(t, event.channel);
              }
            }
            parentChannel._callChannelListeners({
              ...event,
              type: 'channel.updated',
              channel: parentChannel.data,
            } as any);
          }
        }

        if (event.cid && this.activeChannels[event.cid]) {
          const topicChannel = this.activeChannels[event.cid];
          if (event.channel) {
            topicChannel.data = { ...topicChannel.data, ...event.channel };
            topicChannel._callChannelListeners({
              ...event,
              type: 'channel.updated',
              channel: topicChannel.data,
            } as any);
          }
        }
      });
    }

    if (event.type === 'channel.topic.closed' || event.type === 'channel.topic.reopen') {
      postListenerCallbacks.push(() => {
        const isClosed = event.type === 'channel.topic.closed';
        const parentCid = event.parent_cid;
        if (parentCid && this.activeChannels[parentCid]) {
          const parentChannel = this.activeChannels[parentCid];
          if (parentChannel.state?.topics) {
            const topicIndex = parentChannel.state.topics.findIndex(
              (t: any) => t.cid === event.cid || t.channel?.cid === event.cid,
            );
            if (topicIndex !== -1) {
              const t = parentChannel.state.topics[topicIndex] as any;
              if (t.data) t.data.is_closed_topic = isClosed;
              else if (t.channel) t.channel.is_closed_topic = isClosed;
              else t.is_closed_topic = isClosed;
            }
            parentChannel._callChannelListeners({
              ...event,
              type: 'channel.updated',
              channel: parentChannel.data,
            } as any);
          }
        }

        if (event.cid && this.activeChannels[event.cid]) {
          const topicChannel = this.activeChannels[event.cid];
          if (topicChannel.data) {
            topicChannel.data.is_closed_topic = isClosed;
          }
          topicChannel._callChannelListeners({ ...event, type: 'channel.updated', channel: topicChannel.data } as any);
        }
      });
    }

    if(event.type==='connection.changed' && typeof event.online==='boolean')this.encryptionManager?.noteRecoveryTransportState?.(event.online);
    if(event.type==='connection.recovered')this.encryptionManager?.noteRecoveryTransportState?.(true);

    if ((event.type === 'connection.changed' && event.online === true) || event.type === 'connection.recovered') {
      void this.encryptionManager?.reconcileMlsRecovery?.().catch(() => {
        this.logger('warn', '[Encryption] Recovery discovery deferred after reconnect');
      });
    }

    if (event.type === 'connection.recovered') {
      postListenerCallbacks.push(() => {
        // Auto-resend offline failed messages sequentially per channel to preserve
        // E2EE sender ordering and avoid racing concurrent retry calls.
        Object.values(this.activeChannels).forEach((channel) => {
          if (!channel.state?.messages) return;
          const offlineFailedMsgs = channel.state.messages.filter(
            (m) =>
              m.status === 'failed_offline' &&
              m.user?.id === this.userID &&
              (!m.attachments || m.attachments.length === 0),
          );
          if (!offlineFailedMsgs.length) return;
          void (async () => {
            for (const msg of offlineFailedMsgs) {
              if (!msg.id) continue;
              const current = channel.state.findMessage(msg.id);
              if (current && current.status !== 'failed_offline') continue;
              try {
                await channel.retryMessage(msg.id);
              } catch (err) {
                this.logger('error', `Failed to auto-resend offline message ${msg.id}`, {
                  tags: ['offline', 'retry'],
                  err,
                });
              }
            }
          })();
        });
      });
    }

    if (event.cid && ['channel.deleted','notification.channel_deleted','member.removed','member.updated',
      'channel.updated','channel.topic.closed'].includes(event.type)) {
      // A durable MLS removal's next callback retires its owned channel. Revise
      // progress while that unchanged ownership guard still holds.
      postListenerCallbacks.unshift(() => this._reviseSessionReadinessForEvent(event));
    }
    return postListenerCallbacks;
  }

  _callClientListeners = (event: Event<ErmisChatGenerics>) => {
    const client = this;
    // gather and call the listeners
    const listeners: Array<(event: Event<ErmisChatGenerics>) => void> = [];
    if (client.listeners.all) {
      listeners.push(...client.listeners.all);
    }
    if (client.listeners[event.type]) {
      listeners.push(...client.listeners[event.type]);
    }

    // call the event and send it to the listeners
    for (const listener of listeners) {
      listener(event);
    }
  };

  recoverState = async () => {
    const owner = this._captureAuthScope();
    // A startup snapshot may predate membership and activity while disconnected.
    this._startupMetadata.clear();
    this.logger('info', 'client:recoverState() - Start of recoverState', {
      tags: ['connection'],
    });

    const cids = Object.keys(this.activeChannels);
    if (cids.length && this.recoverStateOnReconnect) {
      const {
        filter = { type: ['messaging', 'team', 'meeting'] } as ChannelFilters,
        sort = [],
        options = { message_limit: 1 },
      } = this.options.recoveryConfig || {};
      const refreshChannels = () => {
        owner.assertCurrent();
        // One current envelope per route supplies canonical recency even for
        // unopened channels outside the previous warm set. Zero-preview reads
        // cannot refresh activity on the baseline backend.
        return options.message_limit === 0 || options.message_limit === 1
          ? this.loadChannelMetadata(filter, sort, {}, { refresh: true })
          : this.queryChannels(filter, sort, options);
      };
      let metadataRefreshed = false;
      try {
        await refreshChannels();
        owner.assertCurrent();
        metadataRefreshed = true;
      } catch {
        owner.assertCurrent();
        // A metadata outage must not suppress the existing delta-sync lane.
        this.logger('warn', 'client:recoverState() - Activity refresh unavailable; continuing event sync', {
          tags: ['connection', 'sync'],
        });
      }

      try {
        // Warm scope selection now uses freshly hydrated list activity.
        await this.performSync();
        owner.assertCurrent();
        this.logger('info', 'client:recoverState() - Event Sourcing sync completed', {
          tags: ['connection', 'client', 'sync'],
        });
      } catch (syncErr) {
        owner.assertCurrent();
        this.logger('warn', 'client:recoverState() - Event sync failed; retaining metadata recovery', {
          err: syncErr,
          tags: ['connection', 'client', 'sync'],
        });
        // Reuse the successful head read. It cannot repair a held MLS cursor
        // or authorize sync.completed, and querying it again adds no evidence.
        if (!metadataRefreshed) {
          await refreshChannels();
          owner.assertCurrent();
        }
      }
    }

    owner.assertCurrent();
    this.dispatchEvent({
      type: 'connection.recovered',
    } as Event<ErmisChatGenerics>);
    owner.assertCurrent();
    this.wsPromise = Promise.resolve();
    this.setUserPromise = Promise.resolve();
  };

  async connect() {
    if (!this.userID || !this.user) {
      throw Error('Call connectUser before starting the connection');
    }
    if (!this.wsBaseURL) {
      throw Error('Websocket base url not set');
    }
    if (!this.clientID) {
      throw Error('clientID is not set');
    }

    // if (!this.wsConnection && (this.options.warmUp || this.options.enableInsights)) {
    //   this._sayHi();
    // }
    // The StableWSConnection handles all the reconnection logic.
    if (this.options.wsConnection && this.node) {
      // Intentionally avoiding adding ts generics on wsConnection in options since its only useful for unit test purpose.
      (this.options.wsConnection as unknown as StableWSConnection<ErmisChatGenerics>).setClient(this);
      this.wsConnection = this.options.wsConnection as unknown as StableWSConnection<ErmisChatGenerics>;
    } else {
      this.wsConnection = new StableWSConnection<ErmisChatGenerics>({
        client: this,
      });
    }

    try {
      return await this.wsConnection.connect(this.defaultWSTimeout);
    } catch (err: any) {
      throw err;
    }
  }
  public async connectToSSE(onCallBack?: (data: any) => void): Promise<void> {
    const sseUrl = this.endUserApi.getSseUrl();
    if (this.eventSource) {
      this.logger('info', 'client:connectToSSE() - SSE connection already established', {});
      return;
    }
    let token = this._getToken();
    if (!token?.startsWith('Bearer ')) token = `Bearer ${token}`;
    this.eventSource = new EventSourcePolyfill(sseUrl, {
      headers: { method: 'GET', Authorization: token },
      heartbeatTimeout: 60000,
    });
    this.eventSource.onopen = () => {
      this.logger('info', 'client:connectToSSE() - SSE connection established', {});
    };
    this.eventSource.onmessage = (event) => {
      const data = JSON.parse(event.data);
      if (data.type !== 'AccountUserChainProjects') return;
      const userInfo = {
        id: data.id,
        name: data.name,
        avatar: data.avatar,
        about_me: data.about_me,
        project_id: data.project_id,
      } as UserResponse<ErmisChatGenerics>;
      if (this.user?.id === userInfo.id) this.user = { ...this.user, ...userInfo };
      this._upsertUser(userInfo);
      onCallBack?.(data);
      this.dispatchEvent({
        type: 'user.updated',
        user: userInfo,
        me: this.user?.id === userInfo.id ? this.user : undefined,
      } as Event<ErmisChatGenerics>);
    };
    this.eventSource.onerror = (event: any) => {
      if (event.status === 401) {
        void this.disconnectFromSSE();
        return;
      }
      if (
        this.eventSource?.readyState === EventSourcePolyfill.CLOSED ||
        this.eventSource?.readyState === EventSourcePolyfill.CONNECTING
      ) {
        this.eventSource.close();
        this.eventSource = null;
        setTimeout(() => void this.connectToSSE(onCallBack), 3000);
      }
    };
  }
  public async disconnectFromSSE(): Promise<void> {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
      this.logger('info', 'client:disconnectFromSSE() - SSE connection closed', {});
    } else {
      this.logger('info', 'client:disconnectFromSSE() - SSE connection already closed', {});
    }
  }

  async queryUsers(page_size = 100, page = 1): Promise<UsersResponse<ErmisChatGenerics>> {
    const scope = this._captureAuthScope();
    await this.wsPromise; scope.assertCurrent();
    const userIDAtRequest = this.userID;
    const response = await this.endUserApi.queryUsers(page_size, page);
    scope.assertCurrent();
    if (userIDAtRequest && this.userID === userIDAtRequest) this._upsertUsers(response.data);
    scope.assertCurrent();
    return response;
  }

  async syncUserCache(page_size = 10000, page = 1): Promise<UsersResponse<ErmisChatGenerics>> {
    return this.queryUsers(page_size, page);
  }

  async queryUser(user_id: string): Promise<UserResponse<ErmisChatGenerics>> {
    const scope = this._captureAuthScope();
    const userIDAtRequest = this.userID;

    const userResponse = await this.endUserApi.queryUser(user_id);

    scope.assertCurrent();
    if (userIDAtRequest && this.userID === userIDAtRequest) {
      this._upsertUser(userResponse);
    }
    scope.assertCurrent();
    return userResponse;
  }

  async getBatchUsers(users: string[], _page?: number, _page_size?: number) {
    const scope = this._captureAuthScope();
    const userIDAtRequest = this.userID;
    const allUsers = await this.endUserApi.getBatchUsers(users, _page || 1, _page_size || 10000);

    scope.assertCurrent();
    if (userIDAtRequest && this.userID === userIDAtRequest) {
      this._upsertUsers(allUsers);
    }

    scope.assertCurrent();
    return allUsers;
  }

  async searchUsers(query: string, limit?: number): Promise<UsersResponse<ErmisChatGenerics>>;
  async searchUsers(page: number, page_size: number, name?: string): Promise<UsersResponse<ErmisChatGenerics>>;
  async searchUsers(
    queryOrPage: string | number,
    limitOrPageSize = 20,
    legacyName?: string,
  ): Promise<UsersResponse<ErmisChatGenerics>> {
    const scope = this._captureAuthScope();
    const usersResponse = await this.endUserApi.searchUsers({
      query: (typeof queryOrPage === 'string' ? queryOrPage : legacyName || '').trim(),
      page: typeof queryOrPage === 'number' ? queryOrPage : 1,
      pageSize: Number(limitOrPageSize) || 20,
    });

    scope.assertCurrent();
    this._upsertUsers(usersResponse.data);

    scope.assertCurrent();
    return usersResponse;
  }

  isUserBlocked(userId?: string | null): boolean {
    const currentUserId = this.userID || this.user?.id;
    if (!userId || userId === currentUserId) return false;
    return this._blockedUserIds.has(userId);
  }

  getBlockedUserIds(): string[] {
    return Array.from(this._blockedUserIds);
  }

  private _recomputeActiveChannelsUnreadCounts(): void {
    for (const channel of Object.values(this.activeChannels || {})) {
      if (channel && typeof (channel as any)._recomputeVisibleUnreadCount === 'function') {
        (channel as any)._recomputeVisibleUnreadCount();
      }
    }
  }

  setBlockedUserIds(userIds: Iterable<string>): boolean {
    const currentUserId = this.userID || this.user?.id;
    const next = new Set<string>();
    for (const id of userIds) {
      if (typeof id === 'string' && id && id !== currentUserId) next.add(id);
    }
    let changed = next.size !== this._blockedUserIds.size;
    if (!changed) {
      for (const id of next) {
        if (!this._blockedUserIds.has(id)) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return false;
    this._blockedUserIds = next;
    this._recomputeActiveChannelsUnreadCounts();
    this.dispatchEvent({
      type: 'contacts.blocked_updated' as any,
      blocked_user_ids: Array.from(next),
    } as unknown as Event<ErmisChatGenerics>);
    return true;
  }

  _setUserBlocked(userId: string | undefined | null, blocked: boolean): boolean {
    const currentUserId = this.userID || this.user?.id;
    if (!userId || userId === currentUserId) return false;
    const had = this._blockedUserIds.has(userId);
    if (blocked === had) return false;
    if (blocked) this._blockedUserIds.add(userId);
    else this._blockedUserIds.delete(userId);
    this._recomputeActiveChannelsUnreadCounts();
    this.dispatchEvent({
      type: 'contacts.blocked_updated' as any,
      user_id: userId,
      blocked,
      blocked_user_ids: Array.from(this._blockedUserIds),
    } as unknown as Event<ErmisChatGenerics>);
    return true;
  }

  _resolveDirectPeerUserId(channel?: Channel<ErmisChatGenerics>, fallbackMembers?: unknown[]): string | undefined {
    const selfId = this.userID || this.user?.id;
    const memberIds: string[] = [];
    if (channel?.state?.members) {
      for (const [key, m] of Object.entries(channel.state.members)) {
        const id = (m as any)?.user_id || (m as any)?.user?.id || key;
        if (typeof id === 'string' && id) memberIds.push(id);
      }
    }
    const rawList = Array.isArray(channel?.data?.members)
      ? channel.data.members
      : Array.isArray(fallbackMembers)
      ? fallbackMembers
      : [];
    for (const m of rawList) {
      const id = typeof m === 'string' ? m : (m as any)?.user_id || (m as any)?.user?.id;
      if (typeof id === 'string' && id) memberIds.push(id);
    }
    return memberIds.find((id) => id && id !== selfId);
  }

  _syncBlockedUsersFromChannels(channels: Array<Channel<ErmisChatGenerics>>): void {
    const selfId = this.userID || this.user?.id;
    let changed = false;
    for (const ch of channels) {
      if (!ch || ch.type !== 'messaging') continue;
      const peerId = this._resolveDirectPeerUserId(ch);
      if (!peerId) continue;
      const membership = ch.state?.membership as Record<string, unknown> | undefined;
      const selfMember =
        membership && typeof membership.blocked === 'boolean'
          ? membership
          : selfId && typeof (ch.state?.members?.[selfId] as any)?.blocked === 'boolean'
          ? (ch.state.members[selfId] as Record<string, unknown>)
          : undefined;
      if (!selfMember) continue;
      const isBlocked = Boolean(selfMember.blocked);
      if (isBlocked && !this._blockedUserIds.has(peerId)) {
        this._blockedUserIds.add(peerId);
        changed = true;
      } else if (!isBlocked && this._blockedUserIds.has(peerId)) {
        this._blockedUserIds.delete(peerId);
        changed = true;
      }
    }
    if (changed) {
      this._recomputeActiveChannelsUnreadCounts();
      this.dispatchEvent({
        type: 'contacts.blocked_updated' as any,
        blocked_user_ids: Array.from(this._blockedUserIds),
      } as unknown as Event<ErmisChatGenerics>);
    }
  }

  async refreshBlockedUsers(): Promise<string[]> {
    const scope = this._captureAuthScope();
    const contactResponse = await this.post<ContactResponse>(this.baseURL + '/contacts/list', this._withProjectId({}));
    scope.assertCurrent();
    const currentUserId = this.userID || this.user?.id;
    const contactGroups = this.projectId
      ? contactResponse?.project_id_user_ids?.[this.projectId]
      : Object.values(contactResponse?.project_id_user_ids || {}).flat();
    const contacts = contactGroups || [];
    const blockedIds = new Set<string>();
    for (const contact of contacts) {
      if (
        contact?.relation_status === 'blocked' &&
        Boolean(currentUserId) &&
        contact.user_id === currentUserId &&
        contact.other_id &&
        contact.other_id !== currentUserId
      ) {
        blockedIds.add(contact.other_id);
      }
    }
    this.setBlockedUserIds(blockedIds);
    return Array.from(this._blockedUserIds);
  }

  async queryContacts(): Promise<ContactResult> {
    const contactResponse = await this.post<ContactResponse>(this.baseURL + '/contacts/list', this._withProjectId({}));
    const currentUserId = this.userID || this.user?.id;
    const contactGroups = this.projectId
      ? contactResponse.project_id_user_ids[this.projectId]
      : Object.values(contactResponse.project_id_user_ids).flat();
    const userIds = contactGroups || [];

    // Fetch fresh user profiles from the server to ensure names/avatars are up-to-date.
    // The contacts API only returns user IDs, so we must resolve full profiles separately.
    // getBatchUsers() also upserts into state.users, the IndexedDB cache, and updates
    // all active channel member/watcher references via _updateMemberWatcherReferences().
    const contactUserIds = userIds
      .map((c: Contact) => (c.user_id && c.user_id !== currentUserId ? c.user_id : c.other_id))
      .filter((id): id is string => Boolean(id && id !== currentUserId));
    if (contactUserIds.length > 0) {
      try {
        await this.getBatchUsers(contactUserIds);
      } catch (err) {
        this.logger('warn', 'client:queryContacts() - failed to refresh contact user profiles', { err });
      }
    }

    const contact_users: UserResponse<ErmisChatGenerics>[] = [];
    const block_users: UserResponse<ErmisChatGenerics>[] = [];
    const selfBlockedIds = new Set<string>();

    userIds.forEach((contact: Contact) => {
      const isInitiatedBySelf = Boolean(currentUserId) && contact.user_id === currentUserId;
      const userID = isInitiatedBySelf ? contact.other_id : contact.user_id;
      if (!userID || userID === currentUserId) return;
      const state_user = this.state.users[userID];
      const user = state_user ? state_user : { id: userID };
      switch (contact.relation_status) {
        case 'blocked':
          if (isInitiatedBySelf) {
            block_users.push(user);
            selfBlockedIds.add(userID);
          }
          break;
        case 'normal':
          if (isInitiatedBySelf) {
            contact_users.push(user);
          }
          break;
        default:
      }
    });

    this.setBlockedUserIds(selfBlockedIds);

    return {
      contact_users,
      block_users,
    };
  }

  _updateProjectID(project_id: string) {
    this.projectId = project_id;
  }

  /**
   * Uploads a new avatar image for the current user.
   * The user's avatar URL is automatically updated in both the client and the local state.
   *
   * @param file - The image file to upload.
   * @returns The response containing the new avatar URL.
   */
  async uploadAvatar(file: File) {
    const response = await this.endUserApi.uploadAvatar(file);
    if (this.user) {
      this.user = { ...this.user, ...response };
      this._upsertUser(this.user);

      this.dispatchEvent({
        type: 'user.updated',
        me: this.user,
      } as unknown as Event<ErmisChatGenerics>);
    }

    return response;
  }
  async updateProfile(updates: Partial<UserResponse<ErmisChatGenerics>>) {
    const response = await this.endUserApi.updateProfile(updates);
    this.user = response;
    this._upsertUser(response);

    if (this.user) {
      this.dispatchEvent({
        type: 'user.updated',
        me: this.user,
      } as unknown as Event<ErmisChatGenerics>);
    }

    return response;
  }

  /**
   * Queries the API for a list of channels based on provided search filters and sort conditions.
   * Also hydrates these channels into the local SDK state memory.
   *
   * @param filterConditions - Specific criteria to filter channels (e.g. `{ type: 'messaging', members: { $in: ['user1'] } }`).
   * @param sort             - The sorting hierarchy applied to the channel results.
   * @param options          - Pagination and message limit parameters.
   * @param stateOptions     - Defines whether to skip state initialization or offline usage.
   * @returns                  An array of hydrated and locally manageable `Channel` objects.
   */
  private _sessionEncryptionInitialization?: {current: () => void; work: Promise<void>; retry: () => Promise<void>};

  /** Bind the existing host initialization promise; this never declares a channel Ready. */
  setSessionEncryptionInitialization(work: Promise<void>, retry: () => Promise<void>): void {
    const scope = this._captureAuthScope(), previous = this._sessionReadiness;
    let reuseInventory = false;
    try { previous?.current(); reuseInventory = !!previous; } catch { /* Retired account metadata must not seed the new session. */ }
    this._sessionEncryptionInitialization = {current: scope.assertCurrent, work, retry};
    void work.catch(() => {});
    if (reuseInventory && previous?.roots && previous.retryInventory) {
      this._sessionReadiness = undefined; this._sessionProgressSnapshot = null;
      this._prepareSessionInventory(previous.roots, previous.retryInventory);
    }
  }

  async waitForSessionEncryptionInitialization(retry = false): Promise<void> {
    if (this.encryptionManager?.initialized) return;
    const pending = this._sessionEncryptionInitialization;
    if (!pending) throw recoveryControlError('session_encryption_not_ready');
    pending.current();
    if (retry) {
      try { await pending.work; } catch { pending.current(); pending.work = pending.retry(); }
    }
    await pending.work; pending.current();
  }

  /** @internal Existing metadata persistence only; never waits for native readiness. */
  async _waitForSessionInventory(): Promise<void> {
    const owner = this._sessionReadiness;
    if (!owner) return;
    await owner.work;
    owner.current();
    if (owner.progress.snapshot().phase === 'inventory') throw recoveryControlError('session_inventory_unavailable');
  }

  /** Current authorized inventory, distinct from hydrated/cached channel objects. */
  _sessionE2eeInventoryScopes(): Set<string> | undefined {
    const owner = this._sessionReadiness;
    if (!owner) return;
    owner.current(); return owner.progress.encryptedScopes;
  }

  private _prioritizeChannelReadinessRetryTimer?: ReturnType<typeof setTimeout>;

  /** Explicit navigation demand. UI render/cell/preview code never calls this. */
  prioritizeChannelReadiness(cid: string): void {
    const scope = this._captureAuthScope();
    const initialIndex = sessionChannelIndex(this.activeChannels);
    const immediateTarget = sessionApplicationInventory([cid], initialIndex, this.userID || '', false).get(cid)
      || (this.activeChannels?.[cid]?.data?.e2ee_group_id as string | undefined)
      || (this.activeChannels?.[cid]?.data?.parent_cid as string | undefined)
      || cid;
    this.encryptionManager?.setActivePriorityScope?.(immediateTarget);
    if (this._prioritizeChannelReadinessRetryTimer) {
      clearTimeout(this._prioritizeChannelReadinessRetryTimer);
      this._prioritizeChannelReadinessRetryTimer = undefined;
    }
    const runAttempt = async (allowRetry: boolean): Promise<void> => {
      await this.waitForSessionEncryptionInitialization();
      scope.assertCurrent();
      const index = sessionChannelIndex(this.activeChannels);
      const target = sessionApplicationInventory([cid], index, this.userID || '', false).get(cid);
      if (!target) return;
      this.encryptionManager?.setActivePriorityScope?.(target);
      const split = target.indexOf(':');
      const result = await this.encryptionManager?.ensureChannelReady(
        target.slice(0, split),
        target.slice(split + 1),
        target,
        { source: 'open' },
      );
      scope.assertCurrent();
      if (result && result.status !== 'ready') {
        const terminal = [
          'manual_intervention_required',
          'client_upgrade_required',
          'mls_group_removed',
          'authorization_failed',
          'not_authorized',
          'storage_corruption',
        ].includes(result.error || '');
        const stillActive =
          (this.encryptionManager as any)?.getActivePriorityScope?.() === target;
        if (allowRetry && !terminal && stillActive) {
          this._prioritizeChannelReadinessRetryTimer = setTimeout(() => {
            this._prioritizeChannelReadinessRetryTimer = undefined;
            void runAttempt(false).catch(() => {
              try {
                scope.assertCurrent();
                this.dispatchEvent({ type: 'e2ee.recovery_presentation_changed', cid: target } as any);
              } catch { /* Retired auth scope. */ }
            });
          }, 400);
          (this._prioritizeChannelReadinessRetryTimer as any).unref?.();
        } else {
          this.dispatchEvent({ type: 'e2ee.recovery_presentation_changed', cid: target } as any);
        }
      }
    };
    void runAttempt(true).catch((err) => {
      try {
        scope.assertCurrent();
      } catch {
        return;
      }
      const code = (err as { code?: string } | null)?.code || '';
      const isTransient =
        code === 'recovery_scope_changed' ||
        code === 'provider_mutation_busy' ||
        code === 'provider_checkpoint_conflict';
      const activeScope = (this.encryptionManager as any)?.getActivePriorityScope?.();
      if (isTransient && activeScope === immediateTarget) {
        this._prioritizeChannelReadinessRetryTimer = setTimeout(() => {
          this._prioritizeChannelReadinessRetryTimer = undefined;
          void runAttempt(false).catch(() => {
            try {
              scope.assertCurrent();
              this.dispatchEvent({ type: 'e2ee.recovery_presentation_changed', cid: immediateTarget } as any);
            } catch { /* Retired auth scope. */ }
          });
        }, 400);
        (this._prioritizeChannelReadinessRetryTimer as any).unref?.();
        return;
      }
      this.dispatchEvent({ type: 'e2ee.recovery_presentation_changed', cid: immediateTarget } as any);
    });
  }

  private _progressSerial = 0;
  private _progressCycle: {id: string; jobs: number; failed: boolean; phase: string; retry?: () => unknown} | null = null;
  private _progressJobs = new Map<string, {cycle: string; phase: string}>();
  private _sessionProgressSnapshot: any = null;
  private _historyProgress: { cycle_id: string; history_cid: string; phase: 'restoring_page'; status: 'running' } | null = null;
  private _presentedHistoryCids = new Set<string>();
  private _dismissedSessionProgress?: string;
  private _sessionReadiness?: {current: () => void; progress: SessionReadinessProgress;
    bootstrapResolved?: boolean; quietBootstrap?: boolean;
    roots?: Promise<Channel<ErmisChatGenerics>[]>; work?: Promise<void>; retryInventory?: () => void;
    next?: {roots: Promise<Channel<ErmisChatGenerics>[]>; retry: () => void}};

  /** Replay the one session presentation when its host mounts after startup. */
  getSessionSyncProgress() {
    try { this._sessionReadiness?.current(); } catch { return null; }
    return this._sessionProgressSnapshot?.cycle_id === this._dismissedSessionProgress ? null : this._sessionProgressSnapshot;
  }

  /** Cached readiness for an authorized encrypted conversation, independent of popup dismissal. */
  getChannelSessionReadiness(cid: string): SessionScopeResult | undefined {
    const owner = this._sessionReadiness;
    try { owner?.current(); } catch { return undefined; }
    return owner?.progress.resultFor(cid);
  }

  getSingleBlockedEncryptedChannel(): Channel<ErmisChatGenerics> | undefined {
    const owner = this._sessionReadiness;
    try { owner?.current(); } catch { return undefined; }
    const scope = owner?.progress.singleBlockedEncryptedScope();
    return scope ? this.activeChannels[scope] : undefined;
  }
  isSessionSyncProgressDismissed(cycle: string): boolean { return this._dismissedSessionProgress === cycle; }
  dismissSessionSyncProgress(cycle: string): void {
    if (this._sessionProgressSnapshot?.cycle_id === cycle) this._dismissedSessionProgress = cycle;
  }

  private _sessionReadinessOwner() {
    if (this._sessionReadiness) {
      try { this._sessionReadiness.current(); return this._sessionReadiness; }
      catch { this._sessionReadiness = undefined; }
    }
    const scope = this._captureAuthScope(), initialization = this._sessionEncryptionInitialization;
    const current = () => { scope.assertCurrent(); if (this._sessionEncryptionInitialization !== initialization) throw recoveryControlError('recovery_scope_changed'); };
    const value: NonNullable<ErmisChat<ErmisChatGenerics>['_sessionReadiness']> = {current, bootstrapResolved: !(this.messageStorage || this.encryptionManager?.storage)?.loadChannelMetadata,
      progress: new SessionReadinessProgress(scope => {
        this._publishSessionProgress();
        if (scope && !scope.startsWith(STANDARD_CHANNEL_SCOPE)) {
          this.dispatchEvent({type: 'e2ee.recovery_presentation_changed', cid: scope} as any);
        }
      })};
    this._sessionReadiness = value; return value;
  }

  private _publishSessionProgress() {
    let readiness = this._sessionReadiness;
    try { readiness?.current(); } catch { readiness = undefined; this._sessionReadiness = undefined; }
    const history = [...this._progressJobs.values()].some(job => job.phase === 'restoring_page');
    const cycle = this._progressCycle;
    const value = this._historyProgress ?? (readiness && !history ? readiness.progress.snapshot() : cycle ? {
      cycle_id: cycle.id, phase: history ? 'restoring_page' : cycle.jobs && cycle.phase === 'restoring_page' ? 'syncing' : cycle.phase,
      status: cycle.jobs ? 'running' : cycle.failed ? 'partial' : 'done', retry: cycle.retry,
    } : null);
    const quietCompletedUnpresented = readiness?.quietBootstrap && value?.status === 'done' &&
      this._sessionProgressSnapshot?.cycle_id !== value.cycle_id;
    if (!value || (!this._historyProgress && readiness && !history && (!readiness.bootstrapResolved || quietCompletedUnpresented))) {
      const wasVisible = this._sessionProgressSnapshot !== null;
      this._sessionProgressSnapshot = null;
      if (wasVisible) this.dispatchEvent({type: 'e2ee.session_progress', status: 'idle'} as any);
      return;
    }
    const previous = this._sessionProgressSnapshot;
    this._sessionProgressSnapshot = value;
    if (value.cycle_id !== this._dismissedSessionProgress) {
      this.dispatchEvent({type: 'e2ee.session_progress', ...value} as any);
    } else if (previous?.cycle_id !== value.cycle_id) {
      this.dispatchEvent({type: 'e2ee.session_progress', status: 'idle'} as any);
    }
  }

  /** Restored login work is not a new native Ready observation. */
  _restoreSessionBootstrapMilestones(scopes: Iterable<string>) {
    const owner = this._sessionReadiness; if (!owner) return;
    owner.current();
    for (const scope of scopes) owner.progress.record(scope, 'ready');
    owner.quietBootstrap = owner.progress.snapshot().status === 'done';
    owner.bootstrapResolved = true;
    this._publishSessionProgress();
  }

  /** Session catch-up starts after serial preparation; point opens never call this. */
  _startSessionReadinessSync(): void {
    const owner = this._sessionReadiness; if (!owner) return;
    try { owner.current(); } catch { return; }
    owner.progress.startReadiness();
  }

  /** Called only by the existing manager after its durable Ready guard, never by jobs/UI. */
  _recordSessionReadiness(cid: string, result: SessionScopeResult, invalidateReady = false) {
    const value = this._sessionReadiness; if (!value) return;
    try { value.current(); } catch { return; }
    value.bootstrapResolved = true;
    value.progress.record(cid, result, invalidateReady);
  }

  _includeSessionReadiness(cid: string, scope: string, initialResult?: SessionScopeResult): void {
    const value = this._sessionReadiness; if (!value) return;
    try { value.current(); } catch { return; }
    value.progress.include(cid, scope, initialResult);
  }

  _excludeSessionReadiness(cid: string, scope = false): void {
    const value = this._sessionReadiness; if (!value) return;
    try { value.current(); } catch { return; }
    if (scope) value.progress.excludeScope(cid); else value.progress.exclude(cid);
  }

  /** Membership/deletion revisions may inspect metadata once; Ready callbacks remain O(1). */
  private _reviseSessionReadinessForEvent(event: Event<ErmisChatGenerics>): void {
    const owner = this._sessionReadiness, cid = event.cid;
    if (!owner || !cid) return;
    try { owner.current(); } catch { return; }
    const selfMember = (event.member?.user_id || event.member?.user?.id || event.user?.id) === this.userID;
    if ((event.type === 'member.removed' || event.type === 'member.updated') && !selfMember) return;
    const scope = owner.progress.scopeFor(cid);
    const removed = ['channel.deleted','notification.channel_deleted','channel.topic.closed'].includes(event.type) ||
      event.type === 'member.removed' || event.type === 'member.updated' &&
        (!['owner','moder','member'].includes(event.member?.channel_role || '') || event.member?.banned || event.member?.blocked);
    if (removed) {
      // An inherited route loses its parent's right; gated independent scopes keep
      // their own policy unless the server explicitly removes their application CID.
      const ids = new Set<string>([cid, ...(event.topic_cids || [])]);
      const index = sessionChannelIndex(this.activeChannels);
      for (const [child, channel] of index) {
        const data = channel.data || channel.channel || channel;
        if (data.parent_cid === cid && data.gate !== true && (data.e2ee_group_id || data.mls_cid || cid) === cid) ids.add(child);
      }
      for (const id of ids) {
        const previous = owner.progress.scopeFor(id);
        owner.progress.exclude(id);
        if (previous) owner.progress.record(previous, 'pending', true);
      }
      return;
    }
    if (!scope) return;
    if (scope.startsWith(STANDARD_CHANNEL_SCOPE)) {
      const channel = this.activeChannels[cid];
      owner.progress.record(scope, standardMessagingReady(channel, this.userID || '') ? 'ready' : 'blocked');
    }
  }

  _beginHistoryProgress(cid: string): string | undefined {
    if (this._presentedHistoryCids.has(cid)) return;
    this._presentedHistoryCids.add(cid);
    const ticket = `history-page-${++this._progressSerial}`;
    this._historyProgress = { cycle_id: ticket, history_cid: cid, phase: 'restoring_page', status: 'running' };
    this._publishSessionProgress();
    return ticket;
  }

  _finishHistoryProgress(ticket: string): void {
    if (this._historyProgress?.cycle_id !== ticket) return;
    this._historyProgress = null;
    this._publishSessionProgress();
  }

  _beginSessionProgress(phase: string): string {
    if (!this._progressCycle || this._progressCycle.jobs === 0) this._progressCycle = {
      id: `secure-session-${++this._progressSerial}`, jobs: 0, failed: false, phase,
    };
    const cycle = this._progressCycle, ticket = `${cycle.id}-job-${++this._progressSerial}`;
    cycle.jobs++; cycle.phase = phase; this._progressJobs.set(ticket, {cycle: cycle.id, phase});
    this._publishSessionProgress(); return ticket;
  }
  _finishSessionProgress(ticket: string, failed: boolean, retry?: () => unknown): void {
    const cycle = this._progressCycle, job = this._progressJobs.get(ticket);
    if (!cycle || !job || cycle.id !== job.cycle) return;
    this._progressJobs.delete(ticket); cycle.jobs--; cycle.failed ||= failed;
    if (retry) cycle.retry = retry;
    this._publishSessionProgress();
  }

  private _startupMetadata = new Map<string, {
    current: () => void;
    promise: Promise<Channel<ErmisChatGenerics>[]>;
    pending: boolean;
    refresh: boolean;
  }>();

  /** Share the baseline list snapshot with one preview for its last-message clock. */
  loadChannelMetadata(
    filter: ChannelFilters,
    sort: ChannelSort = [],
    stateOptions: ChannelStateOptions = {},
    options: { refresh?: boolean; sessionReadiness?: boolean } = {},
  ) {
    const auth = this._captureAuthScope(), user = this.userID, backend = this.baseURL, project = this.projectId;
    const current = () => {
      auth.assertCurrent();
      if (this.userID !== user || this.baseURL !== backend || this.projectId !== project) {
        throw recoveryControlError('recovery_scope_changed');
      }
    };
    const prepare = (promise: Promise<Channel<ErmisChatGenerics>[]>) => {
      if (options.sessionReadiness) this._prepareSessionInventory(promise,
        () => { void this.loadChannelMetadata(filter, sort, stateOptions, {refresh: true, sessionReadiness: true}).catch(() => {}); });
      return promise;
    };
    const key = JSON.stringify([filter, sort, stateOptions]);
    let held = this._startupMetadata.get(key);
    if (held) {
      try { held.current(); }
      catch { this._startupMetadata.delete(key); held = undefined; }
    }
    const refresh = options.refresh === true;
    if (held && (!refresh || (held.refresh && held.pending))) return prepare(held.promise);
    const previous = refresh && held?.pending ? held.promise : undefined;
    const promise = (async () => {
      // Do not let queryChannels' in-flight sharing turn a refresh into the older startup read.
      if (previous) {
        try { await previous; } catch { current(); }
      }
      current();
      // Baseline Bellboy derives last_message_at from the returned preview.
      // Zero previews cannot refresh recency after offline time. This reads one
      // envelope per channel, without scheduling archive/history restoration.
      const listSort: ChannelSort = sort.length ? sort : [{ field: 'last_message_at', direction: -1 }];
      return this.queryChannels(filter, listSort, { message_limit: 1 }, stateOptions);
    })().then(value => { current(); return value; })
      .catch(error => {
        if (this._startupMetadata.get(key)?.promise === promise) this._startupMetadata.delete(key);
        throw error;
      }).finally(() => {
        const entry = this._startupMetadata.get(key);
        if (entry?.promise === promise) entry.pending = false;
      });
    this._startupMetadata.set(key, { current, promise, pending: true, refresh });
    return prepare(promise);
  }

  private _prepareSessionInventory(roots: Promise<Channel<ErmisChatGenerics>[]>, retryInventory: () => void): void {
    const owner = this._sessionReadinessOwner();
    if (owner.roots === roots) return;
    const ticket = owner.progress.begin();
    if (ticket === undefined) { owner.next = {roots, retry: retryInventory}; return; }
    owner.roots = roots; owner.retryInventory = retryInventory;
    const work = async () => {
      const checkpointStorage = this.messageStorage || this.encryptionManager?.storage;
      if (checkpointStorage?.loadChannelMetadata && !owner.bootstrapResolved) {
        const hint = await checkpointStorage.loadChannelMetadata(JSON.stringify(['bootstrap-hint:v1', this.baseURL, this.projectId || '', this.userID]));
        owner.current(); owner.bootstrapResolved = !hint; owner.quietBootstrap = Boolean(hint); this._publishSessionProgress();
      }
      const rootRows = await roots; owner.current();
      const topics: Channel<ErmisChatGenerics>[] = [], topicCids = new Set<string>(), size = 100;
      // The root snapshot is already complete and visible. Enumerate own-scope topics
      // independently, without mutating the list's pagination or restoring history.
      for (let offset = 0; ; offset += size) {
        const page = await this._queryChannelsInternal({type: ['topic'], roles: ['owner','moder','member'],
          banned: false, blocked: false, include_parent: true, limit: size, offset} as ChannelFilters,
          [], {message_limit: 0}, {}, true);
        owner.current();
        const count = (page as any)._inventoryPageSize ?? page.length;
        if (count > size) throw recoveryControlError('session_inventory_invalid');
        for (const cid of (page as any)._inventoryCids || page.map(channel => channel.cid)) topicCids.add(cid);
        topics.push(...page); if (count < size) break;
      }
      const candidates = new Set<string>();
      const visit = (channel: any) => {
        const cid = channel?.cid || channel?.channel?.cid; if (typeof cid === 'string') candidates.add(cid);
        for (const topic of channel?.state?.topics || channel?.topics || []) visit(topic);
      };
      rootRows.forEach(visit); topics.forEach(visit); topicCids.forEach(cid => candidates.add(cid));
      const inventory = sessionApplicationInventory([...candidates], sessionChannelIndex(this.activeChannels), this.userID || '', true);
      owner.current();
      const storage = this.messageStorage || this.encryptionManager?.storage;
      const index = sessionChannelIndex(this.activeChannels);
      const snapshot = [...candidates].flatMap(cid => {
        const channel = index.get(cid); if (!channel) return [];
        return [{channel: channel.data || channel.channel || channel, membership: channel.state?.membership || channel.membership}];
      });
      await storage?.saveChannelMetadata?.(JSON.stringify([this.baseURL,this.projectId || '',this.userID]), snapshot, owner.current);
      owner.current();
      const standard = () => {
        const latest = sessionChannelIndex(this.activeChannels);
        const current = sessionApplicationInventory([...inventory.keys()], latest, this.userID || '', true);
        for (const [cid, scope] of inventory) {
          if (!current.has(cid)) { inventory.delete(cid); owner.progress.exclude(cid); continue; }
          if (scope.startsWith(STANDARD_CHANNEL_SCOPE)) owner.progress.record(scope,
            current.get(cid) === scope && standardMessagingReady(latest.get(cid), this.userID || '') ? 'ready' : 'blocked');
        }
      };
      const resume = (explicit = false) => {
        try { owner.current(); } catch { return; }
        standard();
        const scopes = (explicit ? owner.progress.incomplete : owner.progress.unstarted).filter(cid => !cid.startsWith(STANDARD_CHANNEL_SCOPE));
        for (const cid of scopes) owner.progress.record(cid, 'pending');
        if (!scopes.length) {
          owner.bootstrapResolved = true; this._publishSessionProgress();
          owner.progress.installRetry(() => resume(true)); return;
        }
        void this.waitForSessionEncryptionInitialization(explicit).then(async () => {
          owner.current();
          await this._waitForHydratedColdStartSync(); owner.current();
          const manager = this.encryptionManager;
          if (!manager?.initialized) throw recoveryControlError('session_encryption_not_ready');
          const remaining = (explicit ? owner.progress.incomplete : owner.progress.unstarted)
            .filter(cid => !cid.startsWith(STANDARD_CHANNEL_SCOPE));
          if (!remaining.length) return;
          // The existing sync owner now prepares joins and then batches transport.
          // A late metadata tail must use that same owner, never the old point loop.
          const joinedInFlightSync = Boolean(
            manager.isSyncing?.() || (manager as any).hasSyncWorkInFlight?.(),
          );
          await manager.sync();
          if (manager.isSyncing?.()) {
            await manager.waitForSync?.();
          }
          owner.current();
          const hasUncoveredPending =
            typeof (manager as any).didLastSyncCoverScope === 'function' &&
            scopes.some(cid => owner.progress.isPending(cid) && !(manager as any).didLastSyncCoverScope(cid));
          if ((joinedInFlightSync || hasUncoveredPending) && scopes.some(cid => owner.progress.isPending(cid))) {
            await manager.sync();
            if (manager.isSyncing?.()) {
              await manager.waitForSync?.();
            }
          }
        })
          .then(() => {
            owner.current();
            // A finished job with no guarded readiness transition is partial, never Ready.
            for (const cid of scopes) if (owner.progress.isPending(cid)) owner.progress.record(cid, 'blocked');
            owner.progress.installRetry(() => resume(true));
          }).catch(() => {
            try { owner.current(); } catch { return; }
            for (const cid of scopes) if (owner.progress.isPending(cid)) owner.progress.record(cid, 'failed');
            owner.progress.installRetry(() => resume(true));
          });
      };
      standard();
      owner.progress.finish(ticket, inventory, () => resume(true));
      if (owner.progress.snapshot().status === 'done') {
        await storage?.saveChannelMetadata?.(JSON.stringify(['bootstrap-hint:v1', this.baseURL, this.projectId || '', this.userID]), true, owner.current);
        owner.current();
      }
      resume();
    };
    const pending = work().catch(() => {
      try { owner.current(); } catch { return; }
      owner.bootstrapResolved = true;
      owner.progress.fail(ticket, retryInventory);
    }).finally(() => {
      if (owner.work !== pending) return;
      owner.work = undefined;
      const next = owner.next; owner.next = undefined;
      if (next) { try { owner.current(); } catch { return; } this._prepareSessionInventory(next.roots, next.retry); }
    });
    owner.work = pending; void pending;
  }

  private _metadataQueries = new Map<string, {current: () => void; promise: Promise<Channel<ErmisChatGenerics>[]>}>();

  async queryChannels(
    filterConditions: ChannelFilters,
    sort: ChannelSort = [],
    options: {message_limit?: number} = {},
    stateOptions: ChannelStateOptions = {},
  ) {
    if (options.message_limit !== 0) return this._queryChannelsInternal(filterConditions,sort,options,stateOptions);
    const auth=this._captureAuthScope(), user=this.userID, backend=this.baseURL, project=this.projectId;
    const current=()=>{auth.assertCurrent();if(this.userID!==user || this.baseURL!==backend || this.projectId!==project)throw recoveryControlError('recovery_scope_changed');};
    const key=JSON.stringify([filterConditions,sort,options,stateOptions]);
    const held=this._metadataQueries.get(key);
    if (held) { try {held.current();return held.promise;} catch {this._metadataQueries.delete(key);} }
    const promise=this._queryChannelsInternal(filterConditions,sort,options,stateOptions).then(value=>{current();return value;})
      .finally(()=>{if(this._metadataQueries.get(key)?.promise===promise)this._metadataQueries.delete(key);});
    this._metadataQueries.set(key,{current,promise});return promise;
  }

  private async _queryChannelsInternal(
    filterConditions: ChannelFilters,
    sort: ChannelSort = [],
    options: { message_limit?: number } = {},
    stateOptions: ChannelStateOptions = {},
    inventory = false,
  ) {
    const authOwner=this._captureAuthScope(), ownerUser=this.userID, ownerBackend=this.baseURL, ownerProject=this.projectId;
    const assertQueryOwner=()=>{authOwner.assertCurrent();if(this.userID!==ownerUser||this.baseURL!==ownerBackend||this.projectId!==ownerProject)throw recoveryControlError('recovery_scope_changed');};
    // Make sure we wait for the connect promise if there is a pending one
    await this.wsPromise; assertQueryOwner();

    const memberships = inventory ? new Map(Object.entries(this.activeChannels).map(([cid, channel]) =>
      [cid, {channel, membership: channel.state.membership}])) : undefined;
    // Return a list of channels
    const payload = {
      filter_conditions: this._withProjectId({ ...filterConditions }),
      sort,
      ...options,
    };

    // A received status line is not a complete channel snapshot. Bound the
    // whole read, including an incomplete body, so the existing list error /
    // explicit retry UI can retire loading without hydrating partial data.
    const configuredTimeouts = [this.options.timeout, this.options.axiosRequestConfig?.timeout]
      .filter((timeout): timeout is number => typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0);
    const timeout = Math.min(5000, ...configuredTimeouts);
    const queryUnavailableSnapshots = new Map(Object.entries(this.activeChannels).map(([cid, channel]) =>
      [cid, channel.state.captureQueryUnavailableMessageSeqs()] as const,
    ));
    const data = await this.post<QueryChannelsAPIResponse<ErmisChatGenerics>>(
      this.baseURL + '/channels', payload, undefined, {timeout},
    );
    assertQueryOwner();

    if (!Array.isArray(data.channels) || data.channels.some(row => !row?.channel?.cid || !row.channel.type || !row.channel.id)) {
      throw recoveryControlError('session_inventory_invalid');
    }
    const wireCids = data.channels.map(row => row.channel.cid), wireCount = data.channels.length;
    inheritTopicMemberCapabilities(data.channels, this.activeChannels);
    if (memberships) data.channels = data.channels.filter(row => {
      const cid = row.channel.cid!, previous = memberships.get(cid), channel = this.activeChannels[cid];
      return previous ? previous.channel === channel && previous.membership === channel.state.membership : !channel;
    });
    if (!inventory && (options.message_limit === 0 || options.message_limit === 1)) {
      const storage=this.encryptionManager?.storage || this.messageStorage;
      const auth=this._captureAuthScope(), user=this.userID, backend=this.baseURL, project=this.projectId;
      const current=()=>{auth.assertCurrent();if(this.userID!==user || this.baseURL!==backend || this.projectId!==project)throw recoveryControlError('recovery_scope_changed');};
      const metadata=(item: any): any=>({channel:item.channel,membership:item.membership,read:item.read,
        watchers:item.watchers,is_pinned:item.is_pinned,channel_cleared_at:item.channel_cleared_at,
        topics:item.topics?.map(metadata)});
      await storage?.saveChannelMetadata?.(JSON.stringify([backend,project||'',user]),data.channels.map(metadata),current);
      current();
    }

    const snapshotMembers: any[] = [];
    const collectMembers = (row: any) => {
      snapshotMembers.push(...(row.channel.members || []));
      (row.topics || []).forEach(collectMembers);
    };
    data.channels.forEach(collectMembers);
    const completeProfiles = snapshotMembers.map(member => member.user).filter(user =>
      user?.id && typeof user.name === 'string' && user.name.trim() && user.name !== user.id &&
      (!this.state.users[user.id]?.name || this.state.users[user.id].name === user.id));
    if (completeProfiles.length) { assertQueryOwner(); this._upsertUsers(completeProfiles, {persist:false,updateReferences:false}); }
    if (!inventory && !filterConditions.parent_cid) {
      await ensureMembersUserInfoLoaded(this as any, snapshotMembers); assertQueryOwner();
    }
    const membersInfo = Object.values(this.state.users);
    const memberLookup = new Map(membersInfo.map(user => [user.id, user]));
    data.channels.forEach((c) => {
      c.channel.members = enrichWithUserInfo(c.channel.members, membersInfo, memberLookup);
      c.messages = enrichWithUserInfo(c.messages, membersInfo, memberLookup);
      c.read = enrichWithUserInfo(c.read || [], membersInfo, memberLookup);
      c.channel.name =
        c.channel.type === 'messaging' ? getDirectChannelName(c.channel.members, this.userID || '') : c.channel.name;
      c.channel.image =
        c.channel.type === 'messaging' ? getDirectChannelImage(c.channel.members, this.userID || '') : c.channel.image;

      if (c.channel.type === 'team' && Array.isArray(c.topics)) {

      }

      if (c.pinned_messages) {
        c.pinned_messages = enrichWithUserInfo(c.pinned_messages || [], membersInfo, memberLookup);
      }
    });

    // Ensure all channels are instantiated in activeChannels first.
    // This allows restoreSyncState() to populate lastMsgSeqBeforeChatDeleted
    // BEFORE hydrateChannels() runs _initializeState() and addMessagesSorted().
    data.channels.forEach((channelState) => {
      this.channel(channelState.channel.type, channelState.channel.id);
      this.encryptionManager?.observeChannelE2ee?.(channelState.channel.e2ee,true);
    });

    // Restore sync states from IndexedDB into the newly instantiated channels
    // so that lastMsgSeqBeforeChatDeleted is available for filtering messages below.
    await this.restoreSyncState(); assertQueryOwner();

    // A query snapshot can carry a newer clear-history boundary than IndexedDB.
    // Apply it and finish deleting stale local messages before hydration/events.
    const applyHistoryBoundary = async (channelState: ChannelAPIResponse<ErmisChatGenerics>): Promise<void> => {
      assertQueryOwner();
      const channel = this.channel(channelState.channel.type, channelState.channel.id);
      await channel._applyQueryHistoryBoundary(channelState, true, queryUnavailableSnapshots.get(channel.cid));
      await Promise.all((channelState.topics || []).map(applyHistoryBoundary));
    };
    await Promise.all(data.channels.map(applyHistoryBoundary)); assertQueryOwner();

    // Hydrate E2EE messages from local cache BEFORE initializing state.
    // Without this, encrypted API messages overwrite decrypted local messages,
    // causing the UI to show "encrypted message" until the user switches channels.
    const e2eeStorage = this.encryptionManager?.storage || this.messageStorage;
    if (e2eeStorage) {
      await Promise.all(
        data.channels.map(async (channelState) => {
          const isE2ee = (channelState.channel as any)?.mls_enabled === true;
          if (!isE2ee || !channelState.messages?.length) return;

          // Get or create the channel instance (reused by hydrateChannels below)
          const ch = this.channel(channelState.channel.type, channelState.channel.id);
          const hydrated = await ch._hydrateE2eeMessagesFromLocalCacheWithMeta(
            channelState.messages,
            channelState.channel,
            options.message_limit !== 0 && options.message_limit !== 1,
          );
          channelState.messages = hydrated.messages;
          if (hydrated.pendingCount > 0) {
            (channelState as any)._e2eePendingHidden = true;
          }
          if (channelState.pinned_messages?.length) {
            channelState.pinned_messages = await ch._hydrateE2eeMessagesFromLocalCache(
              channelState.pinned_messages,
              channelState.channel,
              options.message_limit !== 0 && options.message_limit !== 1,
            );
          }
        }),
      );
    }

    assertQueryOwner();
    const { channels, userIds } = this.hydrateChannels(data.channels, stateOptions);
    this._syncBlockedUsersFromChannels(channels);
    //   await this.getBatchUsers(userIds);
    // }

    await this._persistSyncState(); assertQueryOwner();

    // Establish the Client-owned cold-start promise before notifying UI
    // listeners. A synchronous channels.queried listener may open a channel,
    // but its readiness path must join this run instead of racing it.
    this._scheduleHydratedColdStartSync();
    this.dispatchEvent({
      type: 'channels.queried',
    } as unknown as Event<ErmisChatGenerics>);

    if (inventory) {
      Object.defineProperty(channels, '_inventoryPageSize', {value: wireCount});
      Object.defineProperty(channels, '_inventoryCids', {value: wireCids});
    }
    return channels;
  }

  /** Capture the host session plus the manager's signer/adapter/transport/artifact identity. */
  private _captureHostSyncScope() {
    const epoch = this._hostSyncScopeEpoch, manager = this.encryptionManager;
    const captured = [this.userID, this.deviceId, this.messageStorage, this.activeChannels, manager, manager?.initialized];
    const managerGuard = manager?.captureHostSyncScope?.();
    const isCurrent = () => {
      const current = [this.userID, this.deviceId, this.messageStorage, this.activeChannels, this.encryptionManager, manager?.initialized];
      if (epoch !== this._hostSyncScopeEpoch || captured.some((value, index) => value !== current[index])) return false;
      try { managerGuard?.(); } catch { return false; }
      return true;
    };
    const assertCurrent = () => { if (!isCurrent()) throw recoveryControlError('recovery_scope_changed'); };
    return {isCurrent, assertCurrent, manager};
  }

  /** @internal Schedule one cold-start sync for this captured hydrated session. */
  _scheduleHydratedColdStartSync = (): void => {
    const scope = this._captureHostSyncScope();
    scope.manager?.handleChannelsHydrated?.();
    // Restoring a pending intent creates a presentation-only Channel before
    // queryChannels hydrates its membership and MLS metadata. It must not
    // consume the cold-start run with an empty set of encryption scopes.
    const hasHydratedChannel = Object.values(this.activeChannels).some((channel) => channel.initialized);
    if (!scope.isCurrent() || !hasHydratedChannel || !scope.manager?.initialized) return;
    // A replacement session must not join or inherit the old ready/retryable state.
    if (this._coldStartScopeIsCurrent && !this._coldStartScopeIsCurrent()) {
      this._coldStartSyncState = 'waiting_for_channels';
      this._coldStartSyncPromise = null;
    }
    if (this._coldStartSyncState !== 'waiting_for_channels') return;
    this._coldStartSyncState = 'running';
    this._coldStartScopeIsCurrent = scope.isCurrent;
    const coldStartSync = Promise.resolve()
      .then(async () => { scope.assertCurrent(); await this._sessionReadiness?.work; scope.assertCurrent(); })
      .then(() => { scope.assertCurrent(); return this.restoreSyncState({strict: true}); })
      .then(() => { scope.assertCurrent(); return this.performSync(true); })
      .then(() => { scope.assertCurrent(); this._coldStartSyncState = 'ready'; })
      .catch((error: unknown) => {
        if (!scope.isCurrent() || this._coldStartSyncPromise !== coldStartSync) return;
        this._coldStartSyncState = 'retryable';
        this.logger('warn', 'client:coldStartSync - MLS startup sync failed', {err: error, tags: ['sync', 'e2ee']});
      });
    this._coldStartSyncPromise = coldStartSync;
    void coldStartSync.finally(() => {
      if (this._coldStartSyncPromise === coldStartSync) this._coldStartSyncPromise = null;
    });
  };

  /** @internal Await this session's already-running cold start without scheduling another sync. */
  _waitForHydratedColdStartSync = (): Promise<void> => {
    return this._getPendingHydratedColdStartSync() || Promise.resolve();
  };

  /** @internal Foreground scope demand may finish before independent cold-start work. */
  _getPendingHydratedColdStartSync = (): Promise<void> | null =>
    this._coldStartSyncState === 'running' && this._coldStartSyncPromise && this._coldStartScopeIsCurrent?.()
      ? this._coldStartSyncPromise : null;

  hydrateChannels(
    channelsFromApi: ChannelAPIResponse<ErmisChatGenerics>[] = [],
    stateOptions: ChannelStateOptions = {},
  ) {
    const { skipInitialization, offlineMode = false } = stateOptions;
    inheritTopicMemberCapabilities(channelsFromApi, this.activeChannels);

    const channels: Channel<ErmisChatGenerics>[] = [];
    const userIds: string[] = [];
    for (const channelState of channelsFromApi) {
      const c = this.channel(channelState.channel.type, channelState.channel.id);
      c.data = { ...channelState.channel, is_pinned: channelState.is_pinned || false };
      c.offlineMode = offlineMode;
      c.initialized = !offlineMode;

      const hasHiddenPendingE2ee = Boolean((channelState as any)._e2eePendingHidden);
      if (skipInitialization === undefined) {
        c._initializeState(channelState, 'latest', (id) => {
          if (!userIds.includes(id)) {
            userIds.push(id);
          }
        }, hasHiddenPendingE2ee);
      } else if (!skipInitialization.includes(channelState.channel.id)) {
        const preserveExistingLocalTimeline =
          hasHiddenPendingE2ee &&
          (!channelState.messages || channelState.messages.length === 0) &&
          (c.state.latestMessages?.length || 0) > 0;
        if (!preserveExistingLocalTimeline) {
          c.state.clearMessages();
        }
        c._initializeState(channelState, 'latest', (id) => {
          if (!userIds.includes(id)) {
            userIds.push(id);
          }
        }, hasHiddenPendingE2ee);
      }

      channels.push(c);
    }

    // const sortedChannels = channels.sort((a: any, b: any) => {
    //   const aTime = a.state.last_message_at
    //     ? new Date(a.state.last_message_at).getTime()
    //     : a.data.created_at
    //     ? new Date(a.data.created_at).getTime()
    //     : 0;
    //   const bTime = b.state.last_message_at
    //     ? new Date(b.state.last_message_at).getTime()
    //     : b.data.created_at
    //     ? new Date(b.data.created_at).getTime()
    //     : 0;
    //   return bTime - aTime; // Descending order
    // });

    // ensure we have the users for all the channels we just added

    return { channels, userIds };
  }

  async searchPublicChannel(search_term: string, offset = 0, limit = 25) {
    const project_id = this._requireProjectId('searchPublicChannel');

    return await this.post<APIResponse>(this.baseURL + `/channels/public/search`, {
      project_id,
      search_term,
      limit: limit,
      offset: offset,
    });
  }

  async pinChannel(channelType: string, channelId: string) {
    return await this.post<APIResponse>(this.baseURL + `/channels/${channelType}/${channelId}/pin`);
  }

  async unpinChannel(channelType: string, channelId: string) {
    return await this.post<APIResponse>(this.baseURL + `/channels/${channelType}/${channelId}/unpin`);
  }

  // ─── Event Sourcing Sync API ─────────────────────────────────────────────────

  /**
   * POST /sync — Sync events for multiple channels at once.
   * This is the primary API for offline catch-up (cold start / background→foreground).
   * @see intergration-guide.md Section 3.2
   */
  async globalSync(request: GlobalSyncRequest): Promise<GlobalSyncResponse<ErmisChatGenerics>> {
    return await this.post<GlobalSyncResponse<ErmisChatGenerics>>(this.baseURL + '/sync', request);
  }

  /**
   * Perform a full sync flow for all active channels.
   * Features:
   * - Debounce: only one sync runs at a time; concurrent calls await the same promise.
   * - Selective sync: only syncs channels that have an initialized state.
   * - Removed cursor persistence: incrementally syncs removed channels across calls.
   * - CID-missing detection: channels in cursors but absent from response are treated as removed.
   * - E2EE delegation: E2EE channels are delegated to encryptionManager if available.
   * - User info enrichment: messages from sync events are enriched with cached user data.
   * @see intergration-guide.md Section 4.1 (Cold Start) & Section 4.3 (Background→Foreground)
   */
  async performSync(force = false): Promise<void> {
    const scope = this._captureHostSyncScope();
    if (!force && this._lastSyncScopeIsCurrent?.() && this._lastSyncCompletedAt && Date.now() - this._lastSyncCompletedAt < 2500) return;
    if (this._syncInProgress && this._syncPromise && this._syncScopeIsCurrent?.()) return this._syncPromise;
    this._syncInProgress = true;
    this._syncScopeIsCurrent = scope.isCurrent;
    // Own the promise before invoking hooks: a synchronous hook may replace the session.
    let releaseUnclaimedSyncGate: (() => void) | undefined;
    let progressId:string|undefined;
    const sync = Promise.resolve().then(async () => {
      scope.assertCurrent();progressId=this._beginSessionProgress('syncing');
      if (scope.manager?.initialized) { releaseUnclaimedSyncGate = scope.manager.markSyncStart(); scope.assertCurrent(); }
      await Promise.all([
        this._performSyncInternal(scope.assertCurrent),
        Promise.resolve().then(() => { scope.assertCurrent(); return scope.manager?.initialized ? scope.manager.sync() : undefined; }),
      ]);
      scope.assertCurrent();
      // Completion belongs to the combined standard + MLS operation. Publishing
      // from the standard branch exposes stale E2EE previews and recency.
      this.dispatchEvent({type: 'sync.completed'} as Event<ErmisChatGenerics>);
      scope.assertCurrent();
      this._lastSyncCompletedAt = Date.now();
      this._lastSyncScopeIsCurrent = scope.isCurrent;
    }).then(()=>{if(progressId)this._finishSessionProgress(progressId,false);},error=>{
      // The combined owner must terminate progress for either branch's failure.
      // A retired account/connection must never publish into its replacement UI.
      if (scope.isCurrent()) this.dispatchEvent({type: 'sync.failed', error} as Event<ErmisChatGenerics>);
      if(progressId && scope.isCurrent())this._finishSessionProgress(progressId,true,()=>this.performSync(true));throw error;
    }).finally(() => {
      releaseUnclaimedSyncGate?.();
      if (this._syncPromise === sync) {
        this._syncInProgress = false;
        this._syncPromise = null;
        this._syncScopeIsCurrent = null;
      }
    });
    this._syncPromise = sync;
    return sync;
  }

  private async _clearChannelLocalStorage(cid: string, assertCurrent = this._captureHostSyncScope().assertCurrent): Promise<void> {
    assertCurrent();
    const storages = Array.from(new Set([this.messageStorage, this.encryptionManager?.storage].filter(Boolean)));
    await Promise.allSettled(
      storages.flatMap((storage: any) =>
        [storage.clearMessages?.(cid), storage.deleteSyncState?.(cid), storage.deleteChannelRepairState?.(cid)].filter(
          Boolean,
        ),
      ),
    );
  }

  private async _removeChannelLocally(
    cid: string,
    removedEvent?: { event_id?: string; channel_id?: string; channel_type?: string; removal_type?: string; removed_at?: string; group_generation?: number },
    assertCurrent = this._captureHostSyncScope().assertCurrent,
  ): Promise<void> {
    assertCurrent();
    // Global sync also carries historical removals for E2EE channels. Apply
    // the same authenticated re-add check as MLS replay before clearing any
    // messages, cursor, or hydrated channel from a newer membership.
    if (removedEvent?.removal_type !== 'channel_deleted' && this.userID &&
        this.encryptionManager?.isObsoleteMlsRemoval(cid, this.userID, removedEvent?.removed_at)) {
      // Preserve the newer membership in activeChannels, but retire any proven-older
      // pre-removal MLS group BEFORE Standard sync advances the shared removed_sync_cursor.
      if (removedEvent?.removed_at && this.encryptionManager?.initialized) {
        await this.encryptionManager.retireStaleLocalGroupFromTombstone?.({
          ...removedEvent,
          cid,
        }).catch(() => undefined);
        assertCurrent();
      }
      return;
    }
    const channel = this.activeChannels[cid];
    const [fallbackType, fallbackId] = cid.split(':');
    const channelType = removedEvent?.channel_type || channel?.type || fallbackType;
    const channelId = removedEvent?.channel_id || channel?.id || fallbackId;

    this.logger('info', `client:removeChannelLocally() - Removing channel ${cid}`, {
      tags: ['sync'],
      removal_type: removedEvent?.removal_type,
    });

    assertCurrent();
    this.state.deleteAllChannelReference(cid);
    if (channel) {
      channel.state.clearMessages();
      channel.state.resetSyncState();
      channel._disconnect();
    }
    await this._clearChannelLocalStorage(cid, assertCurrent);
    assertCurrent();
    if (this.activeChannels[cid] !== channel) throw recoveryControlError('recovery_scope_changed');
    delete this.activeChannels[cid];

    this.dispatchEvent({
      type: 'channel.deleted',
      cid,
      channel_id: channelId,
      channel_type: channelType,
    } as Event<ErmisChatGenerics>);
  }

  /**
   * Internal sync implementation. Should only be called via performSync().
   */
  private async _performSyncInternal(assertCurrent = this._captureHostSyncScope().assertCurrent): Promise<void> {
    assertCurrent();
    const cursors: Record<string, number> = {};

    // Build cursors map from active channels (skip uninitialized and E2EE channels)
    for (const [cid, channel] of Object.entries(this.activeChannels)) {
      if (!channel?.state) continue; // Skip channels without initialized state

      // Skip E2EE channels — handled separately by EncryptionManager
      if (channel.data?.mls_enabled) continue;

      if (channel.state.lastSyncedEventSeq > 0) {
        cursors[cid] = channel.state.lastSyncedEventSeq;
      }
      // NEVER use created_at timestamp as a sync cursor. Channels without seq
      // are omitted here; the active-channel query owns their initial hydration.
    }

    const totalChannels = Object.keys(cursors).length;
    if (totalChannels === 0 && !this._removedSyncCursor) return;

    this.logger('info', `client:performSync() - Syncing ${totalChannels} channels`, {
      tags: ['sync'],
    });

    // Dispatch sync start event for UI progress tracking
    this.dispatchEvent({
      type: 'sync.started',
      total_channels: totalChannels,
    } as Event<ErmisChatGenerics>);

    if (totalChannels > 0 || this._removedSyncCursor) {
      const syncRequest: GlobalSyncRequest = {
        project_id: this.projectId,
        cursors,
        limit: 100,
      };

      // Include removed cursor for incremental removed-channels sync
      if (this._removedSyncCursor) {
        syncRequest.removed_cursor = this._removedSyncCursor;
      }

      let response: GlobalSyncResponse<ErmisChatGenerics>;
      let attempt = 0;
      const maxRetries = 3;
      while (true) {
        try {
          assertCurrent();
          response = await this.globalSync(syncRequest);
          assertCurrent();
          break;
        } catch (err) {
          assertCurrent();
          attempt++;
          if (attempt > maxRetries) {
            throw err;
          }
          const delay = Math.min(1000 * Math.pow(2, attempt - 1), 10000);
          this.logger(
            'warn',
            `client:performSync() - Sync failed, retrying in ${delay}ms (attempt ${attempt}/${maxRetries})`,
            { err, tags: ['sync'] },
          );
          await new Promise((resolve) => setTimeout(resolve, delay));
          assertCurrent();
        }
      }

      // Collect user info for enrichment from all synced messages
      const users = Object.values(this.state.users);
      // Production APIs can wrap per-channel results in `channels`, while the
      // integration guide and older deployments return CIDs directly at root.
      const channelResults = response.channels ?? response;

      // Process each channel's sync result
      for (const [cid, syncResult] of Object.entries(channelResults)) {
        assertCurrent();
        if (cid === 'channels' || cid === 'removed_channels') continue;

        const typedResult = syncResult as EventSyncResponse<ErmisChatGenerics>;
        if (!Array.isArray(typedResult?.events)) {
          this.logger('warn', `client:performSync() - Invalid sync payload for ${cid}, skipping`, {
            tags: ['sync'],
          });
          continue;
        }

        const channel = this.activeChannels[cid];
        if (!channel) {
          this.logger('warn', `client:performSync() - Channel ${cid} not in activeChannels, skipping`, {
            tags: ['sync'],
          });
          continue;
        }

        // Enrich messages in sync events with user info (#7)
        if (typedResult.events && users.length > 0) {
          for (const event of typedResult.events) {
            const eventAny = event as any;
            const message = event.message || eventAny.data?.message;
            if (message) {
              const enriched = enrichWithUserInfo([message as any], users)[0];
              event.message = enriched;
              if (eventAny.data?.message) eventAny.data.message = enriched;
            }
          }
        }

        await channel.applySyncResult(typedResult);
        assertCurrent();

        // If has_more, continue syncing individually
        if (typedResult.has_more) {
          this.logger('info', `client:performSync() - Channel ${cid} has more events, syncing individually`, {
            tags: ['sync'],
          });
          await channel.syncUntilCaughtUp();
          assertCurrent();
        }
      }

      // Note: We no longer do CID-missing detection here.
      // If a channel is in cursors but omitted from the response, it simply means there are no new events.
      // Channel removals are exclusively handled via the removed_channels payload below.

      // Process removed channels (user kicked/left/removed)
      if (response.removed_channels?.events?.length) {
        for (const removedEvent of response.removed_channels.events) {
          assertCurrent();
          await this._removeChannelLocally(removedEvent.cid, removedEvent, assertCurrent);
          assertCurrent();
        }
      }

      // Persist removed cursor for next sync (#2)
      if (response.removed_channels?.next_cursor) {
        this._removedSyncCursor = response.removed_channels.next_cursor;
      }
    }

    assertCurrent();
    await this._persistSyncState(assertCurrent);
    assertCurrent();
    this.logger('info', 'client:performSync() - Standard checkpoint completed', { tags: ['sync'] });
  }

  /**
   * Save all active channels' sync state to IndexedDB.
   * Called automatically after performSync() completes.
   */
  private async _persistSyncState(assertCurrent = this._captureHostSyncScope().assertCurrent): Promise<void> {
    assertCurrent();
    const storage = this.messageStorage, removedCursor = this._removedSyncCursor;
    const records: SyncStateRecord[] = [];
    for (const [cid, channel] of Object.entries(this.activeChannels)) {
      if (!channel?.state) continue;
      // Skip channels with no sync state AND no hidden sequences to persist
      if (
        channel.state.lastSyncedEventSeq === 0 &&
        channel.state.hiddenMessageSeqs.size === 0 &&
        channel.state.hiddenEventSeqs.size === 0 &&
        !channel.state.lastMsgSeqBeforeChatDeleted
      )
        continue;
      records.push({
        version: SYNC_STATE_VERSION,
        cid,
        lastSyncedEventSeq: channel.state.lastSyncedEventSeq,
        lastSyncedAt: channel.state.lastSyncedAt,
        hiddenEventSeqs: Array.from(channel.state.hiddenEventSeqs),
        hiddenMessageSeqs: Array.from(channel.state.hiddenMessageSeqs),
        queryUnavailableMessageSeqs: Array.from(channel.state.queryUnavailableMessageSeqs?.entries() || []),
        lastMsgSeqBeforeChatDeleted: channel.state.lastMsgSeqBeforeChatDeleted,
        removedSyncCursor: this._removedSyncCursor,
        updatedAt: new Date().toISOString(),
      });
    }
    if (records.length > 0) {
      assertCurrent();
      await storage?.saveSyncStateBatch(records);
      assertCurrent();
    }
    if (removedCursor) {
      assertCurrent();
      await storage?.saveRemovedSyncCursor?.(removedCursor);
      assertCurrent();
    }
  }

  /**
   * Persist current sync state to IndexedDB immediately.
   * Call this after modifying channel state (e.g. hiddenMessageSeqs)
   * to ensure changes survive page refreshes.
   */
  async persistSyncState(): Promise<void> {
    return this._persistSyncState();
  }

  /**
   * Restore sync state from IndexedDB into active channel states.
   * Should be called after channels have been loaded (e.g., after queryChannels).
   * This enables subsequent performSync() calls to use event_seq cursors
   * instead of falling back to timestamp-based sync.
   */
  async restoreSyncState(options: {strict?: boolean} = {}): Promise<void> {
    const scope = this._captureHostSyncScope(), storage = this.messageStorage;
    try {
      const records = (await storage?.loadAllSyncStates()) || [];
      scope.assertCurrent();
      const removedCursor = await storage?.loadRemovedSyncCursor?.();
      scope.assertCurrent();
      if (removedCursor) {
        this._removedSyncCursor = removedCursor;
      }
      if (records.length === 0) return;

      this.logger('info', `client:restoreSyncState() - Restoring sync state for ${records.length} channels`, {
        tags: ['sync', 'storage'],
      });

      for (const record of records) {
        scope.assertCurrent();
        const channel = this.activeChannels[record.cid];
        if (channel?.state) {
          const isCurrentVersion = record.version === SYNC_STATE_VERSION;
          // Version 1 could persist channel.latest_event_seq from a partial
          // query and skip an event at that exact sequence. Replay once from
          // the queried message cursor; event application is idempotent.
          channel.state.lastSyncedEventSeq = isCurrentVersion ? record.lastSyncedEventSeq : 0;
          channel.state.lastSyncedAt = isCurrentVersion ? record.lastSyncedAt : null;
          channel.state.restoreHiddenSequences(record);
          channel.state.lastMsgSeqBeforeChatDeleted = record.lastMsgSeqBeforeChatDeleted;
        }
        // Restore removed cursor from the first record that has one
        if (record.removedSyncCursor && !this._removedSyncCursor) {
          this._removedSyncCursor = record.removedSyncCursor;
        }
      }
    } catch (err) {
      scope.assertCurrent();
      if (options.strict) throw err;
      this.logger('warn', 'client:restoreSyncState() - Failed to restore sync state', {
        err,
        tags: ['sync', 'storage'],
      });
    }
  }

  /**
   * Remove a channel's persisted sync state from IndexedDB.
   * Called when a channel is deleted or the user is removed.
   */
  async removeSyncState(cid: string): Promise<void> {
    await this.messageStorage?.deleteSyncState(cid);
  }

  /**
   * Creates or instantiates an interactive `Channel` object locally based on type and custom data.
   * This does NOT immediately ping the API unless `channel.watch()` or `channel.create()` is subsequently called.
   *
   * @param type   - The strict channel type descriptor (e.g., `'messaging'`, `'team'`, `'livestream'`).
   * @param custom - Initial metadata or specific members to include in the channel.
   * @returns        A newly instantiated `Channel` object.
   */
  channel(type: string, custom?: ChannelData<ErmisChatGenerics>): Channel<ErmisChatGenerics>;
  /**
   * Creates or instantiates an interactive `Channel` object locally using a specific ID.
   *
   * @param type   - The strict channel type descriptor.
   * @param id     - The unique identifer (UUID / slug) for the channel.
   * @param custom - Initial metadata or specific members to include in the channel.
   * @returns        A newly instantiated `Channel` object.
   */
  channel(type: string, id: string, custom?: ChannelData<ErmisChatGenerics>): Channel<ErmisChatGenerics>;
  channel(
    channelType: string,
    channelIDOrCustom?: string | ChannelData<ErmisChatGenerics>,
    custom?: ChannelData<ErmisChatGenerics>,
  ): Channel<ErmisChatGenerics> {
    if (!this.userID) {
      throw Error('Call connectUser before creating a channel');
    }

    if (~channelType.indexOf(':')) {
      throw Error(`Invalid channel group ${channelType}, can't contain the : character`);
    }

    let channelID: string | undefined = undefined;
    let customData = custom || ({} as ChannelData<ErmisChatGenerics>);

    if (typeof channelIDOrCustom === 'string') {
      channelID = channelIDOrCustom;
    } else if (typeof channelIDOrCustom === 'object' && channelIDOrCustom !== null) {
      customData = channelIDOrCustom as ChannelData<ErmisChatGenerics>;
    }

    return this.getChannelById(channelType, channelID, customData);
  }

  getChannelById = (channelType: string, channelID: string | undefined, custom: ChannelData<ErmisChatGenerics>) => {
    const cid = `${channelType}:${channelID || ''}`;
    if (cid in this.activeChannels && !this.activeChannels[cid].disconnected) {
      const channel = this.activeChannels[cid];
      if (Object.keys(custom).length > 0) {
        channel.data = custom;
        channel._data = custom;
      }
      return channel;
    }
    const channel = new Channel<ErmisChatGenerics>(this, channelType, channelID, custom);
    this.activeChannels[channel.cid] = channel;

    return channel;
  };

  getChannel = (channelType: string, custom: ChannelData<ErmisChatGenerics>) => {
    const uuid = randomId();
    const id = `${this._requireProjectId('getChannel')}:${uuid}`;
    // only allow 1 channel object per cid
    const cid = `${channelType}:${id}`;
    if (cid in this.activeChannels && !this.activeChannels[cid].disconnected) {
      const channel = this.activeChannels[cid];
      if (Object.keys(custom).length > 0) {
        channel.data = custom;
        channel._data = custom;
      }
      return channel;
    }
    const channel = new Channel<ErmisChatGenerics>(this, channelType, id, custom);
    this.activeChannels[channel.cid] = channel;

    return channel;
  };

  /**
   * Creates a quick channel and immediately registers it on the server.
   * Quick channels are public group channels that anyone can join without an invitation.
   * The creator is added as the first member automatically.
   *
   * @param name - An optional display name for the channel.
   * @returns A promise that resolves to the created `Channel` object.
   */
  async createQuickChannel(name?: string): Promise<Channel<ErmisChatGenerics>> {
    if (!this.userID) {
      throw Error('Call connectUser before creating a channel');
    }

    const now = new Date();
    const formattedDate = new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(now);

    const payload = {
      name: name || `Quick Channel - ${formattedDate}`,
      members: [this.userID],
      public: true,
    } as unknown as ChannelData<ErmisChatGenerics>;

    const quickChannel = this.channel('meeting', payload);
    await quickChannel.create();

    return quickChannel;
  }

  /**
   * Joins a quick channel by its ID.
   * Automatically checks whether the caller is already a member.
   * If not, it joins the channel and synchronizes state.
   *
   * @param channelId - The ID of the quick channel to join.
   * @returns A promise that resolves to the joined `Channel` object.
   */
  async joinQuickChannel(channelId: string): Promise<Channel<ErmisChatGenerics>> {
    if (!this.userID) {
      throw Error('Call connectUser before joining a channel');
    }

    const quickChannel = this.channel('meeting', channelId);
    await quickChannel.watch();

    const isMember = quickChannel.state.members && quickChannel.state.members[this.userID];

    if (!isMember) {
      await quickChannel.acceptInvite('join');
      await quickChannel.watch();
    }

    return quickChannel;
  }

  _normalizeExpiration(timeoutOrExpirationDate?: null | number | string | Date) {
    let pinExpires: null | string = null;
    if (typeof timeoutOrExpirationDate === 'number') {
      const now = new Date();
      now.setSeconds(now.getSeconds() + timeoutOrExpirationDate);
      pinExpires = now.toISOString();
    } else if (isString(timeoutOrExpirationDate)) {
      pinExpires = timeoutOrExpirationDate;
    } else if (timeoutOrExpirationDate instanceof Date) {
      pinExpires = timeoutOrExpirationDate.toISOString();
    }
    return pinExpires;
  }

  getUserAgent() {
    return (
      this.userAgent || `ermis-chat-sdk-javascript-client-${this.node ? 'node' : 'browser'}-${process.env.PKG_VERSION}`
    );
  }

  setUserAgent(userAgent: string) {
    this.userAgent = userAgent;
  }

  _enrichPublicAxiosOptions(
    options: AxiosRequestConfig & { config?: AxiosRequestConfig } = {
      params: {},
      headers: {},
      config: {},
    },
  ): AxiosRequestConfig {
    if (!options.headers?.['x-client-request-id']) {
      options.headers = {
        ...options.headers,
        'x-client-request-id': randomId(),
      };
    }
    const {
      params: axiosRequestConfigParams,
      headers: axiosRequestConfigHeaders,
      ...axiosRequestConfigRest
    } = this.options.axiosRequestConfig || {};

    const params = {
      ...options.params,
      ...(axiosRequestConfigParams || {}),
    };

    const transportOptions = Object.fromEntries(Object.entries(options).filter(([key]) =>
      !['headers', 'params', 'config'].includes(key) && !key.startsWith('__')));
    return {
      ...transportOptions,
      params,
      headers: {
        'stream-auth-type': this.getAuthType(),
        'X-Stream-Client': this.getUserAgent(),
        ...(this.deviceId ? { 'X-Device-ID': this.deviceId } : {}),
        ...options.headers,
        ...(axiosRequestConfigHeaders || {}),
        [E2EE_BYTES_HEADER]: E2EE_BYTES_WIRE_FORMAT,
      },

      ...options.config,
      ...(axiosRequestConfigRest || {}),
    };
  }

  _enrichAxiosOptions(
    options: AxiosRequestConfig & { config?: AxiosRequestConfig } = {
      params: {},
      headers: {},
      config: {},
    },
  ): AxiosRequestConfig {
    let token = this._getToken();

    if (token && !token.startsWith('Bearer ')) {
      token = `Bearer ${token}`;
    }

    const authorization = token ? { Authorization: token } : undefined;

    if (!options.headers?.['x-client-request-id']) {
      options.headers = {
        ...options.headers,
        'x-client-request-id': randomId(),
      };
    }
    const {
      params: axiosRequestConfigParams,
      headers: axiosRequestConfigHeaders,
      ...axiosRequestConfigRest
    } = this.options.axiosRequestConfig || {};

    let user_service_params = {
      ...options.params,
      ...(axiosRequestConfigParams || {}),
    };

    const transportOptions = Object.fromEntries(Object.entries(options).filter(([key]) =>
      !['headers', 'params', 'config'].includes(key) && !key.startsWith('__')));
    return {
      ...transportOptions,
      params: user_service_params,
      headers: {
        ...authorization,
        'stream-auth-type': this.getAuthType(),
        'X-Stream-Client': this.getUserAgent(),
        ...(this.deviceId ? { 'X-Device-ID': this.deviceId } : {}),
        ...options.headers,
        ...(axiosRequestConfigHeaders || {}),
        [E2EE_BYTES_HEADER]: E2EE_BYTES_WIRE_FORMAT,
      },

      ...options.config,
      ...(axiosRequestConfigRest || {}),
    };
  }

  _getToken() {
    if (!this.tokenManager) return null;

    return this.tokenManager.getToken();
  }

  _startCleaning() {
    const that = this;
    if (this.cleaningIntervalRef != null) {
      return;
    }
    this.cleaningIntervalRef = setInterval(() => {
      // call clean on the channel, used for calling the stop.typing event etc.
      for (const channel of Object.values(that.activeChannels)) {
        channel.clean();
      }
    }, 500);
  }

  _buildWSPayload = (client_request_id?: string) => {
    return JSON.stringify({
      user_id: this.userID,
      user_details: this.user,
      client_request_id,
    });
  };
}
