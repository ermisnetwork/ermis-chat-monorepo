import { useState, useEffect } from 'react';
import type { Channel } from '@ermis-network/ermis-chat-sdk';
import { isPendingMember } from '../channelRoleUtils';

/**
 * Hook that tracks whether the current user is in a 'pending' state for the given channel.
 */
export function usePendingState(channel: Channel | null | undefined, currentUserId?: string) {
  const [isPending, setIsPending] = useState<boolean>(() => {
    const membership = channel?.state?.membership || channel?.state?.members?.[currentUserId || ''];
    return isPendingMember(membership?.channel_role as string);
  });
  const [inviteUpdateCount, setInviteUpdateCount] = useState(0);

  useEffect(() => {
    if (!channel || !currentUserId) {
      setIsPending(false);
      return;
    }

    const checkPending = () => {
      // Topics are accessible by default if the user is in the parent channel.
      // We ignore the individual pending invite state for topics to avoid redundant overlays.
      if (channel.type === 'topic') return false;

      const membership = channel.state?.membership || channel.state?.members?.[currentUserId];
      return isPendingMember(membership?.channel_role as string);
    };

    // Sync initial state
    setIsPending(checkPending());

    const defensiveUpdateState = (event: Record<string, unknown>) => {
      // Avoid replacing channel.state.membership when the SDK already applied
      // the same membership update, preserving in-flight MLS ownership guards.
      if (event.member && channel.state && channel.state.membership) {
        const current = channel.state.membership as Record<string, unknown>;
        const incoming = event.member as Record<string, unknown>;
        const normalizedRole =
          event.type === 'notification.invite_rejected'
            ? 'rejected'
            : event.type === 'notification.invite_messaging_skipped'
              ? 'skipped'
              : incoming.channel_role === 'pending'
                ? channel.type === 'messaging'
                  ? 'owner'
                  : 'member'
                : incoming.channel_role;
        const alreadySynced =
          (current.user_id || (current.user as Record<string, unknown> | undefined)?.id) ===
            (incoming.user_id || (incoming.user as Record<string, unknown> | undefined)?.id) &&
          current.channel_role === normalizedRole &&
          current.created_at === incoming.created_at &&
          Boolean(current.banned) === Boolean(incoming.banned) &&
          Boolean(current.blocked) === Boolean(incoming.blocked);
        if (!alreadySynced) {
          channel.state.membership = {
            ...current,
            ...incoming,
            ...(normalizedRole ? { channel_role: normalizedRole } : {}),
          } as unknown as Record<string, unknown>;
        }
      }
    };

    const handleInviteAction = (event: Record<string, unknown>) => {
      const eventMember = event.member as Record<string, unknown>;
      const eventUser = event.user as Record<string, unknown>;
      const eventUserId = eventMember?.user_id || (eventMember?.user as Record<string, unknown>)?.id || eventUser?.id;

      const eventCid =
        event.cid ||
        (event.channel as Record<string, unknown>)?.cid ||
        (event.channel_id ? `${event.channel_type}:${event.channel_id}` : undefined);

      if (eventCid !== channel.cid) return; // Only react to events on this channel

      // If this event is for the current user, update their membership state
      if (eventUserId === currentUserId) {
        defensiveUpdateState(event);
      }

      // Re-check pending state regardless of which user triggered the event.
      // This handles both cases:
      // - Current user accepts/rejects their own invite
      // - Another user accepts an invite (hide pending-invitee box on inviter's side)
      setIsPending(checkPending());
      setInviteUpdateCount(c => c + 1);
    };

    const handleMembershipChange = (event: Record<string, unknown>) => {
      const eventCid =
        event.cid ||
        (event.channel as Record<string, unknown>)?.cid ||
        (event.channel_id ? `${event.channel_type}:${event.channel_id}` : undefined);

      if (eventCid !== channel.cid) return;

      // Re-evaluate pending state on re-invite / membership updates without coercing 'pending' to 'member'.
      setIsPending(checkPending());
      setInviteUpdateCount(c => c + 1);
    };

    const client = channel.getClient();
    const sub1 = client.on('notification.invite_accepted', handleInviteAction);
    const sub2 = client.on('notification.invite_rejected', handleInviteAction);
    const sub3 = client.on('notification.invite_messaging_skipped', handleInviteAction);
    // Public channel join sends 'member.joined' instead of 'notification.invite_accepted'
    const sub4 = client.on('member.joined', handleInviteAction);
    const sub5 = client.on('member.added', handleMembershipChange);
    const sub6 = client.on('member.updated', handleMembershipChange);
    const sub7 = client.on('notification.added_to_channel', handleMembershipChange);

    return () => {
      sub1.unsubscribe();
      sub2.unsubscribe();
      sub3.unsubscribe();
      sub4.unsubscribe();
      sub5.unsubscribe();
      sub6.unsubscribe();
      sub7.unsubscribe();
    };
  }, [channel, currentUserId]);

  return { isPending, inviteUpdateCount };
}
