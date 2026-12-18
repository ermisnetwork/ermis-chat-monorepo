import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { ErmisChat, MlsRecoveryPresentation } from '@ermis-network/ermis-chat-sdk';
import { deriveSecureSessionState } from './secureSessionNotice';

export function useSecureSessionRecovery(client: ErmisChat, channelCid: string, scopeCid: string, indicator: true): boolean;
export function useSecureSessionRecovery(
  client: ErmisChat,
  channelCid: string,
  scopeCid: string,
  indicator?: false,
  composerReady?: boolean,
): MlsRecoveryPresentation | undefined;
export function useSecureSessionRecovery(
  client: ErmisChat,
  channelCid: string,
  scopeCid: string,
  indicator = false,
  composerReady?: boolean,
) {
  const user = client.userID;
  const subscribe = useCallback((changed: () => void) => {
    const notify = (event: { cid?: string }) => {
      if (client.userID === user && (!event.cid || event.cid === scopeCid || event.cid === channelCid)) changed();
    };
    const subscriptions = [
      client.on('e2ee.recovery_presentation_changed', notify),
      client.on('e2ee.session_progress', notify),
      client.on('e2ee.state_changed', notify),
      client.on('e2ee.channel_ready' as any, notify),
      client.on('e2ee.sync_state' as any, notify),
      client.on('e2ee.initialized', notify),
      client.on('channel.updated', notify),
      client.on('member.removed', notify),
    ];
    return () => subscriptions.forEach(subscription => subscription.unsubscribe());
  }, [client, user, channelCid, scopeCid]);

  const read = useCallback(() => {
    if (!scopeCid) return indicator ? false : undefined;
    const manager = client.encryptionManager;
    const managerInitialized = Boolean(manager?.initialized && manager.userId === user);
    if (!managerInitialized) {
      if (indicator) return false;
      return deriveSecureSessionState({
        encrypted: true,
        channelInitialized: true,
        managerInitialized: false,
        rawReadiness: undefined,
        e2eeState: null,
        observed: undefined,
        syncing: true,
        canEnqueue: false,
      }).bannerNotice;
    }
    const rawReadiness = client.getChannelSessionReadiness(channelCid);
    const observed = manager!.getMlsRecoveryPresentation(scopeCid);
    const e2eeState = (manager as any).getE2eeState?.(scopeCid);
    const sessionProgress = (client as any).getSessionSyncProgress?.();
    const syncing = Boolean(
      manager!.isSyncing?.() ||
      (manager as any).isScopeSyncing?.(scopeCid) ||
      sessionProgress?.status === 'running' ||
      (e2eeState?.state === 'repairing' &&
        e2eeState?.reason === 'local_checkpoint_pending' &&
        Boolean((manager as any).isCheckpointInFlight?.())),
    );
    const canEnqueue =
      composerReady !== undefined
        ? composerReady
        : Boolean((manager as any).canEnqueueApplicationSend?.(scopeCid));
    const derived = deriveSecureSessionState({
      encrypted: true,
      channelInitialized: true,
      managerInitialized: true,
      rawReadiness,
      e2eeState,
      observed,
      syncing,
      canEnqueue,
    });
    return indicator ? derived.showIndicator : derived.bannerNotice;
  }, [client, user, channelCid, scopeCid, indicator, composerReady]);

  const result = useSyncExternalStore(subscribe, read);

  // Active channel watchdog: if mounted in the active channel and local E2EE state is dormant (null)
  // or stalled at local_checkpoint_pending, proactively nudge safe local materialization/revalidation.
  useEffect(() => {
    if (indicator || !scopeCid) return;
    const manager = client.encryptionManager;
    if (!manager?.initialized || manager.userId !== user) return;
    const checkAndRevalidate = () => {
      if (client.userID !== user) return;
      const mgr = client.encryptionManager;
      if (!mgr?.initialized || mgr.userId !== user) return;
      const st = (mgr as any).getE2eeState?.(scopeCid);
      if (!st || (st.state === 'repairing' && st.reason === 'local_checkpoint_pending')) {
        (mgr as any).ensureLocalReadyRevalidation?.(scopeCid);
      }
    };
    checkAndRevalidate();
    const timer = window.setTimeout(checkAndRevalidate, 2_000);
    return () => window.clearTimeout(timer);
  }, [client, user, scopeCid, indicator, result]);

  return result;
}
