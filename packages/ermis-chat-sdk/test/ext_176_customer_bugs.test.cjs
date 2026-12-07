const assert = require('node:assert/strict');
const test = require('node:test');
const { ErmisChat, EncryptionManager } = require('../dist/index.cjs');

test('Bug 1: disjoint newer latest-page snapshot replaces stale confirmed window while preserving pending local messages', () => {
  const client = new ErmisChat('fixture', 'fixture', 'https://fixture.invalid', { browser: false });
  client.userID = 'alice';
  client.logger = () => {};
  const channel = client.channel('team', 'bug1-gap');

  const mk = (seq, extra = {}) => ({
    id: `m-${seq}`,
    cid: channel.cid,
    text: `msg #${seq}`,
    msg_seq: seq,
    created_at: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
    user: { id: 'bob' },
    ...extra,
  });

  // Initial page #1..#3 plus a local unsent message
  channel.state.addMessagesSorted([mk(1), mk(2), mk(3)], false, true, true, 'latest');
  channel.state.addMessageSorted(
    {
      id: 'local-pending',
      cid: channel.cid,
      text: 'sending...',
      status: 'sending',
      created_at: new Date(1_700_000_099_000).toISOString(),
      user: { id: 'alice' },
    },
    true,
    true,
    'latest',
  );
  assert.deepEqual(
    channel.state.latestMessages.map((m) => m.id),
    ['m-1', 'm-2', 'm-3', 'local-pending'],
  );

  // Disjoint newer latest page #41..#43 (simulating >1 page missed while idle/disconnected)
  channel.state.addMessagesSorted([mk(41), mk(42), mk(43)], false, true, true, 'latest');
  assert.deepEqual(
    channel.state.latestMessages.map((m) => m.id),
    ['m-41', 'm-42', 'm-43', 'local-pending'],
  );

  // Older pagination page #38..#40 MUST prepend cleanly (NOT wipe #41..#43)
  channel.state.addMessagesSorted([mk(38), mk(39), mk(40)], false, true, true, 'latest');
  assert.deepEqual(
    channel.state.latestMessages.map((m) => m.id),
    ['m-38', 'm-39', 'm-40', 'm-41', 'm-42', 'm-43', 'local-pending'],
  );

  // Consecutive next message #44 MUST append without dropping #38..#43
  channel.state.addMessagesSorted([mk(44)], false, true, true, 'latest');
  assert.deepEqual(
    channel.state.latestMessages.map((m) => m.id),
    ['m-38', 'm-39', 'm-40', 'm-41', 'm-42', 'm-43', 'm-44', 'local-pending'],
  );

  // Overlapping refresh #43..#46 MUST merge cleanly without dropping #38..#42
  channel.state.addMessagesSorted([mk(43), mk(44), mk(45), mk(46)], false, true, true, 'latest');
  assert.deepEqual(
    channel.state.latestMessages.map((m) => m.id),
    ['m-38', 'm-39', 'm-40', 'm-41', 'm-42', 'm-43', 'm-44', 'm-45', 'm-46', 'local-pending'],
  );
});

test('Bug 3: _publishDecryptedMessages clears e2ee_status failed and dispatches e2ee.message_decrypted', () => {
  const client = new ErmisChat('fixture', 'fixture', 'https://fixture.invalid', { browser: false });
  client.userID = 'alice';
  client.logger = () => {};
  const channel = client.channel('team', 'bug3-live');
  channel.state.addMessageSorted(
    {
      id: 'm-enc-1',
      cid: channel.cid,
      text: '',
      content_type: 'mls',
      e2ee_status: 'failed',
      created_at: '2026-12-07T04:00:00.000Z',
      user: { id: 'bob' },
    },
    false,
    true,
    'latest',
  );

  const dispatched = [];
  client.dispatchEvent = (evt) => dispatched.push(evt);

  const mgr = new EncryptionManager();
  mgr.client = client;
  mgr.userId = 'alice';
  mgr._getActiveChannel = (cid) => (cid === channel.cid ? channel : null);

  mgr._publishDecryptedMessages([
    {
      id: 'm-enc-1',
      cid: channel.cid,
      user_id: 'bob',
      text: 'decrypted live plaintext',
      created_at: '2026-12-07T04:00:00.000Z',
    },
  ]);

  const msg = channel.state.latestMessages.find((m) => m.id === 'm-enc-1');
  assert.equal(msg.text, 'decrypted live plaintext');
  assert.equal(msg.content_type, 'standard');
  assert.equal(msg.e2ee_status, undefined);
  assert.ok(dispatched.some((e) => e.type === 'e2ee.post_join_sync' && e.cid === channel.cid));
  assert.ok(
    dispatched.some(
      (e) =>
        e.type === 'e2ee.message_decrypted' &&
        e.cid === channel.cid &&
        e.message?.id === 'm-enc-1' &&
        e.message?.text === 'decrypted live plaintext' &&
        e.message?.e2ee_status === undefined,
    ),
  );
});

test('Bug 5A: empty filtered scope_sync page with advancing next_cursor progresses without stalling', async () => {
  const mgr = new EncryptionManager();
  mgr.initialized = true;
  mgr.userId = 'alice';
  mgr.deviceId = 'dev-1';
  const cid = 'team:bug5a-filtered';
  const c0 = { created_at: '2026-12-07T03:00:00.000Z', event_id: '00000000-0000-0000-0000-000000000000' };
  const c1 = { created_at: '2026-12-07T03:05:00.000Z', event_id: '00000000-0000-0000-0000-000000000001' };

  let pageCalls = 0;
  const savedCursors = [];
  mgr.storage = {
    loadRemovedSyncCursor: async () => null,
    loadPendingE2eeSnapshots: async () => [],
    savePendingE2eeSnapshots: async () => {},
  };
  mgr._saveEncryptionSyncCheckpoint = async (checkpoint) => {
    if (checkpoint?.scopeCursors?.[cid]) savedCursors.push(checkpoint.scopeCursors[cid]);
  };
  mgr._flushPendingSnapshotsForScope = async () => ({ decrypted: [], pending: [] });
  mgr._emitSyncState = () => {};
  mgr.e2eeClient = {
    scopeSync: async (cursors) => {
      pageCalls += 1;
      if (pageCalls === 1) {
        assert.deepEqual(cursors[cid], c0);
        return { channels: { [cid]: { events: [], has_more: true, next_cursor: c1 } } };
      }
      assert.deepEqual(cursors[cid], c1);
      return { channels: { [cid]: { events: [], has_more: false, next_cursor: null } } };
    },
  };

  const state = await mgr._syncChannelFromCursorCore(cid, c0, 100);
  assert.equal(pageCalls, 2);
  assert.equal(state.status, 'ready');
  assert.equal(state.needs_retry, false);
  assert.deepEqual(savedCursors.at(-1), c1);
});
