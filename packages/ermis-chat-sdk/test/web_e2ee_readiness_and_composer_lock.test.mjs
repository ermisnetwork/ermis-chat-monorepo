import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import init, * as wasm from '../src/encryption/wasm/openmls_wasm.js';

const require = createRequire(import.meta.url);
const {
  ErmisChat,
  EncryptionManager,
  IndexedDBEncryptionStorage,
  sha256Hex,
} = require('../dist/index.cjs');

globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange = IDBKeyRange;

const wasmBytes = fs.readFileSync(new URL('../src/encryption/wasm/openmls_wasm_bg.wasm', import.meta.url));
await init({ module_or_path: wasmBytes });
wasm.init();
const wasmSha = sha256Hex(wasmBytes);

let fixtureSeq = 0;

const START_CURSOR = {
  created_at: '2026-12-01T00:00:00.000Z',
  event_id: '00000000-0000-4000-8000-000000000000',
};

function makeApplicationEnvelope(group, provider, identity, { cid, msgId, text, msgSeq, createdAt, senderId }) {
  const payload = JSON.stringify({ text });
  const ct = group.create_message(provider, identity, new TextEncoder().encode(payload));
  return {
    id: msgId,
    cid,
    user_id: senderId,
    content_type: 'mls',
    type: 'regular',
    mls_ciphertext: new Uint8Array(ct),
    mls_epoch: Number(group.epoch()),
    group_generation: 0,
    msg_seq: msgSeq,
    last_event_seq: msgSeq,
    created_at: createdAt,
  };
}

async function waitUntil(predicate, timeoutMs = 3000, intervalMs = 15) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return Boolean(predicate());
}

/**
 * Creates a real sharded-v2 EncryptionManager fixture with `count` active E2EE channels
 * joined via real OpenMLS Welcomes from a peer sender.
 */
async function createShardedFixture(count) {
  const seq = ++fixtureSeq;
  const user = `rdy-user-${seq}`;
  const device = `rdy-dev-${seq}`;
  const storage = new IndexedDBEncryptionStorage(user);
  const client = new ErmisChat('test-key', 'test-project', 'https://fixture.test', { browser: false, logger: () => {} });
  client.userID = user;
  client.deviceId = device;
  client.user = { id: user, name: 'Owner' };

  const peerProvider = new wasm.Provider();
  const peerIdentity = new wasm.Identity(peerProvider, 'peer-alice');
  const peerGroups = new Map();

  const rxProvider = new wasm.Provider();
  const rxIdentity = new wasm.Identity(rxProvider, user);
  const rxIdentityBytes = new Uint8Array(rxIdentity.to_bytes());
  const cids = [];

  for (let i = 0; i < count; i++) {
    const cid = `team:rdy-${seq}-ch-${i}`;
    cids.push(cid);
    const kp = rxIdentity.key_package(rxProvider);
    const pg = wasm.Group.create_with_cid(peerProvider, peerIdentity, cid);
    const add = pg.add_members(peerProvider, peerIdentity, [kp]);
    pg.merge_pending_commit(peerProvider);
    const tree = pg.export_ratchet_tree();
    const rg = wasm.Group.join_with_welcome(rxProvider, add.welcome, tree);
    rg.save_state(rxProvider);
    pg.save_state(peerProvider);
    peerGroups.set(cid, pg);
    add.free();
    try { kp.free(); } catch { /* consumed */ }
    rg.free();
  }

  const v1ProviderBytes = new Uint8Array(rxProvider.to_bytes());
  const initialRevision = `rev-init-${seq}`;
  await storage.saveIdentityCheckpoint({
    user_id: user,
    device_id: device,
    provider_bytes: v1ProviderBytes,
    provider_write_guard: { expected_revision: null, next_revision: initialRevision },
    identity_bytes: rxIdentityBytes,
    expected_identity: null,
  });

  for (const cid of cids) {
    const [type, ...rest] = cid.split(':');
    const id = rest.join(':');
    const ch = client.channel(type, id);
    ch.initialized = true;
    ch.data = { cid, type, id, mls_enabled: true, member_capabilities: ['send-message'] };
    ch.state.membership = { user_id: user, channel_role: 'member', created_at: START_CURSOR.created_at };
    ch.state.members[user] = { user_id: user, channel_role: 'member', created_at: START_CURSOR.created_at };
    client.activeChannels[cid] = ch;
    await storage.saveGroupState(cid, {
      cid,
      group_generation: 0,
      group_id: null,
      current_epoch: 1,
      status: 'active',
      updated_at: Date.now(),
    });
    await storage.saveScopeSyncCursor(cid, START_CURSOR);
  }
  rxIdentity.free();
  rxProvider.free();

  const events = [];
  const origDispatch = client.dispatchEvent.bind(client);
  client.dispatchEvent = (ev) => {
    events.push(ev);
    return origDispatch(ev);
  };

  const m = new EncryptionManager();
  Object.assign(m, {
    storage,
    userId: user,
    deviceId: device,
    client,
    _injectedWasm: wasm,
    _wasmArtifactSha256: wasmSha,
    _epochArchiveEnabled: false,
  });
  await m._initWasm();
  assert.equal(m.isShardedStorageActive(), true, 'fixture must run in sharded v2 mode');
  m.identity = wasm.Identity.from_bytes(m._activeProvider, rxIdentityBytes);

  for (const cid of cids) {
    const marker = await storage.loadGroupState(cid);
    const grp = wasm.Group.load(m._activeProvider, cid);
    m.groups.set(cid, grp);
    m._groupGenerations.set(cid, marker);
    m.observeChannelE2ee({
      cid,
      group_generation: 0,
      group_id: null,
      epoch: 1,
      group_info: { status: 'ready', ready: true, epoch: 1, last_uploaded_at: null, refresh_requested: false },
      recovery: null,
    }, true);
  }

  m.initialized = true;
  m._armValidationAckRetry = () => {};
  m._queueChannelEvidence = () => {};
  m._queueGroupInfoValidationAck = () => {};
  m._captureVerifiedLkgBackup = async () => false;
  m._scheduleLkgBackup = () => {};
  m.safeArchiveCurrentEpochForCid = async () => {};
  m.e2eeClient = {
    uploadKeyPackages: async (body, operationId) => ({
      stored: body.key_packages.length,
      total_remaining: 50,
      batch_id: operationId,
      validation_version: 1,
    }),
    scopeSync: async (cursors) => ({
      channels: Object.fromEntries(
        Object.keys(cursors).map((cid) => [cid, { events: [], next_cursor: cursors[cid], has_more: false }]),
      ),
    }),
    discoverMlsRecovery: async () => ({ protocol_version: 1, capability: { protocol_version: 1 }, states: {} }),
    getGroupInfoPublicationMarker: async () => ({ marker: { group_generation: 0, epoch: 1, observed_hash: null } }),
  };
  client.encryptionManager = m;

  let msgCounter = 1;
  function encryptFromPeer(cid, text) {
    const pg = peerGroups.get(cid);
    const step = msgCounter++;
    return makeApplicationEnvelope(pg, peerProvider, peerIdentity, {
      cid,
      msgId: `00000000-0000-4000-9000-${String(seq * 1000 + step).padStart(12, '0')}`,
      text,
      msgSeq: step,
      createdAt: new Date(Date.UTC(2026, 11, 2, 0, 0, step)).toISOString(),
      senderId: 'peer-alice',
    });
  }

  return {
    user,
    device,
    storage,
    client,
    cids,
    m,
    events,
    encryptFromPeer,
    async close() {
      try { m.destroy(); } catch { /* ignore */ }
      for (const pg of peerGroups.values()) {
        try { pg.free(); } catch { /* ignore */ }
      }
      try { peerIdentity.free(); } catch { /* ignore */ }
      try { peerProvider.free(); } catch { /* ignore */ }
      try { await storage.close(); } catch { /* ignore */ }
    },
  };
}

// ============================================================
// Test #1: KeyPackage refill & sibling channel write must NOT break Ready on 20+ other channels
// ============================================================
test('#1: KeyPackage refill and sibling channel receive/send keep 20+ other sharded channels Ready', async () => {
  const h = await createShardedFixture(22);
  try {
    // Prove all 22 channels Ready (far exceeding the 6-slot _hotReadyScopes window)
    for (const cid of h.cids) {
      const snap = await h.m.refreshE2eeState(cid);
      assert.equal(snap.state, 'ready', `initial Ready failed for ${cid}: ${snap.reason}`);
      h.m._emitSyncState(h.m._makeSyncState(cid, 'ready', START_CURSOR, START_CURSOR));
    }
    for (const cid of h.cids) {
      assert.equal(h.m.getE2eeState(cid)?.state, 'ready');
    }

    const accountShaBefore = h.m._shardedAccountSha256;
    assert.ok(accountShaBefore, 'sharded account sha should be populated');

    // 1A: KeyPackage refill mutates account_bundle ONLY
    const uploadRes = await h.m._uploadKeyPackages(5);
    assert.equal(uploadRes.stored, 5);
    assert.notEqual(
      h.m._shardedAccountSha256,
      accountShaBefore,
      'KeyPackage refill must advance account_bundle sha256',
    );

    const droppedAfterKp = h.cids.filter((cid) => h.m.getE2eeState(cid)?.state !== 'ready');
    assert.deepEqual(
      droppedAfterKp,
      [],
      `KeyPackage refill invalidated ${droppedAfterKp.length}/22 channels (e.g. ${droppedAfterKp[0]}: ${JSON.stringify(h.m.getE2eeState(droppedAfterKp[0]))})`,
    );

    // 1B: Receive application message on sibling channel #0
    const ch0 = h.cids[0];
    const env = h.encryptFromPeer(ch0, 'hello-sibling-receive');
    const decrypted = await h.m._receiveApplicationCheckpoint(ch0, ch0, env);
    assert.equal(decrypted.text, 'hello-sibling-receive');

    const droppedAfterReceive = h.cids.slice(1).filter((cid) => h.m.getE2eeState(cid)?.state !== 'ready');
    assert.deepEqual(
      droppedAfterReceive,
      [],
      `Sibling receive invalidated ${droppedAfterReceive.length}/21 untouched channels`,
    );

    // 1C: Prepare application send on sibling channel #0 (monolithic pending_sends checkpoint + sharded delta sync)
    const msgId = crypto.randomUUID();
    const prepared = await h.m._prepareApplicationSend({
      message_id: msgId,
      cid: ch0,
      e2ee_group_id: ch0,
      channel_type: 'team',
      channel_id: ch0.slice(5),
      operation_kind: 'send',
      text: 'hello-sibling-send',
      payload: { text: 'hello-sibling-send' },
      retry_count: 0,
      status: 'sending',
      created_at: Date.now(),
      updated_at: Date.now(),
    });
    assert.ok(prepared.mls_ciphertext instanceof Uint8Array && prepared.mls_ciphertext.byteLength > 0);

    const droppedAfterSend = h.cids.slice(1).filter((cid) => h.m.getE2eeState(cid)?.state !== 'ready');
    assert.deepEqual(
      droppedAfterSend,
      [],
      `Sibling send invalidated ${droppedAfterSend.length}/21 untouched channels (first=${droppedAfterSend[0]}: ${JSON.stringify(h.m.getE2eeState(droppedAfterSend[0]))})`,
    );
  } finally {
    await h.close();
  }
});


// ============================================================
// Test #2: _wakeSubscribedReadyRevalidation & _requeueOwnedHotReadyFallback resilience (bounded <= 3)
// ============================================================
test('#2: subscribed revalidation & hot-ready fallback recover from transient errors with bounded retry <= 3', async () => {
  const h = await createShardedFixture(2);
  let sub1;
  let sub2;
  try {
    const cid1 = h.cids[0];
    const cid2 = h.cids[1];
    assert.equal((await h.m.refreshE2eeState(cid1)).state, 'ready');
    assert.equal((await h.m.refreshE2eeState(cid2)).state, 'ready');

    // Part A: _wakeSubscribedReadyRevalidation encounters recovery_scope_changed then provider_checkpoint_conflict, then succeeds
    sub1 = h.m.subscribeE2eeState(cid1, () => {});
    h.m._publishCommonState(h.m._commonSnapshot(cid1, 'repairing', 'local_checkpoint_pending'));
    assert.equal(h.m.getE2eeState(cid1)?.state, 'repairing');

    const origRefresh = h.m.refreshE2eeState.bind(h.m);
    let attempts1 = 0;
    h.m.refreshE2eeState = async (cid) => {
      if (cid === cid1) {
        attempts1 += 1;
        if (attempts1 === 1) throw Object.assign(new Error('transient scope race'), { code: 'recovery_scope_changed' });
        if (attempts1 === 2) throw Object.assign(new Error('transient conflict'), { code: 'provider_checkpoint_conflict' });
      }
      return origRefresh(cid);
    };

    h.m._queueSubscribedReadyRevalidation(cid1);
    h.m._wakeSubscribedReadyRevalidation();

    const recoveredA = await waitUntil(() => h.m.getE2eeState(cid1)?.state === 'ready', 3000);
    assert.equal(recoveredA, true, `expected cid1 to converge to ready after transient errors, attempts=${attempts1}, state=${JSON.stringify(h.m.getE2eeState(cid1))}`);
    assert.equal(attempts1, 3);

    // Part B: _reproveHotReady hits recovery_scope_changed on subscribed cid1 -> must NOT abandon; re-queues & converges
    h.m.refreshE2eeState = origRefresh;
    h.m._publishCommonState(h.m._commonSnapshot(cid1, 'repairing', 'local_checkpoint_pending'));
    const origRefreshOnce = h.m._refreshE2eeStateOnce.bind(h.m);
    let injectedHotRace = false;
    h.m._refreshE2eeStateOnce = async (cid, ...rest) => {
      if (cid === cid1 && !injectedHotRace) {
        injectedHotRace = true;
        throw Object.assign(new Error('hot race'), { code: 'recovery_scope_changed' });
      }
      return origRefreshOnce(cid, ...rest);
    };
    const owner = h.m._captureReadyReproofOwner(cid1);
    h.m._retiredHotReady.set(cid1, owner);
    h.m._hotReadyScopes = [cid1];
    await h.m._reproveHotReady({ assertCurrent: () => {}, provider: () => h.m._activeProvider, replaceProvider: () => {} });
    h.m._refreshE2eeStateOnce = origRefreshOnce;

    const recoveredB = await waitUntil(() => h.m.getE2eeState(cid1)?.state === 'ready', 3000);
    assert.equal(recoveredB, true, `expected hot-ready fallback after recovery_scope_changed to converge to ready, state=${JSON.stringify(h.m.getE2eeState(cid1))}`);

    // Part C: Persistent provider_mutation_busy must stop after bounded retries (<= 3 retries = <= 4 total calls) and surface retry presentation
    sub2 = h.m.subscribeE2eeState(cid2, () => {});
    h.m._publishCommonState(h.m._commonSnapshot(cid2, 'repairing', 'local_checkpoint_pending'));
    let busyAttempts = 0;
    h.m.refreshE2eeState = async (cid) => {
      if (cid === cid2) {
        busyAttempts += 1;
        throw Object.assign(new Error('busy'), { code: 'provider_mutation_busy' });
      }
      return origRefresh(cid);
    };
    h.m._queueSubscribedReadyRevalidation(cid2);
    h.m._wakeSubscribedReadyRevalidation();

    const surfaced = await waitUntil(() => h.m.getMlsRecoveryPresentation(cid2)?.phase === 'retry', 3500);
    assert.equal(surfaced, true, `expected retry presentation after bounded retries exhausted, attempts=${busyAttempts}`);
    const attemptsAtSurface = busyAttempts;
    assert.ok(attemptsAtSurface >= 2 && attemptsAtSurface <= 4, `expected bounded 1 initial + <=3 retries, got ${attemptsAtSurface}`);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(busyAttempts, attemptsAtSurface, 'must NOT loop infinitely after retry budget exhausted');
  } finally {
    sub1?.unsubscribe();
    sub2?.unsubscribe();
    await h.close();
  }
});


// ============================================================
// Test #3: Dormant completedBootstrap channel auto-materializes on open & verifies durable Ready before encrypt/HTTP
// ============================================================
test('#3: dormant completedBootstrap channel auto-materializes on subscribeE2eeState and verifies Ready before send', async () => {
  const h = await createShardedFixture(2);
  let sub;
  try {
    const cidA = h.cids[0];
    const cidB = h.cids[1];
    // Establish bootstrap milestones for both channels
    assert.equal((await h.m.refreshE2eeState(cidA)).state, 'ready');
    assert.equal((await h.m.refreshE2eeState(cidB)).state, 'ready');
    await h.m._checkpointBootstrap(cidA);
    await h.m._checkpointBootstrap(cidB);

    // Unload RAM group handles & commonStates to simulate dormant restart after _restoreBootstrapMilestones
    for (const cid of [cidA, cidB]) {
      h.m.groups.get(cid)?.free?.();
      h.m.groups.delete(cid);
      h.m._groupGenerations.delete(cid);
    }
    h.m._commonStates.clear();
    h.m._hotReadyScopes.length = 0;

    const owner = h.client._sessionReadinessOwner();
    const ticket = owner.progress.begin();
    owner.progress.finish(ticket, new Map([[cidA, cidA], [cidB, cidB]]), () => {});

    const completed = await h.m._restoreBootstrapMilestones([cidA, cidB]);
    assert.equal(completed.has(cidA), true);
    assert.equal(completed.has(cidB), true);
    assert.equal(h.client.getChannelSessionReadiness(cidA), 'ready');
    assert.equal(h.m.groups.has(cidA), false, 'dormant channel is not loaded in RAM yet');

    // Part A: subscribeE2eeState on dormant cidA must trigger on-demand materialize + Ready proof
    const seen = [];
    sub = h.m.subscribeE2eeState(cidA, (snap) => seen.push(snap));
    const reachedReady = await waitUntil(() => h.m.getE2eeState(cidA)?.state === 'ready', 3000);
    assert.equal(reachedReady, true, `expected dormant channel ${cidA} to auto-materialize and become ready on subscribe, seen=${JSON.stringify(seen)}`);
    assert.equal(h.m.groups.has(cidA), true);
    assert.equal(seen.at(-1)?.state, 'ready');

    // Part B: Dormant cidB allows canEnqueueApplicationSend (no silent composer lock),
    // AND _prepareApplicationSend materializes + proves durable Ready before creating ciphertext
    assert.equal(h.m.groups.has(cidB), false);
    assert.equal(h.m.canEnqueueApplicationSend(cidB), true, 'dormant completedBootstrap channel should allow intent enqueue');

    let verifiedReadyCalls = 0;
    const origVerifySharded = h.storage.verifyShardedMlsReadyCheckpoint.bind(h.storage);
    const origVerifyMono = h.storage.verifyMlsReadyCheckpoint.bind(h.storage);
    h.storage.verifyShardedMlsReadyCheckpoint = async (...args) => {
      verifiedReadyCalls += 1;
      return origVerifySharded(...args);
    };
    h.storage.verifyMlsReadyCheckpoint = async (...args) => {
      verifiedReadyCalls += 1;
      return origVerifyMono(...args);
    };

    const prepared = await h.m._prepareApplicationSend({
      message_id: crypto.randomUUID(),
      cid: cidB,
      e2ee_group_id: cidB,
      channel_type: 'team',
      channel_id: cidB.slice(5),
      operation_kind: 'send',
      text: 'dormant-send-hello',
      payload: { text: 'dormant-send-hello' },
      retry_count: 0,
      status: 'sending',
      created_at: Date.now(),
      updated_at: Date.now(),
    });
    assert.ok(prepared.mls_ciphertext instanceof Uint8Array && prepared.mls_ciphertext.byteLength > 0);
    assert.ok(verifiedReadyCalls >= 1, 'must verify durable Ready checkpoint before encrypting');
    assert.equal(h.m.groups.has(cidB), true);

    // Part C: prioritizeChannelReadiness retries once on transient recovery_scope_changed instead of silently swallowing
    let prioCalls = 0;
    const origEnsure = h.m.ensureChannelReady.bind(h.m);
    h.client.setSessionEncryptionInitialization(Promise.resolve(), async () => {});
    h.m.ensureChannelReady = async (t, id, cid, opts) => {
      if (cid === cidA && opts?.source === 'open') {
        prioCalls += 1;
        if (prioCalls === 1) throw Object.assign(new Error('transient open race'), { code: 'recovery_scope_changed' });
      }
      return origEnsure(t, id, cid, opts);
    };
    h.client.prioritizeChannelReadiness(cidA);
    const retriedPrio = await waitUntil(() => prioCalls >= 2, 2000);
    assert.equal(retriedPrio, true, `expected prioritizeChannelReadiness to perform controlled retry, prioCalls=${prioCalls}`);
    h.m.ensureChannelReady = origEnsure;
  } finally {
    sub?.unsubscribe();
    await h.close();
  }
});


// ============================================================
// Test #4: Late inventory arrival (14/267 race) triggers catch-up sync & throttle retry arms without retry_at
// ============================================================
test('#4: late inventory arrival after partial sync triggers catch-up sync instead of mass blocked, and throttle without retry_at still schedules retry', async () => {
  const h = await createShardedFixture(20);
  try {
    // Part A: Simulate 14/267 race:
    // Initially only first 4 channels are in activeChannels when sync #1 runs;
    // then full inventory (all 20 channels) arrives right after sync #1 finishes!
    const allChannels = { ...h.client.activeChannels };
    const initialSubset = h.cids.slice(0, 4);
    const lateSubset = h.cids.slice(4);
    h.client.activeChannels = Object.fromEntries(initialSubset.map((cid) => [cid, allChannels[cid]]));

    h.m._discoverMlsRecoveryStates = async (cids) => ({
      states: Object.fromEntries(
        cids.map((cid) => [
          cid,
          {
            result: 'state',
            group_info_refresh: null,
            generation: {
              cid,
              group_generation: 0,
              group_id: null,
              current_epoch: 0,
              state: 'ready',
              reason: 'none',
              retryable: false,
              membership_version: '1',
              recovery_action: 'none',
              recovery_revision: '0',
              incident_id: null,
              repair_retry_until: null,
            },
          },
        ]),
      ),
      unsupported: false,
    });
    h.m._replayLaggingEpochs = async () => new Set();
    h.m._resumeExternalJoinCandidates = async () => {};
    h.m._resumePendingMlsMutations = async () => {};
    h.m._ensureWelcomeHistorySubscription = () => {};
    h.m._drainWelcomeHistoryWork = async () => {};

    // Sync #1 runs with only initialSubset (4 channels)
    await h.m.sync();
    assert.equal(h.m.isSyncing(), false);

    // Now full inventory arrives (all 20 channels) into activeChannels & _prepareSessionInventory
    h.client.activeChannels = allChannels;
    h.client.setSessionEncryptionInitialization(Promise.resolve(), async () => {});
    h.client._waitForHydratedColdStartSync = async () => {};
    h.client._queryChannelsInternal = async () => [];
    h.client.messageStorage = { saveChannelMetadata: async () => {} };

    // Simulate the race where _prepareSessionInventory calls resume() while an in-flight sync
    // that only covered initialSubset is just finishing (or sync #1 already completed and resume runs)
    const rootChannels = h.cids.map((cid) => allChannels[cid]);
    // Wrap sync() to count invocations & verify catch-up covers lateSubset
    let syncCalls = 0;
    const origSync = h.m.sync.bind(h.m);
    // Simulate a racing stale in-flight sync promise that already started with only the 4 initial scopes
    // while isSyncing() returns false (the exact tail race between _finishSyncGate and .finally)
    let releaseStaleSync;
    const staleSyncPromise = new Promise((r) => { releaseStaleSync = r; });
    h.m.sync = async () => {
      syncCalls += 1;
      if (syncCalls === 1) {
        // First call joins stale in-flight sync covering only initialSubset
        await staleSyncPromise;
        return;
      }
      return origSync();
    };

    h.client._prepareSessionInventory(Promise.resolve(rootChannels), () => {});
    // Let resume() enter its first manager.sync() call (joining the stale 4-scope sync), then resolve stale sync
    await waitUntil(() => syncCalls >= 1, 2000);
    releaseStaleSync();

    const allReady = await waitUntil(
      () => h.cids.every((cid) => h.client.getChannelSessionReadiness(cid) === 'ready'),
      5000,
    );
    assert.equal(
      allReady,
      true,
      `expected all 20 scopes to converge to ready via catch-up sync; snapshot=${JSON.stringify(h.client._sessionReadiness?.progress.snapshot())}, syncCalls=${syncCalls}`,
    );
    assert.ok(syncCalls >= 2, `expected catch-up sync after stale partial sync, got syncCalls=${syncCalls}`);
    for (const cid of lateSubset) {
      assert.equal(h.client.getChannelSessionReadiness(cid), 'ready', `late scope ${cid} must not be stamped blocked`);
    }

    // Part B: Throttle error WITHOUT numeric retry_at must still arm bounded _scopeSyncRetry timer
    h.m.sync = origSync;
    if (h.m._scopeSyncRetry?.timer) clearTimeout(h.m._scopeSyncRetry.timer);
    h.m._scopeSyncRetry = null;
    h.m._scheduleScopeSyncRetry(Object.assign(new Error('throttled'), { code: 'scope_sync_throttled' }));
    assert.ok(h.m._scopeSyncRetry?.timer, 'scope_sync_throttled without retry_at must still schedule bounded retry timer');
    clearTimeout(h.m._scopeSyncRetry.timer);
    h.m._scopeSyncRetry = null;
  } finally {
    await h.close();
  }
});


// ============================================================
// Test #5: Bidirectional convergence SessionReadinessProgress <-> _commonStates
// ============================================================
test('#5: blocked channel in SessionReadinessProgress converges to ready on refreshE2eeState even when _completedSyncProgress is empty (unless head lags)', async () => {
  const h = await createShardedFixture(2);
  try {
    const cidOk = h.cids[0];
    const cidLag = h.cids[1];
    const owner = h.client._sessionReadinessOwner();
    const ticket = owner.progress.begin();
    owner.progress.finish(ticket, new Map([[cidOk, cidOk], [cidLag, cidLag]]), () => {});

    // Both channels were previously stamped blocked
    h.client._recordSessionReadiness(cidOk, 'blocked');
    h.client._recordSessionReadiness(cidLag, 'blocked');
    assert.equal(h.client.getChannelSessionReadiness(cidOk), 'blocked');
    assert.equal(h.client.getChannelSessionReadiness(cidLag), 'blocked');

    // Clear _completedSyncProgress to simulate handle swap / on-demand reload
    h.m._completedSyncProgress.clear();
    assert.equal(h.m._getCompletedSyncProgress(cidOk), null);

    // Refresh cidOk (matching head epoch=1, generation=0) -> SessionReadinessProgress must converge to 'ready'
    const snapOk = await h.m.refreshE2eeState(cidOk);
    assert.equal(snapOk.state, 'ready');
    assert.equal(
      h.client.getChannelSessionReadiness(cidOk),
      'ready',
      'previously blocked channel proved ready at current head epoch/generation must converge to ready in SessionReadinessProgress',
    );

    // Set cidLag head to higher epoch (epoch=5 > local epoch=1) -> must NOT falsely promote to ready!
    h.m.observeChannelE2ee({
      cid: cidLag,
      group_generation: 0,
      group_id: null,
      epoch: 5,
      group_info: { status: 'ready', ready: true, epoch: 5, last_uploaded_at: null, refresh_requested: false },
      recovery: null,
    }, true);
    const snapLag = await h.m.refreshE2eeState(cidLag);
    assert.equal(snapLag.state, 'ready');
    assert.equal(
      h.client.getChannelSessionReadiness(cidLag),
      'blocked',
      'channel lagging behind observed head epoch must NOT promote blocked -> ready',
    );
  } finally {
    await h.close();
  }
});


// ============================================================
// Test #7: Security Regression — 100% Fail-Closed preserved
// ============================================================
test('#7: security fail-closed invariants hold across uncertainty, manual intervention, upgrade, pending external join, identity change, and mutated group bundle', async () => {
  const h = await createShardedFixture(2);
  let foreignProvider;
  let rogueIdentity;
  try {
    const cid = h.cids[0];
    const sibling = h.cids[1];
    assert.equal((await h.m.refreshE2eeState(cid)).state, 'ready');
    assert.equal((await h.m.refreshE2eeState(sibling)).state, 'ready');

    // 7.1: provider_persistence_uncertain = true -> immediate fail-closed & send blocked before encrypt
    h.m._providerPersistenceUncertain = true;
    assert.notEqual(h.m.getE2eeState(cid)?.state, 'ready');
    assert.equal(h.m.getE2eeState(cid)?.reason, 'provider_persistence_uncertain');
    assert.equal(h.m.canEnqueueApplicationSend(cid), false);
    await assert.rejects(
      () => h.m._prepareApplicationSend({
        message_id: crypto.randomUUID(),
        cid,
        e2ee_group_id: cid,
        channel_type: 'team',
        channel_id: cid.slice(5),
        operation_kind: 'send',
        text: 'must-fail-closed',
        payload: { text: 'must-fail-closed' },
        retry_count: 0,
        status: 'sending',
        created_at: Date.now(),
        updated_at: Date.now(),
      }),
      /uncertain|reconciliation|pending|conflict/i,
      'must NEVER encrypt/prepare ciphertext when provider_persistence_uncertain is true',
    );
    h.m._providerPersistenceUncertain = false;
    assert.equal((await h.m.refreshE2eeState(cid)).state, 'ready');

    // 7.2: manual_intervention_required -> immediate fail-closed
    h.m._recoveryControls.set(cid, {
      version: 1,
      user_id: h.user,
      device_id: h.device,
      cid,
      signing_identity_sha256: sha256Hex(h.m.identity.signature_public_key()),
      group_generation: 0,
      incident_id: crypto.randomUUID(),
      recovery_action: 'manual_intervention_required',
      recovery_revision: '2',
      repair_retry_until: null,
    });
    assert.equal(h.m.getE2eeState(cid)?.state, 'manual_intervention_required');
    assert.equal(h.m.canEnqueueApplicationSend(cid), false);
    h.m._recoveryControls.delete(cid);
    assert.equal((await h.m.refreshE2eeState(cid)).state, 'ready');

    // 7.3: upgrade_required -> immediate fail-closed
    const origReadyVer = h.storage.readyCheckpointVersion;
    h.storage.readyCheckpointVersion = 1;
    const upgSnap = await h.m.refreshE2eeState(cid);
    assert.equal(upgSnap.state, 'upgrade_required');
    assert.equal(h.m.canEnqueueApplicationSend(cid), false);
    h.storage.readyCheckpointVersion = origReadyVer;
    assert.equal((await h.m.refreshE2eeState(cid)).state, 'ready');

    // 7.4: pending_external_join / external join candidate -> immediate fail-closed
    h.m._externalJoinCandidates.set(cid, { operation_id: crypto.randomUUID(), cid });
    assert.equal(h.m.getE2eeState(cid)?.state, 'pending_external_join');
    assert.equal(h.m.canEnqueueApplicationSend(cid), false);
    h.m._externalJoinCandidates.delete(cid);
    assert.equal((await h.m.refreshE2eeState(cid)).state, 'ready');

    // 7.5: unexpected group_bundle mutation in RAM -> immediate proof retirement (fail-closed)
    const grp = h.m.groups.get(cid);
    grp.create_message(h.m._activeProvider, h.m.identity, new TextEncoder().encode('tampered-unpersisted'));
    grp.save_state(h.m._activeProvider);
    assert.notEqual(
      h.m.getE2eeState(cid)?.state,
      'ready',
      'mutated group_bundle in RAM must immediately retire sharded Ready proof',
    );
    assert.equal(
      h.m.getE2eeState(sibling)?.state,
      'ready',
      'untouched sibling group_bundle remains unaffected by cid mutation check',
    );

    // 7.6: identity_bytes / signing key change -> immediate proof retirement on ALL channels
    const origIdentity = h.m.identity;
    rogueIdentity = new wasm.Identity(h.m._activeProvider, 'rogue-user');
    h.m.identity = rogueIdentity;
    assert.notEqual(
      h.m.getE2eeState(sibling)?.state,
      'ready',
      'changed identity_bytes / signing key MUST immediately retire sharded Ready proof',
    );
    h.m.identity = origIdentity;

    // 7.7: foreign (unowned) provider swap -> immediate proof retirement
    foreignProvider = wasm.Provider.from_bytes(h.m._activeProvider.to_bytes());
    const origProvider = h.m._activeProvider;
    h.m.provider = foreignProvider;
    assert.notEqual(
      h.m.getE2eeState(sibling)?.state,
      'ready',
      'foreign provider swap MUST immediately retire sharded Ready proof',
    );
    h.m._activeProvider = origProvider;
  } finally {
    try { rogueIdentity?.free?.(); } catch { /* ignore */ }
    try { foreignProvider?.free?.(); } catch { /* ignore */ }
    await h.close();
  }
});


// ============================================================
// Helper: Fresh sharded v2 device (0 local groups) + issuer peer with N E2EE channels
// ============================================================
async function createFreshShardedDeviceFixture(count) {
  const id = ++fixtureSeq;
  const userId = `fresh-user-${id}`;
  const deviceId = `fresh-dev-${id}`;
  const storage = new IndexedDBEncryptionStorage(userId);
  const client = new ErmisChat('test-key', '00000000-0000-4000-8000-000000000083', 'https://fixture.invalid', {
    browser: false,
    logger: () => {},
  });
  client.userID = userId;
  client.user = { id: userId };
  client.deviceId = deviceId;
  client.projectId = '00000000-0000-4000-8000-000000000083';
  client._captureAuthScope = () => ({ assertCurrent: () => {} });

  const m = new EncryptionManager();
  Object.assign(m, {
    userId,
    deviceId,
    storage,
    client,
    _injectedWasm: wasm,
    _wasmArtifactSha256: wasmSha,
  });
  client.encryptionManager = m;
  await m._initWasm();
  await m._initIdentity();
  await m._activateFreshShardedStorageIfEligible();
  assert.equal(m._shardedProviderActive, true, 'fresh sharded device must activate sharded v2');
  m.initialized = true;
  m.safeArchiveCurrentEpoch = async () => {};
  m._scheduleLkgBackup = () => {};
  m.safeArchiveCurrentEpochForCid = async () => {};
  m._flushPendingSnapshotsForScope = async () => {};

  const issuerProvider = new wasm.Provider();
  const issuerIdentity = new wasm.Identity(issuerProvider, `issuer-${id}`);
  const issuerGroups = new Map();
  const cids = [];
  const activeChannels = {};
  const groupInfos = new Map();

  for (let i = 0; i < count; i++) {
    const cid = `team:fresh-${id}-ch-${String(i).padStart(3, '0')}`;
    const g = wasm.Group.create_with_cid(issuerProvider, issuerIdentity, cid);
    const gi = new Uint8Array(g.export_group_info(issuerProvider, issuerIdentity, true));
    issuerGroups.set(cid, g);
    cids.push(cid);
    groupInfos.set(cid, {
      group_info: gi,
      epoch: 0,
      hash: sha256Hex(gi),
      is_stale: false,
      group_generation: 0,
      group_id: null,
      external_join_prerequisite: { reason: 'active_member_recovery' },
    });
    activeChannels[cid] = {
      cid,
      id: cid.slice(5),
      type: 'team',
      data: {
        mls_enabled: true,
        e2ee: {
          cid,
          group_generation: 0,
          group_id: null,
          epoch: 0,
          group_info: { status: 'ready', ready: true, epoch: 0, last_uploaded_at: null, refresh_requested: false },
          recovery: { action: 'none', incident_id: null, revision: '0', repair_retry_until: null },
        },
      },
      state: {
        membership: { user_id: userId, channel_role: 'member', created_at: '2026-12-01T00:00:00.000Z' },
        members: { [userId]: { user_id: userId, channel_role: 'member' } },
      },
      _handleChannelEvent: () => {},
      _callChannelListeners: () => {},
    };
  }
  client.activeChannels = activeChannels;

  const makeAcceptedReceipt = (cid, body) => {
    const eventId = `00000000-0000-4000-8000-${String(++fixtureSeq).padStart(12, '0')}`;
    return {
      version: 1,
      operation_id: body.operation_id,
      cid,
      state: 'accepted',
      delivery_pending: false,
      group_generation: body.group_generation ?? 0,
      epoch: body.epoch,
      group_id: body.group_id ?? null,
      commit_sha256: sha256Hex(body.commit),
      group_info_sha256: sha256Hex(body.group_info),
      event_id: eventId,
      acceptance_context: {
        version: 1,
        event_id: eventId,
        cid,
        group_generation: body.group_generation ?? 0,
        epoch: body.epoch,
        accepted_at: Math.floor(Date.now() / 1000),
        payload_sha256: sha256Hex(body.commit),
        provenance: 'bellboy_transition_v1',
      },
    };
  };

  const makeUnknownReceipt = (cid, op) => ({
    version: 1,
    operation_id: op,
    cid,
    state: 'outcome_unknown',
    delivery_pending: false,
    group_generation: null,
    epoch: null,
    group_id: null,
    commit_sha256: null,
    event_id: null,
    acceptance_context: null,
  });

  return {
    userId,
    deviceId,
    storage,
    client,
    m,
    cids,
    issuerProvider,
    issuerIdentity,
    issuerGroups,
    groupInfos,
    makeAcceptedReceipt,
    makeUnknownReceipt,
    async close() {
      for (const t of m._subscribedReadyRetryTimers.values()) clearTimeout(t);
      m._subscribedReadyRetryTimers.clear();
      for (const g of m.groups.values()) { try { g.free?.(); } catch {} }
      m.groups.clear();
      for (const g of issuerGroups.values()) { try { g.free?.(); } catch {} }
      try { m.identity?.free?.(); } catch {}
      try { m._activeProvider?.free?.(); } catch {}
      try { issuerIdentity.free?.(); } catch {}
      try { issuerProvider.free?.(); } catch {}
      await storage.close();
    },
  };
}

// ============================================================
// Test #8 (WEB-RDY-06): Fresh-login bulk sharded v2 External Join O(1),
// parallel pipeline (<= 6), 0 pre-send GET receipt, 0 monolithic dumps,
// live progress streaming (1..N), and cold-reload persistence
// ============================================================
test('#8 (WEB-RDY-06): fresh-login bulk sharded v2 External Join runs O(1) in parallel, streams readiness live, and skips redundant pre-send receipt & post-join sync', async () => {
  const N = 18;
  const h = await createFreshShardedDeviceFixture(N);
  try {
    const receipts = new Map();
    let getGroupInfoCalls = 0;
    let postExternalJoinCalls = 0;
    let getReceiptCalls = 0;
    let postJoinSyncCalls = 0;
    let kpRefillCalls = 0;
    let activeHttp = 0;
    let peakHttp = 0;

    // Track monolithic provider.to_bytes() calls on the live provider during bulk join!
    let liveProviderToBytesCalls = 0;
    const origToBytes = h.m._activeProvider.to_bytes.bind(h.m._activeProvider);
    h.m._activeProvider.to_bytes = () => {
      liveProviderToBytesCalls += 1;
      return origToBytes();
    };

    h.m.ensureKeyPackagesFromServer = async () => { kpRefillCalls += 1; };
    const origSyncAfter = h.m.syncAfterExternalJoin.bind(h.m);
    h.m.syncAfterExternalJoin = async (...args) => {
      postJoinSyncCalls += 1;
      return origSyncAfter(...args);
    };

    const withNetDelay = async (fn) => {
      activeHttp += 1;
      if (activeHttp > peakHttp) peakHttp = activeHttp;
      await new Promise((r) => setTimeout(r, 15));
      try {
        return await fn();
      } finally {
        activeHttp -= 1;
      }
    };

    h.m._discoverMlsRecoveryStates = async () => ({ states: {}, unsupported: true });
    h.m._replayLaggingEpochs = async () => new Set();
    h.m._resumeExternalJoinCandidates = async () => {};
    h.m._resumePendingMlsMutations = async () => {};
    h.m._ensureWelcomeHistorySubscription = () => {};
    h.m._drainWelcomeHistoryWork = async () => {};
    h.m._queueGroupInfoValidationAck = () => {};
    h.m._queueChannelEvidence = () => {};
    h.m.e2eeClient = {
      discoverMlsRecovery: async () => ({ protocol_version: 1, capability: { protocol_version: 1 }, states: {} }),
      scopeSync: async (cursors) => ({
        channels: Object.fromEntries(
          Object.keys(cursors).map((cid) => [cid, { events: [], next_cursor: cursors[cid], has_more: false }]),
        ),
      }),
      getGroupInfo: async (_type, id) =>
        withNetDelay(() => {
          getGroupInfoCalls += 1;
          return h.groupInfos.get(`team:${id}`);
        }),
      externalJoin: async (_type, id, body) =>
        withNetDelay(() => {
          postExternalJoinCalls += 1;
          const cid = `team:${id}`;
          const issuerGroup = h.issuerGroups.get(cid);
          issuerGroup.process_message(h.issuerProvider, body.commit);
          receipts.set(body.operation_id, h.makeAcceptedReceipt(cid, body));
          return { channel: { cid } };
        }),
      getExternalJoinReceipt: async (_type, id, op) =>
        withNetDelay(() => {
          getReceiptCalls += 1;
          return receipts.get(op) || h.makeUnknownReceipt(`team:${id}`, op);
        }),
    };

    // Wire SessionReadinessProgress to observe live streaming ready_channels updates mid-sync!
    const owner = h.client._sessionReadinessOwner();
    const ticket = owner.progress.begin();
    owner.progress.finish(ticket, new Map(h.cids.map((cid) => [cid, cid])), () => {});
    const streamedReadyCounts = [];
    h.client.on('e2ee.session_progress', (ev) => {
      if (typeof ev.ready_channels === 'number') {
        streamedReadyCounts.push(ev.ready_channels);
      }
    });

    await h.m.sync();

    // 1. All N channels joined & Ready
    assert.equal(h.m.groups.size, N, `expected ${N} joined groups`);
    for (const cid of h.cids) {
      assert.equal(h.m.getE2eeState(cid)?.state, 'ready', `channel ${cid} must be ready:local_checkpoint_verified`);
      assert.equal(h.client.getChannelSessionReadiness(cid), 'ready', `SessionReadinessProgress for ${cid} must be ready`);
    }

    // 2. O(1) sharded fast-path: ZERO monolithic to_bytes() on live provider during all 18 external joins!
    assert.equal(
      liveProviderToBytesCalls,
      0,
      `expected 0 live provider.to_bytes() monolithic dumps during sharded v2 bulk external join, got ${liveProviderToBytesCalls}`,
    );

    // 3. Zero wasted pre-send GET receipt RTTs (exactly N receipt GETs for N fresh joins, NOT 2*N!)
    assert.equal(getGroupInfoCalls, N);
    assert.equal(postExternalJoinCalls, N);
    assert.equal(getReceiptCalls, N, `expected exactly ${N} GET receipt calls (no pre-send GET), got ${getReceiptCalls}`);

    // 4. Bounded parallel pipeline actually executed concurrently (peak in [3..8])
    assert.ok(peakHttp >= 3 && peakHttp <= 8, `expected parallel HTTP concurrency in [3..8], got peakHttp=${peakHttp}`);

    // 5. Skipped redundant per-channel syncAfterExternalJoin on background fresh joins & batched KP refill once
    assert.equal(postJoinSyncCalls, 0, `expected 0 redundant syncAfterExternalJoin calls on fresh background channels, got ${postJoinSyncCalls}`);
    assert.equal(kpRefillCalls, 1, `expected ensureKeyPackagesFromServer deferred to 1 call at end of bulk loop, got ${kpRefillCalls}`);

    // 6. Live progress streamed incrementally during bulk join (not stuck at 0 until all 18 complete)
    const intermediateCounts = streamedReadyCounts.filter((c) => c > 0 && c < N);
    assert.ok(
      intermediateCounts.length >= Math.floor(N / 2),
      `expected incremental live ready_channels progress events (0 < c < ${N}), saw ${JSON.stringify(streamedReadyCounts)}`,
    );

    // 7. Real MLS cryptographic interoperability on first & last joined groups + cold sharded reload!
    for (const idx of [0, N - 1]) {
      const cid = h.cids[idx];
      const ct = h.m.groups.get(cid).create_message(h.m._activeProvider, h.m.identity, new TextEncoder().encode(`ok-${idx}`));
      const processed = h.issuerGroups.get(cid).process_message(h.issuerProvider, ct);
      assert.ok(processed, `issuer must decrypt message from sharded external-joined group ${cid}`);
      processed.free?.();
    }

    const reloaded = await h.storage.loadShardedProviderState(h.userId, h.deviceId);
    assert.equal(reloaded.mode, 'sharded');
    assert.equal(reloaded.groups.length, N, 'all N sharded group bundles must survive in IDB');
    const coldProvider = wasm.Provider.from_sharded_bundles(
      reloaded.account_bundle,
      reloaded.groups.map((g) => g.bytes),
    );
    try {
      assert.equal(coldProvider.list_stored_group_ids().length, N);
    } finally {
      coldProvider.free();
    }
  } finally {
    await h.close();
  }
});


// ============================================================
// Test #9 (WEB-RDY-06): Crash recovery & canonical rejection on sharded v2 External Join
// ============================================================
test('#9 (WEB-RDY-06): crash-resumed sharded candidate queries GET receipt before POST (0 duplicate POST) and canonical rejection clears candidate in O(1)', async () => {
  const h = await createFreshShardedDeviceFixture(2);
  try {
    const cidAccept = h.cids[0];
    const cidReject = h.cids[1];
    let savedBodyAccept = null;
    let savedBodyReject = null;

    // Phase 1: Prepare & send both, simulate crash/transport_unknown before receipt arrives
    h.m.e2eeClient = {
      getGroupInfo: async (_t, id) => h.groupInfos.get(`team:${id}`),
      externalJoin: async (_t, id, body) => {
        if (`team:${id}` === cidAccept) {
          savedBodyAccept = body;
          h.issuerGroups.get(cidAccept).process_message(h.issuerProvider, body.commit);
        } else {
          savedBodyReject = body;
        }
      },
      getExternalJoinReceipt: async (_t, id, op) => h.makeUnknownReceipt(`team:${id}`, op),
    };
    await assert.rejects(h.m.joinExternal('team', cidAccept.slice(5), cidAccept), (e) => e.code === 'transport_unknown');
    await assert.rejects(h.m.joinExternal('team', cidReject.slice(5), cidReject), (e) => e.code === 'transport_unknown');

    const storedAccept = await h.storage.loadExternalJoinCandidateCheckpoint(cidAccept);
    const storedReject = await h.storage.loadExternalJoinCandidateCheckpoint(cidReject);
    assert.ok(storedAccept?.sharded_v2, 'prepared candidate must carry sharded_v2 bundle metadata');
    assert.ok(storedReject?.sharded_v2, 'prepared candidate must carry sharded_v2 bundle metadata');

    // Phase 2: Simulate resume of cidAccept — receipt is already accepted! Must NOT re-POST!
    let preSendReceiptChecked = 0;
    h.m.e2eeClient.getGroupInfo = async () => assert.fail('resumed candidate must not refetch GroupInfo');
    h.m.e2eeClient.externalJoin = async () => assert.fail('already-accepted resumed candidate MUST NOT re-POST');
    h.m.e2eeClient.getExternalJoinReceipt = async (_t, id, op) => {
      preSendReceiptChecked += 1;
      assert.equal(op, savedBodyAccept.operation_id);
      return h.makeAcceptedReceipt(`team:${id}`, savedBodyAccept);
    };
    const res = await h.m.joinExternal('team', cidAccept.slice(5), cidAccept);
    assert.equal(res.status, 'joined_external');
    assert.equal(preSendReceiptChecked, 1);
    assert.equal(h.m.groups.has(cidAccept), true);
    assert.equal(await h.storage.loadExternalJoinCandidateCheckpoint(cidAccept), null);
    const snapAccept = await h.m.refreshE2eeState(cidAccept);
    assert.equal(snapAccept.state, 'ready');

    // Phase 3: Simulate canonical rejection on cidReject — must clear candidate via sharded reject
    // WITHOUT retiring cidAccept's Ready proof!
    const rejectReceipt = {
      version: 1,
      operation_id: savedBodyReject.operation_id,
      cid: cidReject,
      state: 'rejected',
      delivery_pending: false,
      group_generation: 0,
      epoch: savedBodyReject.epoch,
      group_id: null,
      commit_sha256: sha256Hex(savedBodyReject.commit),
      group_info_sha256: sha256Hex(savedBodyReject.group_info),
      event_id: null,
      acceptance_context: null,
      rejection_reason: 'head_conflict',
      rejected_at: new Date().toISOString(),
    };
    h.m.e2eeClient.getExternalJoinReceipt = async () => rejectReceipt;
    h.m.e2eeClient.externalJoin = async () => assert.fail('rejected candidate must not re-POST old UUID');
    await assert.rejects(
      h.m._joinExternalCore('team', cidReject.slice(5), cidReject),
      (e) => e.code === 'epoch_conflict',
    );
    assert.equal(await h.storage.loadExternalJoinCandidateCheckpoint(cidReject), null);
    assert.ok(await h.storage.loadExternalJoinRejectionCheckpoint(cidReject, savedBodyReject.operation_id));
    assert.equal(h.m.getE2eeState(cidAccept)?.state, 'ready', 'sibling channel Ready proof must remain intact after sharded reject');
  } finally {
    await h.close();
  }
});


// ============================================================
// Test #10 (WEB-RDY-06): Sharded captureMlsRequestProofOwner verifyDurable
// works O(1) across sibling shard commits and fails closed on identity/uncertainty
// ============================================================
test('#10 (WEB-RDY-06): sharded captureMlsRequestProofOwner verifyDurable succeeds with stale monolithic bytes across sibling joins and fails closed on uncertainty/identity tamper', async () => {
  const h = await createFreshShardedDeviceFixture(1);
  let rogueIdentity = null;
  try {
    const cid = h.cids[0];
    let bodyRef = null;
    h.m.e2eeClient = {
      getGroupInfo: async () => h.groupInfos.get(cid),
      externalJoin: async (_t, _id, body) => { bodyRef = body; },
      getExternalJoinReceipt: async () => h.makeAcceptedReceipt(cid, bodyRef),
    };

    // Capture proof owner while sharded v2 is active (must NOT call live provider.to_bytes())
    let toBytesCalls = 0;
    const origToBytes = h.m._activeProvider.to_bytes.bind(h.m._activeProvider);
    h.m._activeProvider.to_bytes = () => { toBytesCalls += 1; return origToBytes(); };

    const owner = h.m.captureMlsRequestProofOwner();
    assert.equal(toBytesCalls, 0, 'sharded captureMlsRequestProofOwner must not serialize full monolithic provider');
    await owner.verifyDurable();

    // Perform a sibling sharded external join (advances provider_revision & sets _monolithicProviderStale=true)
    await h.m.joinExternal('team', cid.slice(5), cid);
    assert.equal(h.m._monolithicProviderStale, true);

    // Existing proof owner MUST still verifyDurable() cleanly (same identity & account_bundle, valid sharded rev!)
    await owner.verifyDurable();
    assert.equal(toBytesCalls, 0, 'sharded verifyDurable must not read/serialize monolithic provider');

    // Fail-closed 1: _providerPersistenceUncertain = true -> MUST reject with provider_checkpoint_conflict
    h.m._providerPersistenceUncertain = true;
    await assert.rejects(() => owner.verifyDurable(), (e) => e.code === 'provider_checkpoint_conflict');
    h.m._providerPersistenceUncertain = false;

    // Fail-closed 2: identity tampered -> MUST fail closed immediately
    const origIdentity = h.m.identity;
    rogueIdentity = new wasm.Identity(h.m._activeProvider, 'rogue-proof-user');
    h.m.identity = rogueIdentity;
    await assert.rejects(
      () => owner.verifyDurable(),
      (e) => e.code === 'provider_checkpoint_conflict' || e.code === 'recovery_scope_changed',
    );
    h.m.identity = origIdentity;
  } finally {
    try { rogueIdentity?.free?.(); } catch {}
    await h.close();
  }
});


// ============================================================
// Test #11 (WEB-RDY-07): Sharded v2 O(1) _applyRecoveryControl
// ============================================================
test('#11 (WEB-RDY-07): sharded _applyRecoveryControl runs O(1) across 20 channels with 0 provider.to_bytes and fails closed on CAS conflict', async () => {
  const N = 20;
  const h = await createShardedFixture(N);
  try {
    let toBytesCalls = 0;
    let materializeCalls = 0;
    const origToBytes = h.m._activeProvider.to_bytes.bind(h.m._activeProvider);
    h.m._activeProvider.to_bytes = () => { toBytesCalls += 1; return origToBytes(); };
    const origMat = h.m._materializeMonolithicProviderIfShardedAhead.bind(h.m);
    h.m._materializeMonolithicProviderIfShardedAhead = async (...args) => { materializeCalls += 1; return origMat(...args); };

    for (let i = 0; i < N; i += 1) {
      const cid = h.cids[i];
      const applied = await h.m._applyRecoveryControl(cid, {
        cid,
        group_generation: 0,
        group_id: null,
        current_epoch: 0,
        state: 'ready',
        reason: 'none',
        retryable: false,
        membership_version: '1',
        recovery_action: 'none',
        recovery_revision: '2',
        incident_id: null,
        repair_retry_until: null,
      });
      assert.equal(applied?.recovery_revision, '2');
      assert.equal(h.m._recoveryControls.get(cid)?.recovery_revision, '2');
    }

    assert.equal(toBytesCalls, 0, 'sharded _applyRecoveryControl must not call monolithic provider.to_bytes()');
    assert.equal(materializeCalls, 0, 'sharded _applyRecoveryControl must not materialize monolithic provider');

    // Verify durable persistence in IDB
    const saved = await h.storage.loadRecoveryControlCheckpoint(h.cids[0], h.m.deviceId);
    assert.equal(saved?.recovery_revision, '2');

    // Fail-closed: tampered RAM prior triggers CAS conflict against IDB without corrupting IDB
    const badCid = h.cids[1];
    h.m._recoveryControls.set(badCid, { ...saved, cid: badCid, recovery_revision: '99' });
    await assert.rejects(
      () =>
        h.m._applyRecoveryControl(badCid, {
          cid: badCid,
          group_generation: 0,
          group_id: null,
          current_epoch: 0,
          state: 'ready',
          reason: 'none',
          retryable: false,
          membership_version: '1',
          recovery_action: 'none',
          recovery_revision: '100',
          incident_id: null,
          repair_retry_until: null,
        }),
      (e) => e.code === 'recovery_checkpoint_conflict',
    );
    const untouched = await h.storage.loadRecoveryControlCheckpoint(badCid, h.m.deviceId);
    assert.equal(untouched?.recovery_revision, '2', 'CAS conflict must preserve durable control');
  } finally {
    await h.close();
  }
});


// ============================================================
// Test #12 (WEB-RDY-07): Sharded v2 O(1) _processCommitLeased
// ============================================================
test('#12 (WEB-RDY-07): sharded _processCommitLeased applies incoming commits in O(1) with 0 provider.to_bytes, preserves sibling Ready proofs, and fails closed on verify mismatch', async () => {
  const N = 12;
  const h = await createShardedFixture(N);
  const joinerProvider = new wasm.Provider();
  const joinerIdentity = new wasm.Identity(joinerProvider, 'peer-joiner-12');
  const joinerGroups = new Map();
  try {
    // Prove all N channels Ready first
    for (const cid of h.cids) {
      const snap = await h.m.refreshE2eeState(cid);
      assert.equal(snap.state, 'ready', `expected initial Ready for ${cid}`);
    }

    let toBytesCalls = 0;
    let syncShardedCalls = 0;
    const origToBytes = h.m._activeProvider.to_bytes.bind(h.m._activeProvider);
    h.m._activeProvider.to_bytes = () => { toBytesCalls += 1; return origToBytes(); };
    const origSyncSharded = h.m._syncShardedFromCurrentProvider.bind(h.m);
    h.m._syncShardedFromCurrentProvider = async (...args) => { syncShardedCalls += 1; return origSyncSharded(...args); };

    // Peer joins first 6 channels via External Commit -> warm device processes all 6 commits in sharded O(1)
    const nowSec = Math.floor(Date.now() / 1000);
    const startEpoch = h.m.getEpoch(h.cids[0]);
    const nextEpoch = startEpoch + 1;
    for (let i = 0; i < 6; i += 1) {
      const cid = h.cids[i];
      const gi = new Uint8Array(h.m.groups.get(cid).export_group_info(h.m._activeProvider, h.m.identity, true));
      const joined = wasm.Group.join_external_with_policy(joinerProvider, joinerIdentity, gi, undefined, true);
      const joinerGroup = joined.group;
      const commitBytes = new Uint8Array(joined.commit);
      if (joinerGroup.has_pending_commit?.()) joinerGroup.merge_pending_commit(joinerProvider);
      joinerGroup.save_state(joinerProvider);
      joinerGroups.set(cid, joinerGroup);
      joined.free?.();

      const eventId = `00000000-0000-4000-8000-${String(i + 101).padStart(12, '0')}`;
      const acceptanceContext = {
        version: 1,
        event_id: eventId,
        cid,
        group_generation: 0,
        epoch: nextEpoch,
        accepted_at: nowSec,
        payload_sha256: sha256Hex(commitBytes),
        provenance: 'bellboy_transition_v1',
      };
      await h.m.processCommit(cid, commitBytes, nextEpoch, 'peer-joiner-12', {
        flushPending: false,
        acceptanceContext,
        acceptanceEnvelope: { event_id: eventId, cid, group_generation: 0, epoch: nextEpoch },
      });
      assert.equal(h.m.getEpoch(cid), nextEpoch, `expected epoch ${nextEpoch} after sharded commit on ${cid}`);
    }

    assert.equal(toBytesCalls, 0, 'sharded _processCommitLeased must never serialize monolithic provider.to_bytes()');
    assert.equal(syncShardedCalls, 0, 'sharded _processCommitLeased must never scan all groups via _syncShardedFromCurrentProvider');

    // Sibling untouched channels 6..11 MUST remain Ready without dropping to local_checkpoint_pending!
    for (let i = 6; i < N; i += 1) {
      assert.equal(h.m.getE2eeState(h.cids[i])?.state, 'ready', `untouched sibling ${h.cids[i]} must stay Ready after commit`);
    }

    // Cryptographic interop + cold sharded reload verification on committed channel 0
    const cid0 = h.cids[0];
    const ctFromJoiner = joinerGroups.get(cid0).create_message(joinerProvider, joinerIdentity, new TextEncoder().encode('post-commit-ok'));
    const reloaded = await h.storage.loadShardedProviderState(h.m.userId, h.m.deviceId);
    assert.equal(reloaded.mode, 'sharded');
    const coldProvider = wasm.Provider.from_sharded_bundles(reloaded.account_bundle, reloaded.groups.map((g) => g.bytes));
    let coldGroup;
    try {
      coldGroup = wasm.Group.load(coldProvider, cid0);
      assert.equal(Number(coldGroup.epoch()), nextEpoch, `cold sharded reload must restore post-commit epoch ${nextEpoch}`);
      const dec = coldGroup.process_message(coldProvider, ctFromJoiner);
      assert.ok(dec, 'cold sharded reload must decrypt peer message at post-commit epoch');
      dec.free?.();
    } finally {
      coldGroup?.free?.();
      coldProvider.free();
    }

    // Fail-closed: verifyShardedGroupBatchCheckpoint returning false marks provider uncertain & leaves live group untouched
    const failCid = h.cids[6];
    const gi6 = new Uint8Array(h.m.groups.get(failCid).export_group_info(h.m._activeProvider, h.m.identity, true));
    const joined6 = wasm.Group.join_external_with_policy(joinerProvider, joinerIdentity, gi6, undefined, true);
    const commit6 = new Uint8Array(joined6.commit);
    joined6.group?.free?.();
    joined6.free?.();
    const origVerify = h.storage.verifyShardedGroupBatchCheckpoint.bind(h.storage);
    h.storage.verifyShardedGroupBatchCheckpoint = async () => false;
    try {
      const eventId6 = '00000000-0000-4000-8000-000000000666';
      await assert.rejects(
        () =>
          h.m.processCommit(failCid, commit6, nextEpoch, 'peer-joiner-12', {
            flushPending: false,
            acceptanceContext: {
              version: 1,
              event_id: eventId6,
              cid: failCid,
              group_generation: 0,
              epoch: nextEpoch,
              accepted_at: nowSec,
              payload_sha256: sha256Hex(commit6),
              provenance: 'bellboy_transition_v1',
            },
            acceptanceEnvelope: { event_id: eventId6, cid: failCid, group_generation: 0, epoch: nextEpoch },
          }),
        (e) => e.code === 'provider_persistence_uncertain',
      );
      assert.equal(h.m._providerPersistenceUncertain, true, 'verify failure after commit must fence provider uncertain');
      assert.equal(h.m.getEpoch(failCid), startEpoch, 'failed verify must not mutate live group handle');
    } finally {
      h.storage.verifyShardedGroupBatchCheckpoint = origVerify;
    }
  } finally {
    for (const g of joinerGroups.values()) { try { g?.free?.(); } catch {} }
    try { joinerIdentity?.free?.(); } catch {}
    try { joinerProvider?.free?.(); } catch {}
    await h.close();
  }
});

// ============================================================
// Test #13 (WEB-RDY-07): Warm-sync hygiene:
//   (a) Terminal-unavailable pending snapshots (CannotDecryptOwnMessage /
//       forward_secrecy_consumed) are NOT retried repeatedly on commit/entry
//       while live pending snapshots ARE still immediately re-decrypted.
//   (b) _scheduleLkgBackup defers while _syncing === true and flushes on
//       _finishSyncGate().
//   (c) reconcileKeyPackageOwnership defers while _syncing === true with
//       0 provider.to_bytes() / _materializeMonolithicProviderIfShardedAhead calls.
// ============================================================
test('#13 (WEB-RDY-07): warm sync skips terminal pending snapshot retry storms and defers mid-sync LKG & KeyPackage ownership dumps', async () => {
  const h = await createShardedFixture(2);
  let peerProvider;
  let peerIdentity;
  let peerGroup;
  try {
    const cid = h.cids[0];
    const startEpoch = h.m.getEpoch(cid);
    const nextEpoch = startEpoch + 1;

    // Seed 50 already-recorded terminal-unavailable snapshots (simulating CannotDecryptOwnMessage)
    const terminalSnaps = [];
    const terminalIds = [];
    for (let i = 0; i < 50; i += 1) {
      const id = `term-own-msg-${i}`;
      terminalIds.push(id);
      const ts = `2026-12-18T08:00:${String(i % 60).padStart(2, '0')}.000Z`;
      terminalSnaps.push(
        h.m._toPendingSnapshot(
          cid,
          'application',
          {
            id,
            cid,
            content_type: 'mls',
            mls_epoch: startEpoch,
            group_generation: 0,
            mls_ciphertext: new Uint8Array([1, 2, 3, i]),
            created_at: ts,
          },
          ts,
          ts,
        ),
      );
    }
    await h.storage.saveTerminalUnavailableMessages(cid, terminalIds);

    // Prepare a real peer External Join commit + future-epoch application message
    peerProvider = new wasm.Provider();
    peerIdentity = new wasm.Identity(peerProvider, 'peer-13', 'peer-dev-13', `peer-13:peer-dev-13`);
    const gi = new Uint8Array(h.m.groups.get(cid).export_group_info(h.m._activeProvider, h.m.identity, true));
    const joined = wasm.Group.join_external_with_policy(peerProvider, peerIdentity, gi, undefined, true);
    const commitBytes = new Uint8Array(joined.commit);
    peerGroup = joined.group;
    joined.free?.();

    const liveMsgId = 'live-future-msg-13';
    const livePayload = JSON.stringify({ text: 'hello-after-commit-13' });
    const liveMsgBase = {
      id: liveMsgId,
      cid,
      content_type: 'mls',
      mls_epoch: nextEpoch,
      group_generation: 0,
      created_at: '2026-12-18T08:05:00.000Z',
    };
    const liveAad = h.m._expectedAadForMessage(cid, cid, liveMsgBase);
    const liveCiphertext = new Uint8Array(
      liveAad
        ? peerGroup.create_message_with_aad(peerProvider, peerIdentity, new TextEncoder().encode(livePayload), liveAad)
        : peerGroup.create_message(peerProvider, peerIdentity, new TextEncoder().encode(livePayload)),
    );
    const liveSnap = h.m._toPendingSnapshot(
      cid,
      'application',
      {
        ...liveMsgBase,
        mls_ciphertext: liveCiphertext,
      },
      '2026-12-18T08:05:00.000Z',
      '2026-12-18T08:05:00.000Z',
    );
    await h.storage.savePendingE2eeSnapshots(cid, [...terminalSnaps, liveSnap]);

    // Track _receiveApplicationCheckpoint invocations by message id
    const attemptedIds = [];
    const origRecv = h.m._receiveApplicationCheckpoint.bind(h.m);
    h.m._receiveApplicationCheckpoint = async (routeCid, groupCid, env, retGen) => {
      attemptedIds.push(env.id);
      return origRecv(routeCid, groupCid, env, retGen);
    };

    const nowSec = Math.floor(Date.now() / 1000);
    const commitEventId = '00000000-0000-4000-8000-000000001313';
    const commitEvent = {
      id: commitEventId,
      event_id: commitEventId,
      type: 'protocol',
      cid,
      created_at: '2026-12-18T08:04:00.000Z',
      data: {
        id: commitEventId,
        event_id: commitEventId,
        type: 'commit',
        epoch: nextEpoch,
        group_generation: 0,
        commit: commitBytes,
        user: { id: 'peer-13' },
        device_id: 'peer-dev-13',
        created_at: '2026-12-18T08:04:00.000Z',
        acceptance_context: {
          version: 1,
          event_id: commitEventId,
          cid,
          group_generation: 0,
          epoch: nextEpoch,
          accepted_at: nowSec,
          payload_sha256: sha256Hex(commitBytes),
          provenance: 'bellboy_transition_v1',
        },
      },
    };

    const res = await h.m._processChannelEvents(cid, [commitEvent]);
    // None of the 50 terminal snapshots may EVER hit _receiveApplicationCheckpoint!
    const terminalAttempts = attemptedIds.filter((id) => id.startsWith('term-own-msg-'));
    assert.equal(terminalAttempts.length, 0, `expected 0 terminal retry decrypt calls, got ${terminalAttempts.length}`);
    // The 1 live future-epoch snapshot MUST have been decrypted immediately after the commit!
    assert.ok(res.decrypted.some((m) => m.id === liveMsgId && m.text === 'hello-after-commit-13'),
      'live pending snapshot must still decrypt immediately after commit');
    // The 50 terminal snapshots remain preserved in IDB (no-proof contract), while liveSnap was cleared
    const remainingPending = await h.storage.loadPendingE2eeSnapshots(cid);
    assert.equal(remainingPending.length, 50, '50 terminal snapshots retained while live snapshot cleared');
    assert.ok(!remainingPending.some((s) => s.message?.id === liveMsgId));

    // Also verify _flushPendingSnapshotsForScope skips all 50 terminal snapshots with 0 decrypt attempts
    attemptedIds.length = 0;
    const flushRes = await h.m._flushPendingSnapshotsForScope(cid, 'commit_merged');
    assert.equal(attemptedIds.length, 0, '_flushPendingSnapshotsForScope must not re-attempt terminal snapshots');
    assert.equal(flushRes.pending.length, 50);

    // (b) LKG backup deferral during active sync + automatic flush on _finishSyncGate()
    let lkgCaptureCalls = 0;
    const origLkg = h.m._captureVerifiedLkgBackup.bind(h.m);
    h.m._captureVerifiedLkgBackup = async (trigger) => {
      lkgCaptureCalls += 1;
      return true;
    };
    h.m._scheduleLkgBackup = EncryptionManager.prototype._scheduleLkgBackup.bind(h.m);
    h.m._lastLkgBackupSavedAt = 0;
    h.m._lkgBackupPendingTrigger = null;
    h.m._startSyncGate();
    h.m._scheduleLkgBackup('commit_merged');
    h.m._scheduleLkgBackup('batch_decrypt_commit');
    assert.equal(lkgCaptureCalls, 0, 'LKG backup must defer while _syncing === true');
    assert.equal(h.m._lkgBackupPendingTrigger, 'batch_decrypt_commit');

    // (c) reconcileKeyPackageOwnership deferral during active sync (0 provider.to_bytes() / materialize)
    let toBytesDuringSync = 0;
    const origToBytes = h.m._activeProvider.to_bytes.bind(h.m._activeProvider);
    h.m._activeProvider.to_bytes = () => {
      toBytesDuringSync += 1;
      return origToBytes();
    };
    h.m._keyPackageOwnershipCheckedAt = 0;
    h.m.e2eeClient = {
      getKeyPackageOwnership: async () => { throw new Error('must not call HTTP while syncing'); },
      reconcileKeyPackageOwnership: async () => { throw new Error('must not retire while syncing'); },
    };
    const ownershipResult = await h.m.reconcileKeyPackageOwnership();
    assert.equal(ownershipResult, false, 'reconcileKeyPackageOwnership must defer while _syncing === true');
    assert.equal(toBytesDuringSync, 0, 'deferred reconcileKeyPackageOwnership must never serialize provider.to_bytes()');

    // Finishing sync gate flushes the coalesced LKG backup trigger automatically
    h.m._finishSyncGate();
    assert.equal(lkgCaptureCalls, 1, 'deferred LKG backup trigger must flush once _finishSyncGate() completes');
    h.m._captureVerifiedLkgBackup = origLkg;
  } finally {
    try { peerGroup?.free?.(); } catch {}
    try { peerIdentity?.free?.(); } catch {}
    try { peerProvider?.free?.(); } catch {}
    await h.close();
  }
});

test('#14 WEB-RDY-08: sharded captureMlsRequestProofOwner.verifyDurable tolerates concurrent KP account_bundle write & sibling revision advance', async () => {
  const h = await createShardedFixture(3);
  try {
    assert.equal(h.m.isShardedStorageActive(), true);
    const owner = h.m.captureMlsRequestProofOwner();
    await owner.verifyDurable();

    await h.m._withProviderMutation(async (provider) => {
      const kps = h.m.identity.key_packages_typed(provider, 2);
      for (const kp of kps) kp?.free?.();
      const guard = h.m._providerWriteGuard();
      await h.storage.saveProviderState(h.user, h.device, new Uint8Array(provider.to_bytes()), guard);
      h.m._advanceProviderRevision(guard, { preserveValidShardedProofs: true });
    });

    await assert.doesNotReject(
      () => owner.verifyDurable(),
      'in-flight signed request verifyDurable must not fail closed when concurrent KP write durably updated account_bundle without changing signing identity',
    );

    const origLoad = h.storage.loadShardedIdentityCheckpoint.bind(h.storage);
    let injectedRace = false;
    h.storage.loadShardedIdentityCheckpoint = async (userId, deviceId) => {
      const first = await origLoad(userId, deviceId);
      if (!injectedRace) {
        injectedRace = true;
        await h.m._withProviderMutation(async (provider) => {
          const kps = h.m.identity.key_packages_typed(provider, 1);
          for (const kp of kps) kp?.free?.();
          const guard = h.m._providerWriteGuard();
          await h.storage.saveProviderState(h.user, h.device, new Uint8Array(provider.to_bytes()), guard);
          h.m._advanceProviderRevision(guard, { preserveValidShardedProofs: true });
        });
      }
      return first;
    };
    try {
      await assert.doesNotReject(
        () => owner.verifyDurable(),
        'verifyDurable must perform a bounded re-read when a sibling sharded commit cleanly advances revision mid-read',
      );
      assert.equal(injectedRace, true);
    } finally {
      h.storage.loadShardedIdentityCheckpoint = origLoad;
    }
  } finally {
    await h.close();
  }
});

test('#15 WEB-RDY-08 Security: sharded captureMlsRequestProofOwner.verifyDurable stays 100% fail-closed on unpersisted account_bundle, identity change, uncertainty, or foreign provider', async () => {
  const h = await createShardedFixture(2);
  let foreignProvider = null;
  try {
    const owner = h.m.captureMlsRequestProofOwner();
    await owner.verifyDurable();

    const kps = h.m.identity.key_packages_typed(h.m._activeProvider, 1);
    for (const kp of kps) kp?.free?.();
    await assert.rejects(
      () => owner.verifyDurable(),
      (err) => err?.code === 'provider_checkpoint_conflict',
      'unpersisted in-RAM account_bundle mutation must fail closed',
    );

    await h.m._withProviderMutation(async (provider) => {
      const guard = h.m._providerWriteGuard();
      await h.storage.saveProviderState(h.user, h.device, new Uint8Array(provider.to_bytes()), guard);
      h.m._advanceProviderRevision(guard, { preserveValidShardedProofs: true });
    });
    await owner.verifyDurable();

    const origLoad = h.storage.loadShardedIdentityCheckpoint.bind(h.storage);
    h.storage.loadShardedIdentityCheckpoint = async (userId, deviceId) => {
      const cp = await origLoad(userId, deviceId);
      const mutated = new Uint8Array(cp.identity_bytes);
      mutated[0] ^= 0xff;
      return { ...cp, identity_bytes: mutated };
    };
    await assert.rejects(
      () => owner.verifyDurable(),
      (err) => err?.code === 'provider_checkpoint_conflict',
      'changed durable identity_bytes must fail closed',
    );
    h.storage.loadShardedIdentityCheckpoint = origLoad;

    h.m._providerPersistenceUncertain = true;
    await assert.rejects(
      () => owner.verifyDurable(),
      (err) => err?.code === 'provider_checkpoint_conflict',
      'provider_persistence_uncertain must fail closed',
    );
    h.m._providerPersistenceUncertain = false;

    foreignProvider = new wasm.Provider();
    const realProvider = h.m.provider;
    h.m.provider = foreignProvider;
    await assert.rejects(
      () => owner.verifyDurable(),
      (err) => err?.code === 'provider_checkpoint_conflict',
      'foreign provider swap must fail closed',
    );
    h.m.provider = realProvider;
  } finally {
    try { foreignProvider?.free?.(); } catch {}
    await h.close();
  }
});
