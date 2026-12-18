import { UhmReportProblem } from '@/components/custom/UhmReportProblem';
import { mlsDevLogger } from '@/utils/mlsDevLogger';
import { recordSupportError, recordSupportHttp, recordSupportSocket, recordSupportUI } from '@/utils/supportDiagnostics';
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { ChatProvider } from '@ermis-network/ermis-chat-react';
import {
  ErmisChat,
  EncryptionManager,
  CALL_ERROR_CODES,
  isRetryableCallError,
  type ErmisChatOptions,
} from '@ermis-network/ermis-chat-sdk';
import { LoginPage } from '@/pages/LoginPage';
import { ChatPage } from '@/pages/ChatPage';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { STORAGE_KEYS, API_DEFAULTS } from '@/utils/constants';
import { UhmModal } from '@/components/custom/UhmModal';
import { UhmForwardMessageModal } from '@/features/chat/UhmForwardMessageModal';
import { UhmCallUI } from '@/features/chat/UhmCallUI';
import { UhmChannelListError } from '@/components/custom/UhmChannelListError';
import { SafariCallGuard } from '@/components/custom/SafariCallGuard';
import { loadUhmOpenMlsWasm } from '@/lib/openmls';
import { installMlsRepairDiagnostics } from '@/utils/mlsRepairDiagnostics';
import { requiresLoginAfterRefreshFailure, createBootstrapSessionGuard } from '@/utils/authFailure';
import { waitForBrowserPaint } from '@/utils/browserPaint';
import { selectUhmJoinTreePolicy } from '@/utils/joinTreePolicy';
import i18n from './i18n';
import { toast } from 'sonner';
import { UhmToaster } from '@/components/UhmToaster';

const E2EE_ATTACHMENT_MULTIPART_ENABLED = import.meta.env.VITE_E2EE_ATTACHMENT_MULTIPART === 'true';
const E2EE_ATTACHMENT_MULTIPART_UPLOAD_CONCURRENCY = parseOptionalPositiveInteger(
  import.meta.env.VITE_E2EE_ATTACHMENT_MULTIPART_CONCURRENCY,
);
const E2EE_ATTACHMENT_UPLOAD_DEBUG = import.meta.env.VITE_E2EE_ATTACHMENT_UPLOAD_DEBUG === 'true';
const E2EE_HISTORICAL_REPLAY_ENABLED = import.meta.env.VITE_E2EE_HISTORICAL_REPLAY !== 'false';
const E2EE_PARTIAL_WELCOME_FALLBACK_ENABLED = import.meta.env.VITE_E2EE_PARTIAL_WELCOME_FALLBACK !== 'false';
const E2EE_GROUP_INFO_REPAIR_ENABLED = import.meta.env.VITE_E2EE_GROUP_INFO_REPAIR !== 'false';
const E2EE_ALLOW_EXPIRED_JOIN_TREE_LEAVES = selectUhmJoinTreePolicy(
  API_DEFAULTS.BASE_URL,
  import.meta.env.VITE_E2EE_ALLOW_EXPIRED_JOIN_TREE_LEAVES,
  import.meta.env.DEV ? import.meta.env.VITE_QA_DATA_SCOPE : undefined,
);
const E2EE_MLS_ROLLOUT_TELEMETRY_ENABLED = import.meta.env.VITE_E2EE_MLS_ROLLOUT_TELEMETRY !== 'false';
const E2EE_MAX_DECRYPT_WORKERS = parseOptionalPositiveInteger(import.meta.env.VITE_E2EE_MAX_DECRYPT_WORKERS);

function parseOptionalPositiveInteger(value: unknown): number | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.floor(parsed);
}

if (E2EE_ATTACHMENT_UPLOAD_DEBUG && typeof window !== 'undefined') {
  try {
    window.localStorage.setItem('ermis_e2ee_attachment_upload_debug', '1');
    (window as unknown as { __ERMIS_E2EE_ATTACHMENT_UPLOAD_DEBUG__?: boolean }).__ERMIS_E2EE_ATTACHMENT_UPLOAD_DEBUG__ =
      true;
  } catch { }
}

function getStoredRefreshToken() {
  if (typeof window === 'undefined') return undefined;
  return window.localStorage.getItem(STORAGE_KEYS.REFRESH_TOKEN) || undefined;
}

const chatClientOptions: ErmisChatOptions = {
  ...(import.meta.env.DEV && import.meta.env.VITE_QA_DATA_SCOPE ? { localStorageNamespace: import.meta.env.VITE_QA_DATA_SCOPE } : {}),
  endUserApiMode: API_DEFAULTS.END_USER_API_MODE,
  recoverStateOnReconnect: true,
  recoveryConfig: {
    filter: { type: ['messaging', 'team'] },
    options: { message_limit: 0 },
  },
  ...(API_DEFAULTS.USS_BASE_URL ? { userBaseURL: API_DEFAULTS.USS_BASE_URL } : {}),
  refreshToken: getStoredRefreshToken,
  onTokenRefresh: ({ token, refresh_token }) => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(STORAGE_KEYS.TOKEN, token);
    if (refresh_token) {
      window.localStorage.setItem(STORAGE_KEYS.REFRESH_TOKEN, refresh_token);
    }
  },
  logger: (level, message, extra) => {
    recordSupportHttp(level, message, extra);
    mlsDevLogger(level, message, extra);
  }
};

const chatClient = ErmisChat.getInstance(
  API_DEFAULTS.SELF_HOSTED
    ? {
      ...chatClientOptions,
      baseURL: API_DEFAULTS.BASE_URL,
      selfHosted: true,
      projectId: API_DEFAULTS.PROJECT_ID || undefined,
    }
    : {
      ...chatClientOptions,
      apiKey: API_DEFAULTS.API_KEY,
      projectId: API_DEFAULTS.PROJECT_ID,
      baseURL: API_DEFAULTS.BASE_URL,
      selfHosted: false,
    },
);

recordSupportUI('startup');
chatClient.on(recordSupportSocket);

const encryptionManager = new EncryptionManager();
installMlsRepairDiagnostics(chatClient);
let e2eeInitPromise: Promise<void> | null = null;

async function initializeE2ee(userId: string) {
  if (chatClient.encryptionManager?.initialized) return;
  if (!e2eeInitPromise) {
    const work = (async () => {
      const wasmModule = await loadUhmOpenMlsWasm('/openmls_wasm_bg.wasm');
      await encryptionManager.initialize(chatClient, userId, {
        wasmModule,
        deferStartupKeyPackages: true,
        enableE2eeAttachmentMultipart: E2EE_ATTACHMENT_MULTIPART_ENABLED,
        e2eeAttachmentMultipartUploadConcurrency: E2EE_ATTACHMENT_MULTIPART_UPLOAD_CONCURRENCY,
        enableHistoricalReplay: E2EE_HISTORICAL_REPLAY_ENABLED,
        enablePartialWelcomeFallback: E2EE_PARTIAL_WELCOME_FALLBACK_ENABLED,
        enableGroupInfoRepair: E2EE_GROUP_INFO_REPAIR_ENABLED,
        allowExpiredJoinTreeLeaves: E2EE_ALLOW_EXPIRED_JOIN_TREE_LEAVES,
        enableMlsRolloutTelemetry: E2EE_MLS_ROLLOUT_TELEMETRY_ENABLED,
        ...(E2EE_MAX_DECRYPT_WORKERS !== undefined ? { maxDecryptWorkers: E2EE_MAX_DECRYPT_WORKERS } : {}),
        decryptWorkerFactory: () =>
          new Worker(new URL('./e2eeDecryptWorker.ts', import.meta.url), { type: 'module' }),
      });
    })().catch((err) => {
      if (e2eeInitPromise === work) e2eeInitPromise = null;
      throw err;
    });
    e2eeInitPromise = work;
  }
  await e2eeInitPromise;
}

import { isSafari } from '@/utils/browser';

type BootstrapPhase = 'restoring' | 'idle' | 'connecting' | 'ready' | 'error';

function bootstrapMessage(phase: BootstrapPhase) {
  if (phase === 'connecting') return i18n.t('app.bootstrap_connecting', 'Signing in and preparing your session...');
  if (phase === 'error') return i18n.t('app.bootstrap_failed', 'Could not finish secure startup.');
  return i18n.t('app.bootstrap_restoring', 'Restoring your session...');
}

function BootstrapScreen({
  phase,
  error,
  actionLabel,
  onRetry,
}: {
  phase: BootstrapPhase;
  error?: string | null;
  actionLabel?: string;
  onRetry?: () => void;
}) {
  const [reportOpen, setReportOpen] = useState(false);
  return (
    <div className="flex h-screen items-center justify-center bg-zinc-50 px-6 dark:bg-[#1a1828]">
      <div className="w-full max-w-sm rounded-3xl border border-zinc-200 bg-white p-6 text-center shadow-xl dark:border-zinc-800 dark:bg-[#211f30]">
        <div className="mx-auto mb-4 h-10 w-10 animate-pulse rounded-2xl bg-[#7949EC]/15" />
        <div className="text-[16px] font-semibold text-zinc-950 dark:text-zinc-50">{bootstrapMessage(phase)}</div>
        {error && (
          <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[13px] font-medium text-red-700 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-200">
            {error}
          </div>
        )}
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-4 inline-flex h-10 items-center justify-center rounded-xl bg-[#7949EC] px-4 text-[13px] font-semibold text-white shadow-sm hover:bg-[#6840d8]"
          >
            {actionLabel || i18n.t('app.retry', 'Try Again')}
          </button>
        )}
        <button type="button" className="mx-auto mt-4 block text-sm underline-offset-4 hover:underline"
          onClick={() => setReportOpen(true)}>
          {i18n.t('support.report')}
        </button>
        <UhmReportProblem open={reportOpen} onClose={() => setReportOpen(false)} />
      </div>
    </div>
  );
}

// Global API Error Handling
let lastToastTime = 0;
const TOAST_THROTTLE_MS = 3000;

// Intercept requests to fix duplicate query params from SDK
chatClient.axiosInstance.interceptors.request.use((config) => {
  if (config.url && config.url.includes('/users/batch?page=1&page_size=10000')) {
    // Remove the redundant params from axios config to avoid duplication
    if (config.params) {
      delete config.params.page;
      delete config.params.page_size;
    }
  }
  return config;
});

chatClient.axiosInstance.interceptors.response.use(
  (response) => response,
  (error) => {
    const now = Date.now();
    const shouldToast = now - lastToastTime > TOAST_THROTTLE_MS;

    console.error('[API Error]', error.message, error.code, error.response?.status);

    if (shouldToast) {
      if (!error.response) {
        // Network Error or Blocked Request
        toast.error(i18n.t('app.offline', 'Network error, please check your connection.'));
        lastToastTime = now;
      } else if (error.response.status >= 500) {
        // Server Error
        toast.error(i18n.t('errors.server_error', 'Server is busy, please try again later.'));
        lastToastTime = now;
      }
    }

    return Promise.reject(error);
  },
);

// Auth guard component for protected routes
function AuthRoute({
  isAuthenticated,
  chatReady,
  children,
}: {
  isAuthenticated: boolean;
  chatReady: boolean;
  children: React.ReactNode;
}) {
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!chatReady) return <BootstrapScreen phase="restoring" />;
  return <>{children}</>;
}

// Main component containing Auth and Routing logic
function AppContent() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [chatReady, setChatReady] = useState(false);
  const [bootstrapPhase, setBootstrapPhase] = useState<BootstrapPhase>('restoring');
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [bootstrapAction, setBootstrapAction] = useState<'retry' | 'login' | null>(null);
  const [pendingBootstrap, setPendingBootstrap] = useState<{
    userId: string;
    token: string;
    refreshToken: string;
  } | null>(null);

  const savedTheme = localStorage.getItem(STORAGE_KEYS.THEME) === 'dark' ? 'dark' : 'light';
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const bootstrapOwner = useMemo(createBootstrapSessionGuard, []);
  const authExpiryTransition = useRef(false);
  const [sessionExpired, setSessionExpired] = useState(false);

  // Custom UI component overrides for Ermis Chat SDK
  const chatComponents = useMemo(
    () => ({
      ModalComponent: UhmModal as any,
      ForwardMessageModalComponent: UhmForwardMessageModal as any,
      ChannelListErrorIndicator: UhmChannelListError as any,
    }),
    [],
  );

  const clearSavedSession = useCallback(() => {
    const savedUserId = localStorage.getItem(STORAGE_KEYS.USER_ID);
    if (savedUserId) {
      sessionStorage.removeItem(`${STORAGE_KEYS.RECOVERY_GATE_ACKNOWLEDGED_CIDS}:${savedUserId}`);
    }
    localStorage.removeItem(STORAGE_KEYS.TOKEN);
    localStorage.removeItem(STORAGE_KEYS.REFRESH_TOKEN);
    localStorage.removeItem(STORAGE_KEYS.USER_ID);
    localStorage.removeItem(STORAGE_KEYS.CALL_SESSION_ID);
  }, []);

  const handleAuthRefreshFailed = useCallback(async () => {
    if (authExpiryTransition.current) return;
    authExpiryTransition.current = true;
    bootstrapOwner.retire();
    e2eeInitPromise = null;
    clearSavedSession();
    setPendingBootstrap(null);
    setChatReady(false);
    setIsAuthenticated(false);
    setSessionExpired(true);
    setBootstrapError(null);
    setBootstrapAction(null);
    setBootstrapPhase('idle');
    navigateRef.current('/login', { replace: true });
    try { await chatClient.disconnectUser(); }
    catch { console.warn('[Auth] Expired session transport cleanup deferred'); }
  }, [bootstrapOwner, clearSavedSession]);

  const bootstrapSession = useCallback(
    async (userId: string, token: string, options: { navigateToChat?: boolean; refreshToken: string }) => {
      const isCurrent = bootstrapOwner.begin();
      authExpiryTransition.current = false;
      setSessionExpired(false);
      const refreshToken = options.refreshToken;
      setPendingBootstrap({ userId, token, refreshToken });
      setBootstrapError(null);
      setBootstrapAction(null);
      setChatReady(false);
      setIsAuthenticated(false);

      try {
        setBootstrapPhase('connecting');
        await chatClient.connectUser({ id: userId }, token, { refreshToken });
        if (!isCurrent()) return;

        // Authentication owns the usable list. Native work remains session-owned
        // and every encrypted write still passes the SDK's initialization/Ready guards.
        const encryption = (async () => {
          await waitForBrowserPaint();
          if (!isCurrent()) throw Object.assign(new Error('Session changed'), {code: 'recovery_scope_changed'});
          await initializeE2ee(userId);
        })();
        chatClient.setSessionEncryptionInitialization(encryption, () => initializeE2ee(userId));
        void encryption.catch((err) => {
          if (isCurrent()) {
            recordSupportError('e2ee_init', err);
            const tag = (err as { code?: string; name?: string })?.code || (err as Error)?.name || 'unknown';
            console.warn('[Bootstrap] secure preparation pending retry:', tag);
          }
        });
        setIsAuthenticated(true);
        setChatReady(true);
        setBootstrapPhase('ready');
        setBootstrapError(null);
        if (options.navigateToChat) {
          navigateRef.current('/chat', { replace: true });
        }
      } catch (err: any) {
        if (!isCurrent()) return;
        const parsed = (() => {
          try {
            return JSON.parse(err?.message);
          } catch {
            return err;
          }
        })();
        const status = err?.response?.status || parsed?.status;
        const reason = err?.response?.data?.reason || parsed?.reason;
        const isAuthFailure = reason !== 'mls_device_unauthorized' && (status === 401 || status === 403);

        setChatReady(false);
        setIsAuthenticated(false);
        if (isAuthFailure) {
          void handleAuthRefreshFailed();
          return;
        }

        setBootstrapPhase('error');
        setBootstrapAction('retry');
        setBootstrapError(err?.message || i18n.t('app.bootstrap_failed', 'Could not finish secure startup.'));
        console.error('[Bootstrap] Failed to initialize chat:', err);
      }
    },
    [bootstrapOwner, handleAuthRefreshFailed],
  );

  const goToLogin = useCallback(() => {
    setBootstrapPhase('idle');
    setBootstrapError(null);
    setBootstrapAction(null);
    navigateRef.current('/login', { replace: true });
  }, []);

  useEffect(() => {
    const tokenSubscription = chatClient.on('auth.token_refreshed', (event) => {
      if (event.token) localStorage.setItem(STORAGE_KEYS.TOKEN, event.token);
      if (event.refresh_token) localStorage.setItem(STORAGE_KEYS.REFRESH_TOKEN, event.refresh_token);
    });
    const failureSubscription = chatClient.on('auth.refresh_failed', (event) => {
      if (requiresLoginAfterRefreshFailure(event)) void handleAuthRefreshFailed();
    });
    return () => {
      tokenSubscription.unsubscribe();
      failureSubscription.unsubscribe();
    };
  }, [handleAuthRefreshFailed]);

  useEffect(() => {
    // Clear legacy infinite repair toasts retained by Sonner during local HMR.
    for (const item of toast.getToasts()) {
      const id = String(item.id);
      if (id.startsWith('group-info-repair:') || id.startsWith('mls-generation-recovery:')) toast.dismiss(item.id);
    }
  }, []);

  useEffect(() => {
    if (savedTheme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [savedTheme]);

  // Restore login session from localStorage on mount
  useEffect(() => {
    const savedToken = localStorage.getItem(STORAGE_KEYS.TOKEN);
    const savedUserId = localStorage.getItem(STORAGE_KEYS.USER_ID);
    const savedRefreshToken = localStorage.getItem(STORAGE_KEYS.REFRESH_TOKEN);

    if (savedToken && savedUserId && savedRefreshToken) {
      void bootstrapSession(savedUserId, savedToken, { refreshToken: savedRefreshToken });
    } else {
      if (savedToken || savedUserId || savedRefreshToken) clearSavedSession();
      setBootstrapPhase('idle');
      setChatReady(false);
      setIsAuthenticated(false);
    }
  }, [bootstrapSession, clearSavedSession]);

  const handleLoginSuccess = (userId: string, token: string, refreshToken: string) => {
    void bootstrapSession(userId, token, { navigateToChat: true, refreshToken });
  };

  const callSessionId = useMemo(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.CALL_SESSION_ID);
    if (saved) return saved;
    const id = crypto.randomUUID();
    localStorage.setItem(STORAGE_KEYS.CALL_SESSION_ID, id);
    return id;
  }, []);

  const handleCallError = useCallback((errorCode: string) => {
    if (errorCode !== CALL_ERROR_CODES.FRIENDSHIP_REQUIRED && !isRetryableCallError(errorCode)) return;
    toast.error(
      i18n.t(
        errorCode === CALL_ERROR_CODES.FRIENDSHIP_REQUIRED
          ? 'chat.call.friendship_required'
          : `chat.call.errors.${errorCode}`,
        {
          defaultValue: errorCode,
        },
      ),
    );
  }, []);

  if (bootstrapPhase !== 'idle' && bootstrapPhase !== 'ready') {
    return (
      <BootstrapScreen
        phase={bootstrapPhase}
        error={bootstrapError}
        actionLabel={bootstrapAction === 'login' ? i18n.t('login.title', 'Sign In') : undefined}
        onRetry={
          bootstrapPhase === 'error' && bootstrapAction === 'login'
            ? goToLogin
            : bootstrapPhase === 'error' && bootstrapAction === 'retry' && pendingBootstrap
              ? () =>
                void bootstrapSession(pendingBootstrap.userId, pendingBootstrap.token, {
                  navigateToChat: true,
                  refreshToken: pendingBootstrap.refreshToken,
                })
              : undefined
        }
      />
    );
  }

  return (
    <ChatProvider
      client={chatClient}
      initialTheme={savedTheme}
      components={chatComponents}
      enableCall={true}
      CallUIComponent={isSafari ? SafariCallGuard : UhmCallUI}
      onCallError={handleCallError}
      callSessionId={callSessionId}
      incomingCallAudioPath={isSafari ? undefined : '/call_incoming.mp3'}
      outgoingCallAudioPath={isSafari ? undefined : '/call_outgoing.mp3'}
    >
      <Routes>
        <Route
          path="/login"
          element={
            isAuthenticated ? <Navigate to="/chat" replace /> : <LoginPage onLoginSuccess={handleLoginSuccess} sessionExpired={sessionExpired} />
          }
        />

        <Route path="/" element={<Navigate to="/chat" replace />} />

        <Route
          path="/chat"
          element={
            <AuthRoute isAuthenticated={isAuthenticated} chatReady={chatReady}>
              <ChatPage />
            </AuthRoute>
          }
        />

        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      <UhmToaster />
    </ChatProvider>
  );
}
import { MobileGuard } from '@/components/MobileGuard';

function App() {
  return (
    <MobileGuard>
      <BrowserRouter>
        <AppContent />
      </BrowserRouter>
    </MobileGuard>
  );
}

export default App;
