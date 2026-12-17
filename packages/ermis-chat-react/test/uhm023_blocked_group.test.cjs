const test = require('node:test');
const assert = require('node:assert/strict');

const {
  getLastMessagePreview,
  getChannelMessageTime,
  getChannelListTime,
  isQuotedMessageFromBlockedUser,
  shouldRefreshChannelInfoAttachmentsForEvent,
} = require('../dist/index.cjs');

test('uhm-023: getLastMessagePreview skips blocked user messages in group and restores after unblock', () => {
  const blocked = new Set(['user-b']);
  const mockClient = {
    userID: 'user-a',
    state: {
      users: {
        'user-b': { id: 'user-b', name: 'Blocked B' },
        'user-c': { id: 'user-c', name: 'Carol' },
      },
    },
    isUserBlocked: (id) => blocked.has(id),
  };

  const groupChannel = {
    cid: 'team:grp-1',
    type: 'team',
    data: { name: 'Team E2EE', mls_enabled: true },
    getClient: () => mockClient,
    state: {
      members: {
        'user-a': { user_id: 'user-a', user: { id: 'user-a', name: 'Alice' } },
        'user-b': { user_id: 'user-b', user: { id: 'user-b', name: 'Blocked B' } },
        'user-c': { user_id: 'user-c', user: { id: 'user-c', name: 'Carol' } },
      },
      latestMessages: [
        {
          id: 'm1',
          type: 'regular',
          text: 'Hello from Carol',
          user_id: 'user-c',
          user: { id: 'user-c', name: 'Carol' },
          created_at: '2026-12-17T10:00:00.000Z',
        },
        {
          id: 'm2',
          type: 'regular',
          text: 'Spam from Blocked B',
          user_id: 'user-b',
          user: { id: 'user-b', name: 'Blocked B' },
          created_at: '2026-12-17T10:01:00.000Z',
        },
      ],
    },
  };

  const whileBlocked = getLastMessagePreview(groupChannel, 'user-a');
  assert.equal(whileBlocked.text, 'Hello from Carol');
  assert.equal(whileBlocked.user, 'Carol');

  // When only blocked messages exist, preview must be empty (never leak blocked text)
  const onlyBlockedChannel = {
    ...groupChannel,
    state: {
      ...groupChannel.state,
      latestMessages: [groupChannel.state.latestMessages[1]],
    },
  };
  assert.equal(getLastMessagePreview(onlyBlockedChannel, 'user-a').text, '');

  // After unblock, B's message immediately reappears in preview (matching DM uhm-007)
  blocked.delete('user-b');
  const afterUnblock = getLastMessagePreview(groupChannel, 'user-a');
  assert.equal(afterUnblock.text, 'Spam from Blocked B');
  assert.equal(afterUnblock.user, 'Blocked B');
});

test('uhm-023: group preview & sort activity skip blocked user, exempt system messages, preserve deleted fallback, and restore on unblock', () => {
  const blocked = new Set(['user-b']);
  const mockClient = {
    userID: 'user-a',
    state: {
      users: {
        'user-b': { id: 'user-b', name: 'Blocked B' },
        'user-c': { id: 'user-c', name: 'Carol' },
      },
    },
    activeChannels: {},
    isUserBlocked: (id) => blocked.has(id),
  };

  const t0 = '2026-12-17T09:00:00.000Z';
  const t1 = '2026-12-17T10:00:00.000Z';
  const t2 = '2026-12-17T10:05:00.000Z';
  const t3 = '2026-12-17T10:06:00.000Z';

  const groupChannel = {
    cid: 'team:grp-sort',
    type: 'team',
    data: { name: 'Team Sort', created_at: t0, last_message_at: t2, mls_enabled: true },
    getClient: () => mockClient,
    state: {
      last_message_at: t2,
      members: {
        'user-a': { user_id: 'user-a', user: { id: 'user-a', name: 'Alice' } },
        'user-b': { user_id: 'user-b', user: { id: 'user-b', name: 'Blocked B' } },
        'user-c': { user_id: 'user-c', user: { id: 'user-c', name: 'Carol' } },
      },
      latestMessages: [
        {
          id: 'm1',
          type: 'regular',
          text: 'Carol visible message',
          user_id: 'user-c',
          user: { id: 'user-c', name: 'Carol' },
          created_at: t1,
        },
        {
          id: 'm2',
          type: 'regular',
          text: 'Blocked B message',
          user_id: 'user-b',
          user: { id: 'user-b', name: 'Blocked B' },
          created_at: t2,
        },
      ],
    },
  };
  mockClient.activeChannels[groupChannel.cid] = groupChannel;

  // Sort activity time must NOT jump to blocked user's timestamp (t2); stays at Carol's t1.
  assert.equal(getChannelMessageTime(groupChannel), Date.parse(t1));
  assert.equal(getChannelListTime(groupChannel), Date.parse(t1));

  // System messages remain visible & advance activity even if user_id matches blocked user.
  const withSystemMsg = {
    ...groupChannel,
    state: {
      ...groupChannel.state,
      latestMessages: [
        ...groupChannel.state.latestMessages,
        {
          id: 'm3-sys',
          type: 'system',
          text: '1 user-b joined the channel',
          user_id: 'user-b',
          user: { id: 'user-b', name: 'Blocked B' },
          created_at: t3,
        },
      ],
    },
  };
  assert.equal(getChannelMessageTime(withSystemMsg), Date.parse(t3));
  assert.ok(String(getLastMessagePreview(withSystemMsg, 'user-a').text).length > 0);

  // Deleted non-blocked message still renders deleted fallback instead of blanking out.
  const deletedThenBlocked = {
    ...groupChannel,
    state: {
      ...groupChannel.state,
      latestMessages: [
        {
          id: 'm1-del',
          type: 'regular',
          display_type: 'deleted',
          text: '',
          user_id: 'user-c',
          user: { id: 'user-c', name: 'Carol' },
          created_at: t1,
        },
        groupChannel.state.latestMessages[1],
      ],
    },
  };
  assert.equal(
    getLastMessagePreview(deletedThenBlocked, 'user-a', { deletedMessageLabel: 'Deleted' }).text,
    'Deleted',
  );

  // Unblocking user-b immediately restores sort activity to t2.
  blocked.delete('user-b');
  assert.equal(getChannelMessageTime(groupChannel), Date.parse(t2));
  assert.equal(getChannelListTime(groupChannel), Date.parse(t2));
});

test('uhm-023: quoted reply preview masks blocked author in group/topic, preserves DM & system, and restores on unblock', () => {
  const blocked = new Set(['user-b']);
  const mockClient = { isUserBlocked: (id) => blocked.has(id) };
  const quotedFromB = { id: 'q1', type: 'regular', user_id: 'user-b', user: { id: 'user-b' }, text: 'Secret' };
  const quotedFromC = { id: 'q2', type: 'regular', user_id: 'user-c', user: { id: 'user-c' }, text: 'Public' };
  const quotedSystem = { id: 'q3', type: 'system', user_id: 'user-b', text: 'System notice' };

  assert.equal(isQuotedMessageFromBlockedUser(quotedFromB, { type: 'team' }, mockClient), true);
  assert.equal(isQuotedMessageFromBlockedUser(quotedFromB, { type: 'topic' }, mockClient), true);
  assert.equal(isQuotedMessageFromBlockedUser(quotedFromC, { type: 'team' }, mockClient), false);
  assert.equal(isQuotedMessageFromBlockedUser(quotedSystem, { type: 'team' }, mockClient), false);
  assert.equal(isQuotedMessageFromBlockedUser(quotedFromB, { type: 'messaging' }, mockClient), false);

  blocked.delete('user-b');
  assert.equal(isQuotedMessageFromBlockedUser(quotedFromB, { type: 'team' }, mockClient), false);
});

test('uhm-005: shouldRefreshChannelInfoAttachmentsForEvent refreshes on www. URLs and channel truncate events', () => {
  assert.equal(
    shouldRefreshChannelInfoAttachmentsForEvent({
      type: 'message.new',
      message: { text: 'Check www.ermis.network/demo now', status: 'received' },
    }),
    true,
  );
  assert.equal(
    shouldRefreshChannelInfoAttachmentsForEvent({ type: 'channel.truncate' }),
    true,
  );
  assert.equal(
    shouldRefreshChannelInfoAttachmentsForEvent({ type: 'chat_dm.deleted_for_everyone' }),
    true,
  );
});
