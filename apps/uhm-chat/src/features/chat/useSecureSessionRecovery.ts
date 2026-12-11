import { useCallback, useSyncExternalStore } from 'react';
import type { ErmisChat } from '@ermis-network/ermis-chat-sdk';
import { effectiveSessionReadiness, hasSecureSessionIssue, scopedRecoveryPresentation } from './secureSessionNotice';

export function useSecureSessionRecovery(client: ErmisChat, channelCid: string, scopeCid: string, indicator: true): boolean;
export function useSecureSessionRecovery(client: ErmisChat, channelCid: string, scopeCid: string, indicator?: false): ReturnType<typeof scopedRecoveryPresentation>;
export function useSecureSessionRecovery(client: ErmisChat, channelCid: string, scopeCid: string, indicator = false) {
  const user = client.userID;
  const subscribe = useCallback((changed: () => void) => {
    const notify = (event: { cid?: string }) => {
      if (client.userID === user && (!event.cid || event.cid === scopeCid || event.cid === channelCid)) changed();
    };
    const subscriptions = [
      client.on('e2ee.recovery_presentation_changed', notify),
      client.on('e2ee.session_progress', notify),
      client.on('e2ee.state_changed', notify),
      client.on('e2ee.initialized', notify),
      client.on('channel.updated', notify),
      client.on('member.removed', notify),
    ];
    return () => subscriptions.forEach(subscription => subscription.unsubscribe());
  }, [client, user, channelCid, scopeCid]);
  const read = useCallback(() => {
    const manager = client.encryptionManager;
    if (!manager?.initialized || manager.userId !== user || !scopeCid) return indicator ? false : undefined;
    const rawReadiness = client.getChannelSessionReadiness(channelCid);
    const observed = manager.getMlsRecoveryPresentation(scopeCid);
    const e2eeState = (manager as any).getE2eeState?.(scopeCid);
    const sessionProgress = (client as any).getSessionSyncProgress?.();
    const syncing = Boolean(
      manager.isSyncing?.() ||
      (manager as any).isScopeSyncing?.(scopeCid) ||
      sessionProgress?.status === 'running' ||
      (e2eeState?.state === 'repairing' &&
        e2eeState?.reason === 'local_checkpoint_pending' &&
        Boolean((manager as any).isCheckpointInFlight?.())),
    );
    const readiness = effectiveSessionReadiness(rawReadiness, e2eeState, observed, syncing);
    return indicator
      ? hasSecureSessionIssue(observed, readiness, syncing)
      : scopedRecoveryPresentation(observed, readiness, syncing);
  }, [client, user, channelCid, scopeCid, indicator]);
  return useSyncExternalStore(subscribe, read);
}
