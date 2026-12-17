import React, { useState, useEffect, useMemo, useCallback } from 'react';
import type { Channel } from '@ermis-network/ermis-chat-sdk';
import { isPendingMember, isSkippedMember } from '../channelRoleUtils';
import { isDirectChannel } from '../channelTypeUtils';
import { getLastMessagePreview } from '../utils';
import { SystemMessageTranslations, SignalMessageTranslations } from '@ermis-network/ermis-chat-sdk';
import { useChatCore } from './useChatCore';
import { getChannelMessageTime } from '../channelListActivity';

/** Preview data for the most recent message across the topic group */
export type LatestMessagePreview = {
  text: React.ReactNode;
  user: string;
  timestamp?: string | Date;
  /** Topic name if the message came from a sub-topic, null if from general/parent */
  sourceName: string | null;
};

export type TopicGroupUpdatesOptions = {
  deletedMessageLabel?: React.ReactNode;
  stickerMessageLabel?: React.ReactNode;
  photoMessageLabel?: React.ReactNode;
  videoMessageLabel?: React.ReactNode;
  voiceRecordingMessageLabel?: React.ReactNode;
  fileMessageLabel?: React.ReactNode;
  encryptedMessageLabel?: React.ReactNode;
  encryptedMessageUnavailableLabel?: React.ReactNode;
  systemMessageTranslations?: SystemMessageTranslations;
  signalMessageTranslations?: SignalMessageTranslations;
};

/**
 * Hook encapsulating realtime logic for a topic-enabled channel group.
 *
 * Subscribes to message and pin events on the parent channel AND all its
 * topics to compute:
 * - sorted topics list (pinned first, then by last activity)
 * - aggregated unread count across parent + all topics
 * - boolean flag indicating if any unread exists
 * - latest message preview across parent + all topics
 */
export function useTopicGroupUpdates(
  channel: Channel,
  currentUserId?: string,
  options?: TopicGroupUpdatesOptions
): {
  topics: Channel[];
  aggregatedUnreadCount: number;
  hasUnread: boolean;
  updateCount: number;
  latestMessagePreview: LatestMessagePreview | null;
} {
  const { client: chatClient, activeChannel } = useChatCore();
  const [updateCount, setUpdateCount] = useState(0);
  const bump = useCallback(() => setUpdateCount((c) => c + 1), []);

  // Subscribe to realtime events on parent + all topics
  useEffect(() => {
    const subs: { unsubscribe: () => void }[] = [];
    const client = channel.getClient();
    const isTopicGroupCid = (cid?: string) => {
      if (!cid) return false;
      if (cid === channel.cid) return true;
      return (channel.state?.topics || []).some((topic: Channel) => topic.cid === cid);
    };
    const handleE2eePreviewUpdate = (event: any) => {
      if (isTopicGroupCid(event?.cid)) {
        bump();
      }
    };

    // Parent channel events
    subs.push(channel.on('message.new', bump));
    subs.push(channel.on('message.updated', bump));
    subs.push(channel.on('message.read', bump));
    subs.push(channel.on('message.deleted', bump));
    subs.push(channel.on('channel.updated', bump));
    subs.push(channel.on('channel.topic.created', bump));
    subs.push(channel.on('channel.pinned', bump));
    subs.push(channel.on('channel.unpinned', bump));
    subs.push(client.on('e2ee.initialized' as any, bump));
    subs.push(client.on('e2ee.message_decrypted' as any, handleE2eePreviewUpdate));
    subs.push(client.on('e2ee.message_terminal_unavailable' as any, handleE2eePreviewUpdate));
    subs.push(client.on('e2ee.local_messages_loaded' as any, handleE2eePreviewUpdate));
    subs.push(client.on('e2ee.post_join_sync' as any, handleE2eePreviewUpdate));
    subs.push(client.on('e2ee.sync_state' as any, handleE2eePreviewUpdate));
    subs.push(client.on('sync.completed', bump));
    subs.push(client.on('sync.failed', bump));
    subs.push(client.on('channel.deleted', handleE2eePreviewUpdate));
    subs.push(client.on('notification.channel_deleted', handleE2eePreviewUpdate));
    subs.push(client.on('contacts.blocked_updated' as any, bump));

    // Topic children events
    const currentTopics = channel.state?.topics || [];
    currentTopics.forEach((t: Channel) => {
      subs.push(t.on('message.new', bump));
      subs.push(t.on('message.updated', bump));
      subs.push(t.on('message.read', bump));
      subs.push(t.on('message.deleted', bump));
      subs.push(t.on('channel.updated', bump));
      subs.push(t.on('channel.deleted', bump));
      subs.push(t.on('channel.pinned', bump));
      subs.push(t.on('channel.unpinned', bump));
    });

    return () => {
      subs.forEach((s) => s.unsubscribe());
    };
  }, [channel, channel.state?.topics, channel.state?.topics?.length, bump]);

  // Helper: get sort timestamp for a channel/topic
  const getTopicTime = (topic: Channel): number =>
    getChannelMessageTime(channel.getClient().activeChannels[topic.cid] || topic);


  // Helper: check if user is excluded from unread counting
  const isExcludedUser = (ch: Channel): boolean => {
    const client = ch.getClient();
    const activeCh = client.activeChannels[ch.cid] || ch;
    const ms = activeCh.state?.membership as Record<string, unknown> | undefined;
    if (!ms) return false;
    const isBannedSelf = Boolean(ms.banned);
    
    // Topic support: check parent channel's ban status
    const parentCid = activeCh.data?.parent_cid as string | undefined;
    const parentChannel = parentCid ? client.activeChannels[parentCid] : undefined;
    const isBannedParent = Boolean(parentChannel?.state?.membership?.banned);
    
    const isBanned = isBannedSelf || isBannedParent;
    const isBlocked = isDirectChannel(activeCh) && Boolean(ms.blocked);
    const isPending = isPendingMember(ms.channel_role as string);
    const isSkipped = isSkippedMember(ms.channel_role as string);
    return isBanned || isBlocked || isPending || isSkipped;
  };

  // Helper: get unread count for a channel (reads from SDK state directly)
  const getUnreadCount = (ch: Channel): number => {
    if (!currentUserId || isExcludedUser(ch)) return 0;
    // Primary: use the SDK's tracked unreadCount from activeChannels to avoid stale state
    const client = ch.getClient();
    const activeCh = client.activeChannels[ch.cid] || ch;
    const state = activeCh.state as unknown as Record<string, unknown> | undefined;
    const count = (state?.unreadCount as number) ?? 0;
    return count;
  };

  // Sort topics: pinned first → last activity descending
  const topics = useMemo(() => {
    const allTopics = channel.state?.topics || [];
    const client = channel.getClient();
    const upToDateTopics = allTopics.map(t => client.activeChannels[t.cid] || t);
    return upToDateTopics.sort((a: Channel, b: Channel) => {
      const aPinned = a.data?.is_pinned === true;
      const bPinned = b.data?.is_pinned === true;
      if (aPinned && !bPinned) return -1;
      if (!aPinned && bPinned) return 1;
      return getTopicTime(b) - getTopicTime(a);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel.state?.topics, updateCount]);

  // Aggregated unread count across parent + all topics
  const aggregatedUnreadCount = useMemo(() => {
    const client = channel.getClient();
    const activeParent = client.activeChannels[channel.cid] || channel;
    
    // Ignore the currently active channel's unread count to match UI behavior
    // where active channels don't show unread badges.
    const activeChannelCid = Object.values(client.activeChannels || {}).find(c => c.state && c.cid === activeChannel?.cid)?.cid || activeChannel?.cid;
    
    let total = 0;
    if (activeParent.cid !== activeChannelCid) {
      total += getUnreadCount(activeParent);
    }

    const allTopics = channel.state?.topics || [];
    allTopics.forEach((topic: Channel) => {
      const activeTopic = client.activeChannels[topic.cid] || topic;
      if (activeTopic.cid !== activeChannelCid) {
        total += getUnreadCount(activeTopic);
      }
    });

    return total;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel, channel.state?.topics, currentUserId, updateCount, activeChannel?.cid]);

  const hasUnread = aggregatedUnreadCount > 0;

  // Latest message preview across parent + all topics (Option B: prefix topic name)
  const latestMessagePreview = useMemo((): LatestMessagePreview | null => {
    // If banned from the main group, hide previews for all sub-items
    if (isExcludedUser(channel)) return null;

    const client = channel.getClient();
    const allChannels = [channel, ...(channel.state?.topics || [])].map(ch => client.activeChannels[ch.cid] || ch);

    // Sort candidates newest-first so if the most recent sub-topic only holds pending
    // undecrypted ciphertext (Option A: preview.text === ''), we preserve the newest
    // decrypted/terminal preview from sibling topics or parent instead of blanking/flashing.
    const ranked = allChannels
      .map((ch) => ({ ch, time: getTopicTime(ch) }))
      .filter((entry) => entry.time > 0)
      .sort((a, b) => b.time - a.time);

    for (const { ch } of ranked) {
      const preview = getLastMessagePreview(ch, currentUserId, options);
      if (!preview.text) continue;
      const isFromSubTopic = ch.cid !== channel.cid;
      const sourceName = isFromSubTopic ? ((ch.data?.name as string) || null) : null;
      return {
        text: preview.text,
        user: preview.user,
        timestamp: preview.timestamp,
        sourceName,
      };
    }

    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    channel,
    channel.state?.topics,
    currentUserId,
    updateCount,
    options?.deletedMessageLabel,
    options?.stickerMessageLabel,
    options?.photoMessageLabel,
    options?.videoMessageLabel,
    options?.voiceRecordingMessageLabel,
    options?.fileMessageLabel,
    options?.encryptedMessageLabel,
    options?.encryptedMessageUnavailableLabel,
    options?.systemMessageTranslations,
    options?.signalMessageTranslations,
  ]);

  return { topics, aggregatedUnreadCount, hasUnread, updateCount, latestMessagePreview };
}
