import type { MlsRecoveryPresentation } from '@ermis-network/ermis-chat-sdk';

export const SECURE_SESSION_WORKING_LIMIT_MS = 30_000;

const blocked: MlsRecoveryPresentation = Object.freeze({ phase: 'retry' });
const syncingNotice: MlsRecoveryPresentation = Object.freeze({ phase: 'syncing' });
const supportNotice: MlsRecoveryPresentation = Object.freeze({ phase: 'support' });
const upgradeNotice: MlsRecoveryPresentation = Object.freeze({ phase: 'upgrade' });

export type SecureSessionE2eeState = {
  state?: string;
  reason?: string;
  retryable?: boolean;
};

export type SecureSessionInput = {
  encrypted: boolean;
  channelInitialized: boolean;
  managerInitialized: boolean;
  rawReadiness: string | undefined;
  e2eeState: SecureSessionE2eeState | null | undefined;
  observed: MlsRecoveryPresentation | undefined;
  syncing: boolean;
  canEnqueue?: boolean;
};

export type SecureSessionPhase =
  | 'ready'
  | 'revalidating'
  | 'syncing'
  | 'retryable'
  | 'support'
  | 'upgrade';

export type SecureSessionDerived = {
  phase: SecureSessionPhase;
  composerReady: boolean;
  verifiedReady: boolean;
  effectiveReadiness: string | undefined;
  showIndicator: boolean;
  bannerNotice: MlsRecoveryPresentation | undefined;
};

export function effectiveSessionReadiness(
  rawReadiness: string | undefined,
  e2eeState: SecureSessionE2eeState | null | undefined,
  observed: MlsRecoveryPresentation | undefined,
  syncing = false,
): string | undefined {
  if (rawReadiness !== 'ready') return rawReadiness;
  if (!e2eeState || e2eeState.state === 'ready') return rawReadiness;
  const isBenignLocalPending =
    e2eeState.state === 'repairing' &&
    e2eeState.reason === 'local_checkpoint_pending' &&
    !observed;
  if (isBenignLocalPending) {
    // Benign local checkpoint revalidation on a healthy active group never escalates to 'blocked'
    // (nor lights a false-red sidebar badge); genuine failure surfaces via `observed` or a typed error reason.
    return rawReadiness;
  }
  const degradedMidSession =
    Boolean(observed) ||
    !syncing ||
    e2eeState.state === 'manual_intervention_required' ||
    e2eeState.state === 'upgrade_required' ||
    e2eeState.state === 'pending_external_join' ||
    e2eeState.reason === 'provider_persistence_uncertain';
  return degradedMidSession ? 'blocked' : rawReadiness;
}

export function scopedRecoveryPresentation(
  observed: MlsRecoveryPresentation | undefined,
  readiness: string | undefined,
  syncing = false,
): MlsRecoveryPresentation | undefined {
  if (readiness === 'ready') return undefined;
  if (observed) return observed;
  if (syncing && (readiness === 'blocked' || readiness === 'pending')) return syncingNotice;
  return readiness === 'blocked' || readiness === 'failed' ? blocked : undefined;
}

export function hasSecureSessionIssue(
  notice: MlsRecoveryPresentation | undefined,
  readiness?: string,
  syncing = false,
) {
  if (readiness === 'ready') return false;
  if (!notice && syncing && readiness === 'blocked') return false;
  return readiness === 'blocked' || readiness === 'failed' ||
    (!!notice && notice.phase !== 'checking' && notice.phase !== 'syncing');
}

/**
 * Single source of truth for Sidebar Indicator (`UhmChannelRecoveryIndicator`),
 * `SecureSessionBanner`, and Composer send gate (`UhmMessageInput`).
 *
 * Guarantees two product invariants:
 * 1. Benign `local_checkpoint_pending` without an observed failure never turns on the false-red sidebar badge.
 * 2. No Silent Composer Lock: whenever `encrypted && channelInitialized && !composerReady`,
 *    `bannerNotice` is ALWAYS defined so `SecureSessionBanner` renders either a working spinner or an actionable notice.
 */
export function deriveSecureSessionState(input: SecureSessionInput): SecureSessionDerived {
  const {
    encrypted,
    channelInitialized,
    managerInitialized,
    rawReadiness,
    e2eeState,
    observed,
    syncing,
    canEnqueue = false,
  } = input;

  if (!encrypted) {
    return {
      phase: 'ready',
      composerReady: channelInitialized,
      verifiedReady: channelInitialized,
      effectiveReadiness: 'ready',
      showIndicator: false,
      bannerNotice: undefined,
    };
  }

  if (!channelInitialized || !managerInitialized) {
    return {
      phase: 'syncing',
      composerReady: false,
      verifiedReady: false,
      effectiveReadiness: rawReadiness ?? 'pending',
      showIndicator: false,
      bannerNotice: observed || syncingNotice,
    };
  }

  const isTerminalSupport = e2eeState?.state === 'manual_intervention_required';
  const isTerminalUpgrade = e2eeState?.state === 'upgrade_required';
  const isPersistenceUncertain = e2eeState?.reason === 'provider_persistence_uncertain';
  const isBenignLocalPending =
    e2eeState?.state === 'repairing' &&
    e2eeState?.reason === 'local_checkpoint_pending';

  const verifiedReady = e2eeState?.state === 'ready';
  const composerReady =
    !isTerminalSupport &&
    !isTerminalUpgrade &&
    !isPersistenceUncertain &&
    (verifiedReady || canEnqueue === true);

  const effectiveReadiness = effectiveSessionReadiness(rawReadiness, e2eeState, observed, syncing);

  const showIndicator =
    verifiedReady
      ? false
      : isBenignLocalPending && !observed && rawReadiness !== 'blocked' && rawReadiness !== 'failed'
        ? false
        : hasSecureSessionIssue(observed, effectiveReadiness, syncing);

  if (composerReady) {
    return {
      phase: verifiedReady ? 'ready' : 'revalidating',
      composerReady: true,
      verifiedReady,
      effectiveReadiness,
      showIndicator,
      bannerNotice: undefined,
    };
  }

  // Composer is locked (!composerReady): bannerNotice MUST be non-undefined (Zero Silent Composer Lock).
  let bannerNotice: MlsRecoveryPresentation;
  let phase: SecureSessionPhase;
  if (isTerminalSupport) {
    bannerNotice = observed?.phase === 'support' ? observed : supportNotice;
    phase = 'support';
  } else if (isTerminalUpgrade) {
    bannerNotice =
      observed?.phase === 'upgrade' || observed?.phase === 'server_upgrade'
        ? observed
        : upgradeNotice;
    phase = 'upgrade';
  } else if (observed) {
    bannerNotice = observed;
    phase =
      observed.phase === 'support'
        ? 'support'
        : observed.phase === 'upgrade' || observed.phase === 'server_upgrade'
          ? 'upgrade'
          : observed.phase === 'checking' || observed.phase === 'syncing' || observed.phase === 'restoring'
            ? 'syncing'
            : 'retryable';
  } else if (isPersistenceUncertain) {
    bannerNotice = blocked;
    phase = 'retryable';
  } else if (syncing) {
    bannerNotice = syncingNotice;
    phase = 'syncing';
  } else {
    bannerNotice = blocked;
    phase = 'retryable';
  }

  return {
    phase,
    composerReady: false,
    verifiedReady: false,
    effectiveReadiness,
    showIndicator,
    bannerNotice,
  };
}

export function secureSessionPresentation(
  notice: MlsRecoveryPresentation,
  now: number,
  online: boolean,
) {
  const { phase, startedAt, actionable, retryAt } = notice;
  if (!online) return { message: 'offline', working: false };
  const pending = phase === 'checking' || phase === 'restoring' || phase === 'syncing' ||
    (phase === 'confirming' && actionable === false);
  const working = pending && (
    (phase === 'syncing' && startedAt === undefined) ||
    (startedAt !== undefined && now < startedAt + SECURE_SESSION_WORKING_LIMIT_MS)
  );
  const due = retryAt ? Date.parse(retryAt) : NaN;
  if (working) return { message: phase, working };
  if (pending) return { message: phase === 'confirming' ? 'unconfirmed' : 'pending', working };
  if (phase === 'eligible') return { message: phase, working, action: 'restore' };
  if (phase === 'upgrade' || phase === 'server_upgrade' || phase === 'support') {
    return { message: phase, working, action: 'help' };
  }
  const delayed = Number.isFinite(due) && now < due;
  const action = phase === 'confirming' ? 'receipt' :
    phase === 'waiting' || phase === 'waiting_for_evidence' ? 'check' : 'retry';
  return {
    message: phase === 'confirming' ? 'unconfirmed' : phase,
    working,
    action: !delayed && actionable !== false ? action : undefined,
    nextCheck: delayed ? due : undefined,
  };
}

export function secureSessionScope(channel: {
  cid: string;
  data?: { e2ee_group_id?: unknown; mls_cid?: unknown; parent_cid?: unknown; gate?: unknown; mls_enabled?: unknown };
}) {
  const data = channel.data || {};
  if (typeof data.e2ee_group_id === 'string' && data.e2ee_group_id) return data.e2ee_group_id;
  if (typeof data.mls_cid === 'string' && data.mls_cid) return data.mls_cid;
  if (typeof data.parent_cid === 'string' && data.parent_cid && data.gate !== true) return data.parent_cid;
  return channel.cid;
}
