const test = require('node:test');
const assert = require('node:assert/strict');
require('fake-indexeddb/auto');
const { ErmisChat, IndexedDBEncryptionStorage } = require('../dist/index.cjs');

function clientFixture() {
  const client = new ErmisChat('fixture', 'project', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client._setUser({ id: 'owner', name: 'Owner' });
  return client;
}

test('BUG-WEB-NEW-CHANNEL-INVENTORY-SCOPE-01: _includeSessionReadiness adds mid-session created E2EE channel to _sessionE2eeInventoryScopes', () => {
  const client = clientFixture();
  const owner = client._sessionReadinessOwner();
  const ticket = owner.progress.begin();
  owner.progress.finish(ticket, new Map([['team:old-1', 'team:old-1']]), () => {});
  owner.progress.record('team:old-1', 'ready');

  assert.equal(client._sessionE2eeInventoryScopes().has('team:old-1'), true);
  assert.equal(client._sessionE2eeInventoryScopes().has('team:new-1'), false);

  // Mid-session created channel registers into inventory immediately without losing ready count.
  client._includeSessionReadiness('team:new-1', 'team:new-1');
  assert.equal(client._sessionE2eeInventoryScopes().has('team:new-1'), true);
  assert.equal(owner.progress.snapshot().total_channels, 2);
  assert.equal(owner.progress.snapshot().ready_channels, 1);

  // Adding a child topic sharing the parent scope preserves shared scope weight cleanly.
  client._includeSessionReadiness('topic:new-1-sub', 'team:new-1');
  assert.equal(owner.progress.snapshot().total_channels, 3);
  owner.progress.record('team:new-1', 'ready');
  assert.equal(owner.progress.snapshot().ready_channels, 3);
  assert.equal(owner.progress.snapshot().status, 'done');
});

test('BUG-WEB-PARENT-TOPIC-SIDEBAR-PREVIEW-01: _hydrateTopicPreviewsFromLocalCache hydrates encrypted topic preview once encryptionManager initializes', async () => {
  const client = clientFixture();
  const dispatched = [];
  client.on('e2ee.local_messages_loaded', (ev) => dispatched.push(ev));

  const parent = client.channel('team', 'parent-1');
  const topic = client.channel('topic', 'topic-1', { parent_cid: parent.cid, mls_enabled: true });
  topic.state.addMessagesSorted([{
    id: 'msg-enc-1',
    cid: topic.cid,
    text: '',
    content_type: 'mls',
    mls_ciphertext: [1, 2, 3],
    created_at: '2026-12-08T10:00:00Z',
  }]);
  topic._hydrateE2eeMessagesFromLocalCache = async (msgs) => msgs.map((m) => ({
    ...m,
    text: 'decrypted-topic-preview',
    content_type: 'standard',
    e2ee_status: undefined,
  }));
  parent.state.topics = [topic];

  // Before encryptionManager initializes, calling helper is a safe no-op.
  parent._hydrateTopicPreviewsFromLocalCache();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(topic.state.latestMessages[0].text, '');
  assert.equal(dispatched.length, 0);

  // Once encryptionManager is initialized, cached topic previews hydrate immediately.
  client.encryptionManager = { initialized: true };
  parent._hydrateTopicPreviewsFromLocalCache();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(topic.state.latestMessages[0].text, 'decrypted-topic-preview');
  assert.equal(topic.state.latestMessages[0].content_type, 'standard');
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].cid, topic.cid);
});

test('PERF-WEB-BATCH-01: saveApplicationReceiveBatchCheckpoint commits N messages under 1 provider CAS and aborts atomically on conflict', async () => {
  const userId = `batch-u-${Date.now()}`;
  const deviceId = 'web-batch-1';
  const cid = 'team:proj:batch-room';
  const storage = new IndexedDBEncryptionStorage(userId);
  await storage.saveIdentity(userId, deviceId, new Uint8Array([1, 2, 3]));
  await storage.saveProviderState(userId, deviceId, new Uint8Array([10, 11]), {
    expected_revision: null,
    next_revision: 'rev-1',
  });

  const msgs = Array.from({ length: 20 }, (_, i) => ({
    id: `batch-msg-${i + 1}`,
    cid,
    text: `hello-${i + 1}`,
    content_type: 'standard',
    user_id: 'sender-1',
    created_at: `2026-12-08T14:00:${String(i).padStart(2, '0')}Z`,
    mls_ciphertext_hash: `hash-${i + 1}`,
    mls_application_checkpoint_version: 1,
  }));

  const cp = {
    user_id: userId,
    device_id: deviceId,
    provider_bytes: new Uint8Array([20, 21, 22]),
    provider_write_guard: { expected_revision: 'rev-1', next_revision: 'rev-2' },
    messages: msgs,
  };
  await storage.saveApplicationReceiveBatchCheckpoint(cp);
  assert.equal(await storage.verifyApplicationReceiveBatchCheckpoint(cp), true);
  const loaded = await storage.getMessages(cid, 50);
  assert.equal(loaded.length, 20);

  // Conflict on 2nd message (already tombstoned deleted) must abort ENTIRE batch atomically,
  // leaving provider_bytes and provider_revision untouched at rev-2!
  await storage.saveMessage({
    id: 'batch-deleted-2',
    cid,
    text: '',
    display_type: 'deleted',
    content_type: 'standard',
    created_at: '2026-12-08T14:01:00Z',
  });
  await assert.rejects(
    () => storage.saveApplicationReceiveBatchCheckpoint({
      user_id: userId,
      device_id: deviceId,
      provider_bytes: new Uint8Array([99, 99, 99]),
      provider_write_guard: { expected_revision: 'rev-2', next_revision: 'rev-3' },
      messages: [
        { id: 'batch-ok-1', cid, text: 'must-rollback', content_type: 'standard', created_at: '2026-12-08T14:01:01Z', mls_ciphertext_hash: 'h-ok' },
        { id: 'batch-deleted-2', cid, text: 'overwrite-deleted', content_type: 'standard', created_at: '2026-12-08T14:01:02Z', mls_ciphertext_hash: 'h-del' },
      ],
    }),
    (err) => err?.code === 'application_receive_conflict',
  );
  assert.equal(await storage.loadMessage('batch-ok-1'), null);
  const prov = await storage.loadProviderCheckpoint(userId, deviceId);
  assert.equal(prov.revision, 'rev-2');
});

test('BUG-WEB-BATCH-CURSOR-CLOBBER-01: _processChannelEvents advances processedEventCursor to last batched event', async () => {
  const { EncryptionManager } = require('../dist/encryption/index.cjs');
  const cid = 'team:cursor-batch-1';
  const calls = [];
  const fakeManager = Object.create(EncryptionManager.prototype);
  fakeManager.storage = {
    loadPendingE2eeSnapshots: async () => [],
    savePendingE2eeSnapshots: async () => {},
  };
  fakeManager._pendingRouteCidsForScope = () => [];
  fakeManager._dedupePendingSnapshots = (x) => x;
  fakeManager._eventRouteCid = (ev, scopeCid) => ev.cid || scopeCid;
  fakeManager._getEventCreatedAt = (ev) => ev.created_at;
  fakeManager._eventCursorFromEnvelope = (ev) => ({ created_at: ev.created_at, event_id: ev.event_id });
  fakeManager._resolveMessageE2eeGroupId = (_msg, scopeCid) => scopeCid;
  fakeManager._publishDecryptedMessages = () => {};
  fakeManager.decryptApplicationMessages = async (_routeCid, msgs) => {
    calls.push(msgs.map((m) => m.id));
    return { decrypted: msgs, buffered: [] };
  };

  const events = Array.from({ length: 10 }, (_, i) => ({
    type: 'application',
    cid,
    event_id: `ev-${String(i + 1).padStart(2, '0')}`,
    created_at: `2026-12-08T15:00:${String(i).padStart(2, '0')}.000000Z`,
    data: {
      id: `msg-${i + 1}`,
      cid,
      content_type: 'mls',
      mls_epoch: 2,
      mls_ciphertext: [1, 2, 3],
      created_at: `2026-12-08T15:00:${String(i).padStart(2, '0')}.000000Z`,
    },
  }));

  const startedCursor = { created_at: '2026-12-08T14:59:59.000000Z', event_id: '00000000-0000-0000-0000-000000000000' };
  const result = await fakeManager._processChannelEvents(cid, events, startedCursor);

  assert.equal(calls.length, 1, 'all 10 contiguous MLS application events must coalesce into 1 batch');
  assert.equal(calls[0].length, 10);
  assert.equal(result.processedEvents, 10);
  assert.deepEqual(result.processedEventCursor, {
    created_at: '2026-12-08T15:00:09.000000Z',
    event_id: 'ev-10',
  });
});

test('SH-WEB-01: _isSupersededApplicationProjection skips stale edit/deleted rows without overwriting or failing cross-cid', () => {
  const { EncryptionManager } = require('../dist/encryption/index.cjs');
  const m = Object.create(EncryptionManager.prototype);
  const cid = 'team:sh-web-01';

  assert.equal(m._isSupersededApplicationProjection(null, cid, { id: 'm1', last_event_seq: 1 }), false);
  assert.equal(
    m._isSupersededApplicationProjection({ id: 'm1', cid, display_type: 'deleted', last_event_seq: 5 }, cid, { id: 'm1', last_event_seq: 10 }),
    true,
  );
  assert.equal(
    m._isSupersededApplicationProjection({ id: 'm1', cid, last_event_seq: 10 }, cid, { id: 'm1', last_event_seq: 4 }),
    true,
  );
  assert.equal(
    m._isSupersededApplicationProjection({ id: 'm1', cid, last_event_seq: 10 }, cid, { id: 'm1', last_event_seq: 10 }),
    false,
  );
  assert.equal(
    m._isSupersededApplicationProjection({ id: 'm1', cid: 'team:other', display_type: 'deleted', last_event_seq: 10 }, cid, { id: 'm1', last_event_seq: 1 }),
    false,
  );
});

test('SH-WEB-02: _isForwardSecrecyConsumedError quarantines terminal past-key errors without buffering forever', async () => {
  const { EncryptionManager } = require('../dist/encryption/index.cjs');
  const m = Object.create(EncryptionManager.prototype);
  for (const msg of [
    'TooDistantInThePast',
    'EpochTooOld',
    'NoPastEpochData',
    'The message is from an epoch too far in the past.',
    'Generation is too old to be processed.',
    'CannotDecryptOwnMessage',
    'Cannot decrypt own messages.',
    'SecretReuseError',
    'The requested secret was deleted to preserve forward secrecy',
  ]) {
    assert.equal(m._isForwardSecrecyConsumedError(msg), true, `expected terminal: ${msg}`);
  }
  assert.equal(m._isForwardSecrecyConsumedError('WrongEpoch'), false);

  const cid = 'team:sh-web-02';
  const issues = [];
  m._captureSyncScopeGuard = () => () => {};
  m._providerPersistenceUncertain = false;
  m._groupGenerations = new Map([[cid, { group_generation: 0 }]]);
  m.groups = new Map([[cid, { epoch: () => 9 }]]);
  m._decryptedMsgIds = new Set();
  m._waterfallSummaryLogKeys = new Map();
  m._expectedDecryptLogKeys = new Map();
  m.storage = { loadMessage: async () => null };
  m._restoreInstalledGroupOnDemand = async () => {};
  m._isEncryptionProcessingBlockedForRoute = () => false;
  m._resolveMessageE2eeGroupId = (_msg, g) => g;
  m._partialWelcomeJoin = null;
  m._cachedMessageMatchesEnvelope = () => false;
  m._messageVersionKey = (msg) => msg.id;
  m._safeGroupEpoch = () => 9;
  m._shouldLogThrottled = () => false;
  m._logExpectedDecryptFailureOnce = () => {};
  m._recordRepairIssue = async (_cid, msg, reason) => { issues.push([msg.id, reason]); };
  m._receiveApplicationCheckpoint = async () => { throw new Error('MLS decrypt failed: TooDistantInThePast'); };

  const res = await m.decryptApplicationMessages(cid, [{
    id: 'past-msg-1',
    cid,
    mls_epoch: 7,
    mls_ciphertext: new Uint8Array([1, 2, 3]),
    created_at: '2026-12-09T05:00:00Z',
  }]);
  assert.equal(res.decrypted.length, 0);
  assert.equal(res.buffered.length, 0, 'terminal past-key message must NOT be buffered forever');
  assert.deepEqual(issues, [['past-msg-1', 'forward_secrecy_consumed']]);
});

test('SH-WEB-03: _scheduleAutoHeal caps probes at 3, escalates reconcileMlsRecovery on attempt >= 2, and skips manual_intervention_required', async () => {
  const { EncryptionManager } = require('../dist/encryption/index.cjs');
  const m = Object.create(EncryptionManager.prototype);
  const cid = 'team:sh-web-03';
  const manualCid = 'team:sh-web-03-manual';
  m.initialized = true;
  m._providerPersistenceUncertain = false;
  m._groupGenerations = new Map();
  m._recoveryControls = new Map([[manualCid, { recovery_action: 'manual_intervention_required' }]]);
  m._lastSyncStates = new Map([
    [cid, { cid, status: 'needs_retry', needs_retry: true, error: 'protocol_replay_failed' }],
    [manualCid, { cid: manualCid, status: 'needs_retry', needs_retry: true, error: 'manual_intervention_required' }],
  ]);
  m._autoHealState = null;
  m._captureMlsCleanupScope = () => () => {};
  m.getSyncState = (c) => m._lastSyncStates.get(c) || null;
  m.getE2eeState = () => ({ state: 'repairing' });

  assert.equal(m._isAutoHealableScope(manualCid), false);
  assert.equal(m._isAutoHealableScope(cid), true);

  // Patch backoff to 5ms for deterministic fast test
  const origBackoff = EncryptionManager._AUTO_HEAL_BACKOFF_MS;
  EncryptionManager._AUTO_HEAL_BACKOFF_MS = [5, 5, 5];
  const calls = [];
  m.reconcileMlsRecovery = async () => { calls.push('reconcile'); };
  m.sync = async () => {
    calls.push('sync');
    // Simulate still stuck so next probe arms until cap (3)
    m._scheduleAutoHeal([cid, manualCid]);
  };
  try {
    m._scheduleAutoHeal([cid, manualCid]);
    await new Promise((r) => setTimeout(r, 120));
    assert.deepEqual(calls, ['sync', 'reconcile', 'sync', 'reconcile', 'sync']);
    assert.equal(m._autoHealState.attempts, 3);
    assert.equal(m._autoHealState.timer, undefined);
    // 4th schedule in same session must be a no-op
    m._scheduleAutoHeal([cid]);
    assert.equal(m._autoHealState.timer, undefined);
    // Transport online transition resets budget
    m._channelEvidenceWasOffline = true;
    m._channelEvidenceObservations = new Map();
    m.noteRecoveryTransportState(true);
    assert.equal(m._autoHealState, null);
  } finally {
    m._resetAutoHealState();
    EncryptionManager._AUTO_HEAL_BACKOFF_MS = origBackoff;
  }
});
