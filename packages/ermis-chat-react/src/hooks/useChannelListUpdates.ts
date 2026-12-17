import { useEffect, useRef } from 'react';
import type { Channel, Event } from '@ermis-network/ermis-chat-sdk';
import { useChatCore } from './useChatCore';
import { isDirectChannel, isGroupChannel } from '../channelTypeUtils';
import { isPendingMember } from '../channelRoleUtils';

import { getChannelListTime } from '../channelListActivity';

const getLastMessageTime = getChannelListTime;

export const sortChannelsByRecency = (channels: Channel[]): Channel[] =>
  channels.map((channel) => ({channel, time: getLastMessageTime(channel)}))
    .sort((a, b) => b.time - a.time)
    .map(({channel}) => channel);

const isPendingRawE2eeMessage = (message: any) => {
  if (!message) return false;
  if (
    message.display_type === 'deleted' ||
    message.type === 'deleted' ||
    message.type === 'system' ||
    message.type === 'signal'
  ) {
    return false;
  }
  const isMls =
    message.content_type === 'mls' ||
    (Boolean(message.mls_ciphertext) && message.content_type !== 'standard');
  if (!isMls) return false;
  if (message.e2ee_status === 'unavailable') return false;
  return !(
    (typeof message.text === 'string' && message.text.length > 0) ||
    Boolean(message.attachments?.length) ||
    Boolean(message.sticker_url)
  );
};

const latestVisibleMessage = (channel: Channel): any => {
  const messages = channel.state?.latestMessages;
  if (!messages || messages.length === 0) return undefined;
  const client = (channel as any).getClient?.() || (channel as any).client;
  const isDirect = channel.type === 'messaging';
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg: any = messages[i];
    if (!msg) continue;
    const senderId = msg.user?.id || msg.user_id;
    if (!isDirect && msg.type !== 'system' && senderId && typeof client?.isUserBlocked === 'function' && client.isUserBlocked(senderId)) {
      continue;
    }
    return msg;
  }
  return undefined;
};

const getChannelListRevision = (channels: Channel[]) =>
  JSON.stringify(
    channels.map((channel) => {
      const membership = channel.state?.membership as Record<string, unknown> | undefined;
      const lastMessage = latestVisibleMessage(channel);
      return [
        channel.cid,
        getLastMessageTime(channel),
        (channel.state as any)?.unreadCount,
        membership?.channel_role,
        membership?.banned,
        membership?.blocked,
        channel.data?.name,
        channel.data?.image,
        channel.data?.is_pinned,
        channel.data?.is_closed_topic,
        lastMessage?.id,
        lastMessage?.msg_seq,
        lastMessage?.last_event_seq,
        lastMessage?.type,
        lastMessage?.display_type,
        lastMessage?.content_type,
        lastMessage?.e2ee_status,
        lastMessage?.status,
        lastMessage?.text,
        lastMessage?.updated_at,
        lastMessage?.deleted_at,
        (channel.state?.topics || []).map((topic) => {
          const current = channel.getClient?.()?.activeChannels?.[topic.cid] || topic;
          const head = latestVisibleMessage(current);
          return [current.cid, getLastMessageTime(current), head?.id, head?.text,
            head?.type, head?.display_type, head?.content_type, head?.e2ee_status, head?.updated_at, head?.deleted_at];
        }),
      ];
    }),
  );

/**
 * Subscribes to real-time events and keeps the channel list in sync:
 *
 *  1. `message.new`  → ranks by canonical activity, auto-calls `markRead()` if
 *                       the channel is currently active
 *  2. `message.read`  → triggers re-render so the unread badge disappears
 *
 * The SDK already mutates `channel.state.latestMessages` and
 * `channel.state.unreadCount` before our listener fires, so we only
 * need to re-order / flush the React state.
 */
export function useChannelListUpdates(
  channels: Channel[],
  setChannelsRaw: React.Dispatch<React.SetStateAction<Channel[]>>,
  onOwnMessageNew?: () => void,
  sortByRecency = true,
): void {
  const { client, activeChannel, setActiveChannel } = useChatCore();

  // Ref to always have the latest activeChannel without re-subscribing
  const activeChannelRef = useRef(activeChannel);
  activeChannelRef.current = activeChannel;

  // Ref to always have the latest callback without re-subscribing
  const onOwnMessageNewRef = useRef(onOwnMessageNew);
  onOwnMessageNewRef.current = onOwnMessageNew;

  const channelsRef = useRef(channels);
  channelsRef.current = channels;
  const renderedRevisionRef = useRef(getChannelListRevision(channels));
  const topicInviteRefreshInFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    renderedRevisionRef.current = getChannelListRevision(channels);
  }, [channels]);

  useEffect(() => {
    const orderChannels = (rows: Channel[]) => sortByRecency ? sortChannelsByRecency(rows) : rows;
    // Every list writer shares canonical order. A late replay or membership
    // callback must not undo a previous sync/cache publication.
    const setChannels: React.Dispatch<React.SetStateAction<Channel[]>> = (update) => {
      setChannelsRaw((previous) => {
        const next = typeof update === 'function' ? update(previous) : update;
        return next === previous ? previous : orderChannels(next);
      });
    };
    // --- message.new: re-sort + auto mark-read ---
    const handleNewMessage = (event: Event) => {
      const eventCid = event.cid;
      if (!eventCid) return;

      const isOwnMessage = event.user?.id === client.userID;
      const senderId = event.user?.id || event.message?.user?.id || (event.message as any)?.user_id;
      const isBlockedSender =
        event.message?.type !== 'system' &&
        !eventCid.startsWith('messaging:') &&
        Boolean(senderId && typeof (client as any).isUserBlocked === 'function' && (client as any).isUserBlocked(senderId));
      if (isBlockedSender) {
        return;
      }

      // If the new message is on the active channel and from someone else,
      // mark it as read immediately so unreadCount resets to 0.
      // Skip markRead if the current user is banned, blocked, or pending in that channel.
      const active = activeChannelRef.current;
      if (active?.cid === eventCid && !isOwnMessage && !active.disconnected) {
        const activeRole = active.state?.membership?.channel_role as string | undefined;
        const isBannedInActive = Boolean(active.state?.membership?.banned);
        const isBlockedInActive = isDirectChannel(active) && Boolean(active.state?.membership?.blocked);
        const isInactiveInvite = isPendingMember(activeRole) || activeRole === 'rejected' || activeRole === 'skipped';

        if (!isBannedInActive && !isBlockedInActive && !isInactiveInvite) {
          active.markRead().catch(() => {
            // silently ignore mark-read errors
          });
        }
      }

      // Plaintext-First (Option A): do not overwrite or flash the channel list preview
      // with a raw pending E2EE ciphertext on message.new; wait for e2ee.message_decrypted,
      // e2ee.post_join_sync, or e2ee.message_terminal_unavailable to publish cleanly.
      if (isPendingRawE2eeMessage(event.message)) {
        return;
      }

      setChannels((prev) => {
        const parentCid = client.activeChannels[eventCid]?.data?.parent_cid;
        // Receipt may be a replay of an older message. Refresh the affected
        // row, then let the shared writer rank canonical parent/topic activity.
        if (!prev.some((ch) => ch.cid === eventCid || ch.cid === parentCid)) return prev;
        return [...prev];
      });

      // Notify the component layer that the current user sent a message
      // so it can scroll to top. Use setTimeout(0) to ensure React has
      // flushed the setChannels state update before the scroll fires.
      if (isOwnMessage && onOwnMessageNewRef.current) {
        setTimeout(() => onOwnMessageNewRef.current?.(), 0);
      }
    };

    // --- channel.deleted / notification.channel_deleted: remove from list and reset active ---
    const handleChannelDeleted = (event: Event) => {
      const rawCid = event.cid || event.channel?.cid;
      const eventCid = rawCid
        ? rawCid
        : (event as Record<string, unknown>).channel_id && (event as Record<string, unknown>).channel_type
        ? `${(event as Record<string, unknown>).channel_type}:${(event as Record<string, unknown>).channel_id}`
        : undefined;
      if (!eventCid) return;

      if (
        activeChannelRef.current?.cid === eventCid ||
        activeChannelRef.current?.data?.parent_cid === eventCid
      ) {
        setActiveChannel(null);
      }

      setChannels((prev) => prev.filter((ch) => ch.cid !== eventCid));
    };

    // --- member.removed / notification.invite_rejected: remove from list if it's current user ---
    const handleMemberRemoved = (event: Event) => {
      const eventCid = event.cid || event.channel?.cid;
      // channel_id is often used in notification.* events instead of .cid directly
      const normalizedCid = eventCid
        ? eventCid
        : (event as Record<string, unknown>).channel_id
        ? `${(event as Record<string, unknown>).channel_type}:${(event as Record<string, unknown>).channel_id}`
        : undefined;

      if (!normalizedCid) return;

      const removedUserId = event.member?.user_id || event.member?.user?.id || event.user?.id;

      // If the current user was removed or rejected the invite, remove the channel from their list
      if (removedUserId === client.userID) {
        if (activeChannelRef.current?.cid === normalizedCid) {
          setActiveChannel(null);
        }
        setChannels((prev) => prev.filter((ch) => ch.cid !== normalizedCid));
      }
      // Note: We don't trigger a global global re-render here if someone else is removed.
      // Individual ChannelRow components handle UI updates (e.g., via channel.updated or member.removed events locally).
    };

    // --- channel.created: fetch channel details and prepend to list ---
    const handleChannelCreated = async (event: Event, forceWatch: boolean = false) => {
      const type = event.channel?.type || (event as Record<string, unknown>).channel_type;
      const id = event.channel?.id || (event as Record<string, unknown>).channel_id;
      const cid = event.channel?.cid || event.cid || `${type}:${id}`;

      if (!type || !id) return;

      try {
        // Initialize or retrieve channel instance from SDK cache
        const channelInstance = client.channel(type as string, id as string);

        // If this is a member.added event (where event.member belongs to the current user),
        // we optimistically inject the membership so it instantly jumps into pending invites!
        // We DO NOT do this for channel.created, because in channel.created, event.member is the creator (owner).
        if (!forceWatch && event.type === 'member.added' && event.member && channelInstance.state) {
          channelInstance.state.membership = {
            ...channelInstance.state.membership,
            ...event.member,
          } as unknown as Record<string, unknown>;
        }

        // If the caller requested an explicit api call (e.g. for channel.created)
        if (forceWatch && !channelInstance.initialized && !channelInstance.disconnected) {
          await channelInstance.watch().catch((err) => console.error('Failed to watch channel:', err));
        }
        if (channelInstance.disconnected) return;

        setChannels((prev) => {
          // Double check to prevent duplicates after async pause
          if (channelInstance.disconnected || prev.some((c) => c.cid === cid)) {
            return prev;
          }
          return [channelInstance, ...prev];
        });

        // Loop wait for the core SDK to finish populating the local state from its own watch
        if (!channelInstance.initialized) {
          let attempts = 0;
          const checkInitialized = setInterval(() => {
            attempts++;
            if (channelInstance.disconnected || channelInstance.initialized || attempts > 60 /* 3s max */) {
              clearInterval(checkInitialized);
              if (channelInstance.initialized && !channelInstance.disconnected) {
                // Force useMemo in ChannelList to recalculate classification (invite vs regular) just in case
                setChannels((p) => [...p]);
                // Manually synthesize a channel.updated event to bust the React.memo inside ChannelItem
                const clientObj = channelInstance.getClient();
                if ('dispatchEvent' in clientObj && typeof clientObj.dispatchEvent === 'function') {
                  (clientObj.dispatchEvent as Function)({
                    type: 'channel.updated',
                    cid: channelInstance.cid,
                    channel: channelInstance.data,
                  });
                }
              }
            }
          }, 50);
        }
      } catch (err) {
        console.error('Failed to watch newly created channel:', err);
      }
    };

    // --- member.added / notification.added_to_channel: fetch if current user is added/invited ---
    const handleMemberAdded = async (event: Event) => {
      const addedUserId = event.member?.user_id || event.member?.user?.id;
      // If the current user was invited or added, fetch the channel (NO API duplication)
      if (addedUserId === client.userID) {
        await handleChannelCreated(event, false);
      }
    };

    // --- notification.invite_accepted / member.joined: force re-grouping or add to list ---
    const handleMemberUpdated = async (event: Event) => {
      const updatedUserId = event.member?.user_id || event.member?.user?.id || event.user?.id;
      if (updatedUserId === client.userID) {
        const eventCid =
          event.cid ||
          event.channel?.cid ||
          ((event as Record<string, unknown>).channel_id
            ? `${(event as Record<string, unknown>).channel_type}:${(event as Record<string, unknown>).channel_id}`
            : undefined);

        setChannels((prev) => {
          if (eventCid && event.member) {
            const targetChannel = prev.find((c) => c.cid === eventCid);
            if (targetChannel && targetChannel.state) {
              // Avoid cloning membership when the SDK already applied the exact
              // event.member, so active MLS ownership guards stay valid.
              const current = targetChannel.state.membership as Record<string, unknown> | undefined;
              const incoming = event.member as Record<string, unknown>;
              const normalizedRole = incoming.channel_role === 'pending' ? 'member' : incoming.channel_role;
              const alreadySynced =
                current != null &&
                (current.user_id || (current.user as Record<string, unknown> | undefined)?.id) === updatedUserId &&
                current.channel_role === normalizedRole &&
                current.created_at === incoming.created_at &&
                Boolean(current.banned) === Boolean(incoming.banned) &&
                Boolean(current.blocked) === Boolean(incoming.blocked);
              if (!alreadySynced) {
                targetChannel.state.membership = {
                  ...current,
                  ...incoming,
                  ...(normalizedRole ? { channel_role: normalizedRole } : {}),
                } as unknown as Record<string, unknown>;
              }
            }
          }
          return [...prev];
        });

        // For team channels with topics: hydrate child topics from server after
        // accepting the invite without overwriting the parent channel's self-membership
        // read-set mid-Welcome (Bellboy's single-channel /query omits topics, whereas
        // queryChannels({ type: ['topic'], parent_cid }) returns them hydrated).
        if (eventCid) {
          const existingChannel = client.activeChannels[eventCid];
          if (
            existingChannel &&
            isGroupChannel(existingChannel) &&
            existingChannel.data?.topics_enabled &&
            !topicInviteRefreshInFlightRef.current.has(eventCid)
          ) {
            topicInviteRefreshInFlightRef.current.add(eventCid);
            const ensureAcceptedChannelReady = (attempt = 0): Promise<void> => {
              const retryDelaysMs = [0, 50, 150, 300, 600, 1200];
              const mgr = (client as any).encryptionManager;
              const needsReady =
                !mgr?.ownsE2eeGroup?.(existingChannel.cid) ||
                mgr?.getE2eeState?.(existingChannel.cid)?.state !== 'ready';
              if (
                !(((event as Record<string, unknown>).mls_enabled === true || existingChannel.data?.mls_enabled === true) &&
                  mgr?.initialized &&
                  existingChannel.cid &&
                  needsReady)
              ) {
                return Promise.resolve();
              }
              return mgr
                .ensureChannelReady(existingChannel.type, existingChannel.id, existingChannel.cid, {
                  source: 'invite_accepted',
                })
                .catch((err: unknown) => {
                  const code = (err as { code?: string } | null)?.code;
                  const delayMs = retryDelaysMs[attempt];
                  const role = (existingChannel.state?.membership as { channel_role?: string } | undefined)?.channel_role;
                  const canRetry =
                    delayMs !== undefined &&
                    code === 'recovery_scope_changed' &&
                    client.activeChannels[existingChannel.cid] === existingChannel &&
                    Boolean(role) &&
                    !['pending', 'rejected', 'skipped'].includes(role!) &&
                    (!mgr.ownsE2eeGroup?.(existingChannel.cid) ||
                      mgr.getE2eeState?.(existingChannel.cid)?.state !== 'ready');
                  if (canRetry) {
                    return new Promise<void>((resolve) => {
                      setTimeout(() => {
                        void ensureAcceptedChannelReady(attempt + 1).finally(resolve);
                      }, delayMs);
                    });
                  }
                  console.error('Failed to ensure E2EE channel ready after topic invite hydration:', err);
                });
            };

            const hydrateAcceptedTopics = async () => {
              if (typeof (client as any).queryChannels === 'function') {
                try {
                  const queriedTopics = await client.queryChannels(
                    { type: ['topic'], parent_cid: eventCid, include_parent: false } as any,
                  );
                  if (Array.isArray(queriedTopics) && queriedTopics.length > 0) {
                    const mergedByCid = new Map<string, Channel>();
                    for (const topic of existingChannel.state.topics || []) {
                      mergedByCid.set(topic.cid, client.activeChannels[topic.cid] || topic);
                    }
                    for (const topic of queriedTopics) {
                      const activeTopic = client.activeChannels[topic.cid] || topic;
                      activeTopic.initialized = true;
                      mergedByCid.set(activeTopic.cid, activeTopic);
                    }
                    existingChannel.state.topics = Array.from(mergedByCid.values());
                  }
                  return;
                } catch {
                  // Fall back to watch() when a server/mock does not implement topic parent_cid query.
                }
              }
              await existingChannel.watch();
            };

            void hydrateAcceptedTopics()
              .then(() => {
                void ensureAcceptedChannelReady(0);
                // Notify React hooks (useTopicGroupUpdates) that topics have been loaded
                existingChannel._callChannelListeners({
                  type: 'channel.updated',
                  cid: existingChannel.cid,
                  channel: existingChannel.data,
                } as any);
                // Also trigger channel list re-render
                setChannels((p) => [...p]);
              })
              .catch((err) => {
                console.error('Failed to hydrate team topics after invite accepted:', err);
              })
              .finally(() => {
                topicInviteRefreshInFlightRef.current.delete(eventCid);
              });
          }
        }

        // If the channel is NOT in the list yet (e.g. user just joined a public channel
        // from search, or another device accepted an invite before this tab hydrated it),
        // add it — parsing channel_type/channel_id from eventCid when omitted by Bellboy.
        if (eventCid) {
          setChannels((prev) => {
            if (prev.some((c) => c.cid === eventCid)) return prev; // already in list
            const colonIdx = eventCid.indexOf(':');
            const parsedType = colonIdx > 0 ? eventCid.slice(0, colonIdx) : undefined;
            const parsedId = colonIdx > 0 && colonIdx < eventCid.length - 1 ? eventCid.slice(colonIdx + 1) : undefined;
            const type = event.channel?.type || (event as Record<string, unknown>).channel_type || parsedType;
            const id = event.channel?.id || (event as Record<string, unknown>).channel_id || parsedId;
            if (!type || !id) return prev;
            const channelInstance = client.channel(type as string, id as string);
            if (channelInstance.state && event.member) {
              const current = channelInstance.state.membership as Record<string, unknown> | undefined;
              const incoming = event.member as Record<string, unknown>;
              const normalizedRole = incoming.channel_role === 'pending' ? 'member' : incoming.channel_role;
              if (current?.channel_role !== normalizedRole || current?.created_at !== incoming.created_at) {
                channelInstance.state.membership = {
                  ...current,
                  ...incoming,
                  ...(normalizedRole ? { channel_role: normalizedRole } : {}),
                } as unknown as Record<string, unknown>;
              }
            }
            // Watch if not initialized so we get full state, then ensure MLS Welcome join
            if (!channelInstance.initialized) {
              channelInstance.watch().then(() => {
                const mgr = (client as any).encryptionManager;
                if (
                  ((event as Record<string, unknown>).mls_enabled === true || channelInstance.data?.mls_enabled === true) &&
                  mgr?.initialized &&
                  channelInstance.cid &&
                  (!mgr.ownsE2eeGroup?.(channelInstance.cid) || mgr.getE2eeState?.(channelInstance.cid)?.state !== 'ready')
                ) {
                  void mgr
                    .ensureChannelReady(channelInstance.type, channelInstance.id, channelInstance.cid, {
                      source: 'invite_accepted',
                    })
                    .catch(() => {});
                }
                setChannels((p) => [...p]);
              }).catch(() => {});
            }
            return [channelInstance, ...prev];
          });
        }
      }
    };

    // --- channel.topic.enabled / disabled / created / channel.pinned / channel.unpinned: force re-render so ChannelList toggles Accordion UI, inserts new topic, or updates pinned channels ---
    const handleGenericUpdate = (event: Event) => {
      setChannels((prev) => [...prev]);
    };

    const publishCurrentChannels = () => {
      const nextRevision = getChannelListRevision(orderChannels(channelsRef.current));
      if (nextRevision === renderedRevisionRef.current) return;

      renderedRevisionRef.current = nextRevision;
      // Offline replay updates canonical timestamps without message.new callbacks.
      // Stable sort keeps equal/missing timestamps in their existing order. The
      // ChannelList renderer still owns pinned/pending grouping.
      setChannels((previous) => [...previous]);
    };
    // --- sync.completed: publish in-place state changes and restore recency order ---
    // applySyncResult() mutates channel.state directly without dispatching events,
    // so React.memo'd ChannelRow components won't re-render. This ensures they do.
    const handleSyncCompleted = () => {
      const active = activeChannelRef.current;
      if (active && !active.disconnected) {
        const chState = active.state as unknown as Record<string, unknown> | undefined;
        const activeRole = active.state?.membership?.channel_role as string | undefined;
        const isBannedInActive = Boolean(active.state?.membership?.banned);
        const isBlockedInActive = isDirectChannel(active) && Boolean(active.state?.membership?.blocked);
        const isInactiveInvite = isPendingMember(activeRole) || activeRole === 'rejected' || activeRole === 'skipped';

        if (!isBannedInActive && !isBlockedInActive && !isInactiveInvite) {
          if ((chState?.unreadCount as number) > 0) {
            active.markRead().catch(() => {});
            if (chState) chState.unreadCount = 0;
          }
        }
      }

      publishCurrentChannels();
    };

    const sub1 = client.on('message.new', handleNewMessage);
    const sub2 = client.on('channel.deleted', handleChannelDeleted);
    const sub3 = client.on('member.removed', handleMemberRemoved);
    const sub4 = client.on('channel.created', (event) => {
      const isCreator = event.user?.id === client.userID || event.user_id === client.userID;
      handleChannelCreated(event, !isCreator);
    });
    const sub5 = client.on('member.added', handleMemberAdded);
    const sub6 = client.on('notification.added_to_channel', handleMemberAdded);
    const sub7 = client.on('notification.invite_rejected', handleMemberRemoved);
    const sub8 = client.on('notification.invite_accepted', handleMemberUpdated);
    const sub9 = client.on('channel.topic.enabled', handleGenericUpdate);
    const sub10 = client.on('channel.topic.disabled', handleGenericUpdate);
    const sub11 = client.on('channel.topic.created', handleGenericUpdate);
    const sub12 = client.on('channel.pinned', handleGenericUpdate);
    const sub13 = client.on('channel.unpinned', handleGenericUpdate);
    const sub14 = client.on('notification.invite_messaging_skipped', handleMemberUpdated);
    // When a user joins a public channel (action='join'), the server sends member.joined
    // instead of notification.invite_accepted — handle it to re-group the channel list
    const sub15 = client.on('member.joined', handleMemberUpdated);
    const sub16 = client.on('sync.completed', handleSyncCompleted);
    const sub17 = client.on('notification.channel_deleted', handleChannelDeleted);
    // Durable MLS/cache publication can finish after a metadata refresh or run
    // independently of global sync. These callbacks only read current state.
    const sub18 = client.on('e2ee.post_join_sync', publishCurrentChannels);
    const sub19 = client.on('e2ee.sync_state', publishCurrentChannels);
    const sub20 = client.on('connection.recovered', handleSyncCompleted);
    const sub21 = client.on('e2ee.local_messages_loaded', publishCurrentChannels);
    const sub22 = client.on('sync.failed', publishCurrentChannels);
    const sub23 = client.on('e2ee.message_decrypted', publishCurrentChannels);
    const sub23b = client.on('e2ee.message_terminal_unavailable' as any, publishCurrentChannels);
    const sub24 = client.on('message.updated', publishCurrentChannels);
    const sub25 = client.on('channels.queried', publishCurrentChannels);
    const sub26 = client.on('channel.updated', handleGenericUpdate);
    const sub27 = client.on('contacts.blocked_updated' as any, handleGenericUpdate);

    return () => {
      sub1.unsubscribe();
      sub2.unsubscribe();
      sub3.unsubscribe();
      sub4.unsubscribe();
      sub5.unsubscribe();
      sub6.unsubscribe();
      sub7.unsubscribe();
      sub8.unsubscribe();
      sub9.unsubscribe();
      sub10.unsubscribe();
      sub11.unsubscribe();
      sub12.unsubscribe();
      sub13.unsubscribe();
      sub14.unsubscribe();
      sub15.unsubscribe();
      sub16.unsubscribe();
      sub17.unsubscribe();
      sub18.unsubscribe();
      sub19.unsubscribe();
      sub20.unsubscribe();
      sub21.unsubscribe();
      sub22.unsubscribe();
      sub23.unsubscribe();
      sub23b.unsubscribe();
      sub24.unsubscribe();
      sub25.unsubscribe();
      sub26.unsubscribe();
      sub27.unsubscribe();
    };
  }, [client, setChannelsRaw, setActiveChannel, sortByRecency]);
}
