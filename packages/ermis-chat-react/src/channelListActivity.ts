import type { Channel } from '@ermis-network/ermis-chat-sdk';

const timestamp = (value: unknown): number => {
  if (!(value instanceof Date) && typeof value !== 'string' && typeof value !== 'number') return 0;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : 0;
};

const latestVisibleMessageTimestamp = (channel: Channel): number => {
  const messages = channel.state?.latestMessages;
  if (!messages || messages.length === 0) return 0;
  const client = (channel as any).getClient?.() || (channel as any).client;
  const isDirect = channel.type === 'messaging';
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg: any = messages[i];
    if (!msg) continue;
    const senderId = msg.user?.id || msg.user_id;
    if (!isDirect && msg.type !== 'system' && senderId && typeof client?.isUserBlocked === 'function' && client.isUserBlocked(senderId)) {
      continue;
    }
    return timestamp(msg.created_at);
  }
  return 0;
};

/** Canonical server/message times only; never replay arrival time. */
export const getChannelMessageTime = (channel: Channel): number => {
  const messages = channel.state?.latestMessages;
  const latestRaw: any = messages?.[messages.length - 1];
  const client = (channel as any).getClient?.() || (channel as any).client;
  const latestRawSenderId = latestRaw?.user?.id || latestRaw?.user_id;
  const latestRawIsBlocked =
    channel.type !== 'messaging' &&
    latestRaw?.type !== 'system' &&
    Boolean(latestRawSenderId && typeof client?.isUserBlocked === 'function' && client.isUserBlocked(latestRawSenderId));
  if (latestRawIsBlocked) {
    return latestVisibleMessageTimestamp(channel);
  }
  return Math.max(
    timestamp(channel.state?.last_message_at),
    timestamp(channel.data?.last_message_at),
    latestVisibleMessageTimestamp(channel),
  );
};

/** Parent creation or canonical message activity; never client arrival/update time.
 * Empty topic creation alone is not parent message activity.
 */
export const getChannelListTime = (channel: Channel): number => {
  const client = channel.getClient?.();
  const current = client?.activeChannels?.[channel.cid] || channel;
  let latest = Math.max(timestamp(current.data?.created_at), getChannelMessageTime(current));
  if (current.data?.topics_enabled) {
    for (const topic of current.state?.topics || []) {
      latest = Math.max(latest, getChannelMessageTime(client?.activeChannels?.[topic.cid] || topic));
    }
  }
  return latest;
};
