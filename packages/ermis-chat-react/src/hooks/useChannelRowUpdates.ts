import { useEffect, useState } from 'react';
import type { Channel } from '@ermis-network/ermis-chat-sdk';
import { isDirectChannel } from '../channelTypeUtils';
import { isChannelMuted } from './useMutedState';

/**
 * Custom hook to abstract real-time row-level updates for a single channel.
 * Manages the local unread count, last message preview, and banned status for the channel row in the list.
 */
export function useChannelRowUpdates(channel: Channel, currentUserId?: string) {
  // Track banned state for the current user in this channel
  const [isBannedInChannel, setIsBannedInChannel] = useState(() => Boolean(channel.state?.membership?.banned));
  const [isBlockedInChannel, setIsBlockedInChannel] = useState(() => {
    if (!isDirectChannel(channel)) return false;
    return Boolean(channel.state?.membership?.blocked);
  });
  const [isMutedInChannel, setIsMutedInChannel] = useState(() => {
    return isChannelMuted((channel.state?.membership as any)?.muted);
  });

  // Force re-render when messages, members, or read state changes
  const [updateCount, setUpdateCount] = useState(0);

  useEffect(() => {
    const parentCid = channel.data?.parent_cid as string | undefined;
    const parentChannel = parentCid ? channel.getClient().activeChannels[parentCid] : undefined;

    const computeIsBanned = () => {
      const selfBanned = Boolean(channel.state?.membership?.banned);
      const parentBanned = Boolean(parentChannel?.state?.membership?.banned);
      return selfBanned || parentBanned;
    };

    setIsBannedInChannel(computeIsBanned());
    setIsBlockedInChannel(isDirectChannel(channel) ? Boolean(channel.state?.membership?.blocked) : false);
    setIsMutedInChannel(isChannelMuted((channel.state?.membership as any)?.muted));

    const handleBanned = (event: any) => {
      if (event.member?.user_id === currentUserId) {
        setIsBannedInChannel(true);
      }
    };
    const handleUnbanned = (event: any) => {
      if (event.member?.user_id === currentUserId) {
        setIsBannedInChannel(computeIsBanned());
      }
    };

    const handleUpdate = () => setUpdateCount((c) => c + 1);
    const handleE2eePreviewUpdate = (event: any) => {
      if (event?.cid === channel.cid) {
        handleUpdate();
      }
    };

    const sub1 = channel.on('member.banned', handleBanned);
    const sub2 = channel.on('member.unbanned', handleUnbanned);
    const sub3 = channel.on('message.new', handleUpdate);
    const sub4 = channel.on('message.read', handleUpdate);
    const sub5 = channel.on('message.updated', handleUpdate);
    const sub6 = channel.on('message.deleted', handleUpdate);
    const sub6_me = channel.on('message.deleted_for_me', handleUpdate);
    const sub7 = channel.on('channel.updated', handleUpdate);
    const sub8 = channel.on('member.added', handleUpdate);
    const sub9 = channel.on('member.removed', handleUpdate);

    // Blocked state (messaging channels only)
    const handleBlocked = (event: any) => {
      if (event.member?.user_id === currentUserId) {
        setIsBlockedInChannel(true);
      }
    };
    const handleUnblocked = (event: any) => {
      if (event.member?.user_id === currentUserId) {
        setIsBlockedInChannel(false);
      }
    };
    const sub10 = channel.on('member.blocked', handleBlocked);
    const sub11 = channel.on('member.unblocked', handleUnblocked);
    const sub12 = channel.on('channel.topic.created', handleUpdate);
    const sub13 = channel.on('channel.pinned', handleUpdate);
    const sub14 = channel.on('channel.unpinned', handleUpdate);
    const subTruncate = channel.on('channel.truncate', handleUpdate);
    const subTruncateForMe = channel.on('channel.truncate_for_me', handleUpdate);
    const subTruncated = channel.on('channel.truncated' as any, handleUpdate);
    const subDmDeletedEveryone = channel.on('chat_dm.deleted_for_everyone' as any, handleUpdate);
    const subDmDeletedMe = channel.on('chat_dm.deleted_for_me' as any, handleUpdate);
    const client = channel.getClient();
    const sub15 = client.on('e2ee.message_decrypted' as any, handleE2eePreviewUpdate);
    const sub15b = client.on('e2ee.message_terminal_unavailable' as any, handleE2eePreviewUpdate);
    const sub16 = client.on('e2ee.local_messages_loaded' as any, handleE2eePreviewUpdate);
    const sub17 = client.on('e2ee.post_join_sync' as any, handleE2eePreviewUpdate);
    const subBlockedContacts = client.on('contacts.blocked_updated' as any, handleUpdate);

    // Topic support: listen for ban events on parent channel too
    let sub18: { unsubscribe: () => void } | undefined;
    let sub19: { unsubscribe: () => void } | undefined;
    if (parentChannel) {
      sub18 = parentChannel.on('member.banned', handleBanned);
      sub19 = parentChannel.on('member.unbanned', handleUnbanned);
    }

    // Muted state: listen for member.updated to detect mute/unmute
    const handleMemberUpdated = (event: any) => {
      if (event.member?.user_id === currentUserId) {
        setIsMutedInChannel(isChannelMuted(event.member?.muted));
      }
    };
    const subMemberUpdated = channel.on('member.updated', handleMemberUpdated);

    return () => {
      sub1.unsubscribe();
      sub2.unsubscribe();
      sub3.unsubscribe();
      sub4.unsubscribe();
      sub5.unsubscribe();
      sub6.unsubscribe();
      sub6_me.unsubscribe();
      sub7.unsubscribe();
      sub8.unsubscribe();
      sub9.unsubscribe();
      sub10.unsubscribe();
      sub11.unsubscribe();
      sub12.unsubscribe();
      sub13.unsubscribe();
      sub14.unsubscribe();
      subTruncate.unsubscribe();
      subTruncateForMe.unsubscribe();
      subTruncated.unsubscribe();
      subDmDeletedEveryone.unsubscribe();
      subDmDeletedMe.unsubscribe();
      sub15.unsubscribe();
      sub15b.unsubscribe();
      sub16.unsubscribe();
      sub17.unsubscribe();
      subBlockedContacts.unsubscribe();
      if (sub18) sub18.unsubscribe();
      if (sub19) sub19.unsubscribe();
      subMemberUpdated.unsubscribe();
    };
  }, [channel, currentUserId]);

  return { isBannedInChannel, isBlockedInChannel, isMutedInChannel, updateCount };
}
