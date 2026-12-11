import assert from 'node:assert/strict';
import { randomUUID, webcrypto } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import 'fake-indexeddb/auto';

globalThis.crypto ??= webcrypto;

import {
  EncryptionManager,
  IndexedDBEncryptionStorage,
  RealtimeMsgSeqGapGate,
  REALTIME_SMALL_GAP_MAX,
  REALTIME_REORDER_HOLD_MS,
  normalizeMlsOperationError,
} from '../dist/encryption/index.mjs';
import { ErmisChat } from '../dist/index.mjs';
import initWasm, * as wasm from '../src/encryption/wasm/openmls_wasm.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmBytes = fs.readFileSync(path.join(__dirname, '../src/encryption/wasm/openmls_wasm_bg.wasm'));
await initWasm({ module_or_path: wasmBytes });
wasm.init();

const enc = new TextEncoder();
const dec = new TextDecoder();
let fixtureSeq = 0;

async function createRealFixture() {
  const user = `def5-bob-${++fixtureSeq}`;
  const device = 'dev-bob-1';
  const cid = `team:def5-${fixtureSeq}-${randomUUID().slice(0, 8)}`;

  const storage = new IndexedDBEncryptionStorage(user);
  const manager = new EncryptionManager();
  Object.assign(manager, {
    storage,
    userId: user,
    deviceId: device,
    _injectedWasm: wasm,
    _epochArchiveEnabled: false,
  });
  await manager._initWasm();
  await manager._initIdentity();
  manager.initialized = true;
  manager.client = {
    activeChannels: {},
    user: { id: user },
    state: { users: {} },
    dispatchEvent: () => {},
  };
  manager._buildFullMessageWithQuoted = async (stored) => stored;
  const repairIssues = [];
  manager._clearRepairIssue = async () => {};
  manager._recordRepairIssue = async (_cid, _msg, reason) => {
    repairIssues.push(reason);
  };

  const aliceProvider = new wasm.Provider();
  const alice = new wasm.Identity(aliceProvider, 'alice');
  const aliceGroup = wasm.Group.create_with_cid(aliceProvider, alice, cid);
  const bobKp = manager.identity.key_package_typed(manager.provider);
  const add = aliceGroup.add_members(aliceProvider, alice, [bobKp]);
  aliceGroup.merge_pending_commit(aliceProvider);
  aliceGroup.save_state(aliceProvider);

  const bobGroup = wasm.Group.join_with_welcome(
    manager.provider,
    add.welcome,
    aliceGroup.export_ratchet_tree(),
  );
  bobGroup.save_state(manager.provider);
  manager.groups.set(cid, bobGroup);
  const marker = {
    cid,
    group_generation: 0,
    group_id: null,
    current_epoch: Number(bobGroup.epoch()),
    status: 'active',
    updated_at: 1,
  };
  manager._groupGenerations.set(cid, marker);
  await manager._persistProviderStrict();

  function encryptSeq(seq, text) {
    const id = `msg-${seq.toString().padStart(4, '0')}`;
    const ts = new Date(Date.UTC(2026, 11, 11, 0, 0, 0, seq * 10)).toISOString();
    const env = {
      id,
      cid,
      e2ee_group_id: cid,
      msg_seq: seq,
      mls_epoch: Number(aliceGroup.epoch()),
      group_generation: 0,
      user: { id: 'alice' },
      created_at: ts,
      updated_at: ts,
    };
    const aad = manager._expectedAadForMessage(cid, cid, env);
    env.mls_ciphertext = aliceGroup.create_message(
      aliceProvider,
      alice,
      enc.encode(JSON.stringify({ text })),
      aad,
    );
    aliceGroup.save_state(aliceProvider);
    return env;
  }

  async function restart() {
    const next = new EncryptionManager();
    const nextStorage = new IndexedDBEncryptionStorage(user);
    Object.assign(next, {
      storage: nextStorage,
      userId: user,
      deviceId: device,
      _injectedWasm: wasm,
      _epochArchiveEnabled: false,
    });
    await next._initWasm();
    await next._initIdentity();
    next.initialized = true;
    next.client = {
      activeChannels: {},
      user: { id: user },
      state: { users: {} },
      dispatchEvent: () => {},
    };
    next._buildFullMessageWithQuoted = async (stored) => stored;
    next._clearRepairIssue = async () => {};
    next._recordRepairIssue = async () => {};
    next.groups.set(cid, wasm.Group.load(next.provider, cid));
    next._groupGenerations.set(cid, marker);
    return next;
  }

  async function close() {
    manager.destroy();
    await storage.close();
    aliceGroup.free();
    alice.free();
    aliceProvider.free();
  }

  return { cid, user, device, storage, manager, aliceProvider, alice, aliceGroup, repairIssues, encryptSeq, restart, close };
}

test('DEF5-L3-WASM: out_of_order_tolerance=128, max_past_epochs=16, and structured decrypt error codes', () => {
  const cid = 'team:def5-wasm-l3';
  const aliceProvider = new wasm.Provider();
  const bobProvider = new wasm.Provider();
  const alice = new wasm.Identity(aliceProvider, 'alice');
  const bob = new wasm.Identity(bobProvider, 'bob');
  const aliceGroup = wasm.Group.create_with_cid(aliceProvider, alice, cid);
  const add = aliceGroup.add_members(aliceProvider, alice, [bob.key_package_typed(bobProvider)]);
  aliceGroup.merge_pending_commit(aliceProvider);
  const bobGroup = wasm.Group.join_with_welcome(bobProvider, add.welcome, aliceGroup.export_ratchet_tree());
  try {
    const cts = [];
    for (let i = 0; i < 140; i += 1) {
      cts.push(aliceGroup.create_message(aliceProvider, alice, enc.encode(JSON.stringify({ text: `m-${i}` }))));
    }

    // Distance 120 (<= 128) MUST succeed
    const p120 = bobGroup.process_application_message(bobProvider, cts[120], undefined);
    assert.equal(JSON.parse(dec.decode(p120.content)).text, 'm-120');
    const p0 = bobGroup.process_application_message(bobProvider, cts[0], undefined);
    assert.equal(JSON.parse(dec.decode(p0.content)).text, 'm-0');

    // Replay of consumed #0 MUST report MessageAlreadyConsumed
    assert.throws(
      () => bobGroup.process_application_message(bobProvider, cts[0], undefined),
      (err) => /\[MessageAlreadyConsumed\]/.test(String(err)),
    );

    // Distance 138 (> 128) MUST report TooDistantInThePast
    bobGroup.process_application_message(bobProvider, cts[139], undefined);
    assert.throws(
      () => bobGroup.process_application_message(bobProvider, cts[1], undefined),
      (err) => /\[TooDistantInThePast\]/.test(String(err)),
    );

    // Own-message MUST report CannotDecryptOwnMessage
    assert.throws(
      () => aliceGroup.process_application_message(aliceProvider, cts[2], undefined),
      (err) => /\[CannotDecryptOwnMessage\]/.test(String(err)),
    );

    // Tampered AEAD ciphertext (within tolerance window, gen 138) MUST report AeadDecryptionError
    const tampered = new Uint8Array(cts[138]);
    tampered[tampered.length - 1] ^= 0x01;
    assert.throws(
      () => bobGroup.process_application_message(bobProvider, tampered, undefined),
      (err) => /\[AeadDecryptionError\]/.test(String(err)),
    );

    // max_past_epochs = 16: advance 12 epochs (<= 16), message from epoch 1 still decrypts
    const ep1Late = aliceGroup.create_message(aliceProvider, alice, enc.encode(JSON.stringify({ text: 'ep1-late' })));
    for (let r = 0; r < 12; r += 1) {
      const upd = aliceGroup.self_update(aliceProvider, alice);
      aliceGroup.merge_pending_commit(aliceProvider);
      bobGroup.process_message(bobProvider, upd.commit);
    }
    const lateDecoded = bobGroup.process_application_message(bobProvider, ep1Late, undefined);
    assert.equal(JSON.parse(dec.decode(lateDecoded.content)).text, 'ep1-late');

    // Advance 17 more epochs (> 16): message from epoch 13 MUST report NoPastEpochData
    const ep13Old = aliceGroup.create_message(aliceProvider, alice, enc.encode(JSON.stringify({ text: 'ep13-old' })));
    for (let r = 0; r < 17; r += 1) {
      const upd = aliceGroup.self_update(aliceProvider, alice);
      aliceGroup.merge_pending_commit(aliceProvider);
      bobGroup.process_message(bobProvider, upd.commit);
    }
    assert.throws(
      () => bobGroup.process_application_message(bobProvider, ep13Old, undefined),
      (err) => /\[NoPastEpochData\]/.test(String(err)),
    );

    // Future epoch MUST report WrongEpoch
    const nextUpd = aliceGroup.self_update(aliceProvider, alice);
    aliceGroup.merge_pending_commit(aliceProvider);
    const futureMsg = aliceGroup.create_message(aliceProvider, alice, enc.encode(JSON.stringify({ text: 'future' })));
    assert.throws(
      () => bobGroup.process_application_message(bobProvider, futureMsg, undefined),
      (err) => /\[WrongEpoch\]/.test(String(err)),
    );
    void nextUpd;
  } finally {
    aliceGroup.free();
    bobGroup.free();
    alice.free();
    bob.free();
    aliceProvider.free();
    bobProvider.free();
  }
});

test('DEF5-L5-CHAOS-1: Out-of-Order WS Storm (100 shuffled msgs, skips > 15 & > 50) -> 100/100 via Gap Gate + scope_sync, 0 TooDistantInThePast', async () => {
  const f = await createRealFixture();
  try {
    const dbRows = [];
    for (let seq = 1; seq <= 100; seq += 1) {
      dbRows.push(f.encryptSeq(seq, `storm-${seq}`));
    }

    let syncCalls = 0;
    f.manager.e2eeClient = { scopeSync: async () => ({}) };
    f.manager._syncChannelFromCursor = async (scopeCid) => {
      syncCalls += 1;
      await f.manager.decryptApplicationMessages(scopeCid, dbRows.slice(1), scopeCid);
      f.manager._getRealtimeGapGate().unlockScope(scopeCid);
      return { cid: scopeCid, status: 'ready' };
    };

    // 1. Anchor lastContiguousSeq = 1
    const first = await f.manager.processE2eeMessage(f.cid, dbRows[0]);
    assert.equal(first?.text, 'storm-1');
    assert.equal(f.manager._getRealtimeGapGate().getLastContiguousSeq(f.cid), 1);

    // 2. Blast #2..#100 completely shuffled (jumps > 15 & > 50)
    const shuffled = [
      dbRows[99], // #100 right after #1 (gap 99 > 5)
      dbRows[60],
      dbRows[25],
      ...dbRows.slice(1, 25).reverse(),
      ...dbRows.slice(26, 60).reverse(),
      ...dbRows.slice(61, 99).reverse(),
    ];
    for (const env of shuffled) {
      await f.manager.processE2eeMessage(f.cid, env);
    }
    const inflight = f.manager._gapSyncInFlight.get(f.cid);
    if (inflight) await inflight;

    assert.equal(syncCalls, 1, '100-msg WS storm must coalesce into 1 scope_sync');
    for (let seq = 1; seq <= 100; seq += 1) {
      const stored = await f.storage.loadMessage(`msg-${seq.toString().padStart(4, '0')}`);
      assert.equal(stored?.text, `storm-${seq}`, `missing or corrupt storm-${seq}`);
    }
    assert.equal(
      f.repairIssues.filter((r) => r === 'forward_secrecy_consumed').length,
      0,
      'zero TooDistantInThePast quarantines',
    );
    assert.equal(f.manager._getRealtimeGapGate().getLastContiguousSeq(f.cid), 100);
  } finally {
    await f.close();
  }
});

test('DEF5-L5-CHAOS-2: (a) Micro-reorder 50ms -> 0 HTTP /sync; (b) Dropped 25 msgs + #50 -> blocks ratchet & recovers 1..50 via scope_sync', async () => {
  const f = await createRealFixture();
  try {
    const dbRows = [];
    for (let seq = 1; seq <= 50; seq += 1) {
      dbRows.push(f.encryptSeq(seq, `gap-${seq}`));
    }

    let syncCalls = 0;
    f.manager.e2eeClient = { scopeSync: async () => ({}) };
    f.manager._syncChannelFromCursor = async (scopeCid) => {
      syncCalls += 1;
      await f.manager.decryptApplicationMessages(scopeCid, dbRows.slice(24), scopeCid);
      f.manager._getRealtimeGapGate().unlockScope(scopeCid);
      return { cid: scopeCid, status: 'ready' };
    };

    // Part (a): Micro-reorder (#1 arrives, then #3 arrives 50ms BEFORE #2 -> 0 /sync!)
    const m1 = await f.manager.processE2eeMessage(f.cid, dbRows[0]);
    assert.equal(m1?.text, 'gap-1');
    const m3Held = await f.manager.processE2eeMessage(f.cid, dbRows[2]);
    assert.equal(m3Held, null, 'seq=3 must be held in 250ms reorder buffer');
    assert.equal(syncCalls, 0);
    assert.equal(f.manager._getRealtimeGapGate().getHoldCount(f.cid), 1);

    await new Promise((r) => setTimeout(r, 50));
    const m2 = await f.manager.processE2eeMessage(f.cid, dbRows[1]);
    assert.equal(m2?.text, 'gap-2');
    // Wait for queued sequential drain of held #3
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(syncCalls, 0, 'micro-reorder within 250ms must spend 0 HTTP /sync calls');
    assert.equal((await f.storage.loadMessage('msg-0003'))?.text, 'gap-3');
    assert.equal(f.manager._getRealtimeGapGate().microReorderHits, 1);
    assert.equal(f.manager._getRealtimeGapGate().getLastContiguousSeq(f.cid), 3);

    // Part (b): Deliver #4..#24 normally, drop #25..#49 on WS, inject #50
    for (let seq = 4; seq <= 24; seq += 1) {
      const m = await f.manager.processE2eeMessage(f.cid, dbRows[seq - 1]);
      assert.equal(m?.text, `gap-${seq}`);
    }
    assert.equal(syncCalls, 0);

    const m50 = await f.manager.processE2eeMessage(f.cid, dbRows[49]);
    assert.equal(m50, null, '#50 must not decrypt ahead of dropped #25..#49');
    const inflight = f.manager._gapSyncInFlight.get(f.cid);
    if (inflight) await inflight;

    assert.equal(syncCalls, 1, 'large dropped gap must trigger 1 scope_sync');
    for (let seq = 1; seq <= 50; seq += 1) {
      assert.equal(
        (await f.storage.loadMessage(`msg-${seq.toString().padStart(4, '0')}`))?.text,
        `gap-${seq}`,
        `expected gap-${seq} recovered in exact order`,
      );
    }
    assert.equal(f.manager._getRealtimeGapGate().getLastContiguousSeq(f.cid), 50);
  } finally {
    await f.close();
  }
});

test('DEF5-L5-CHAOS-3: Crash/SIGKILL between decrypt & DB persist + Same-epoch TooDistantInThePast LKG self-rescue -> 0 lost msgs', async () => {
  const f = await createRealFixture();
  let restarted = null;
  try {
    const env1 = f.encryptSeq(1, 'crash-safe-1');
    const env2 = f.encryptSeq(2, 'lkg-rescued-2');

    // Part (a): Inject crash right before IndexedDB checkpoint commit after process_application_message
    const realSave = f.storage.saveApplicationReceiveCheckpoint.bind(f.storage);
    let failOnce = true;
    f.storage.saveApplicationReceiveCheckpoint = async (cp) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('simulated_sigkill_before_idb_commit');
      }
      return realSave(cp);
    };

    const crashed = await f.manager.processE2eeMessage(f.cid, env1);
    assert.equal(crashed, null, 'crash before DB commit must not return plaintext');
    assert.equal(await f.storage.loadMessage('msg-0001'), null);

    // Cold restart from IndexedDB: durable provider never advanced ratchet -> replay succeeds with 0 loss!
    restarted = await f.restart();
    const replayed = await restarted.processE2eeMessage(f.cid, env1);
    assert.equal(replayed?.text, 'crash-safe-1');
    assert.equal((await restarted.storage.loadMessage('msg-0001'))?.text, 'crash-safe-1');

    // Part (b): Save verified LKG backup at current epoch BEFORE forcing same-epoch ratchet overrun (> 128)
    restarted._scheduleLkgBackup('commit_merged');
    await restarted.flushPendingLkgBackup();
    const lkg = await restarted.storage.loadLkgProviderBackup(restarted.userId, restarted.deviceId);
    assert.ok(lkg, 'LKG backup must be persisted before fault');

    const liveGroup = restarted.groups.get(f.cid);
    for (let k = 0; k < 135; k += 1) {
      const skip = f.aliceGroup.create_message(
        f.aliceProvider,
        f.alice,
        enc.encode(JSON.stringify({ text: `skip-${k}` })),
      );
      liveGroup.process_application_message(restarted.provider, skip, undefined);
    }
    liveGroup.save_state(restarted.provider);
    await restarted._persistProviderStrict();

    let lkgRescueSyncTriggered = false;
    const rescueIssues = [];
    restarted._recordRepairIssue = async (_c, _m, reason) => rescueIssues.push(reason);
    restarted.e2eeClient = { scopeSync: async () => ({}) };
    restarted._syncChannelFromCursor = async (scopeCid) => {
      lkgRescueSyncTriggered = true;
      await restarted.decryptApplicationMessages(scopeCid, [env2], scopeCid);
      restarted._getRealtimeGapGate().unlockScope(scopeCid);
      return { cid: scopeCid, status: 'ready' };
    };

    // Deliver env2 -> live group hits [TooDistantInThePast] in same epoch -> LKG rollback + scope_sync rescues it!
    await restarted.processE2eeMessage(f.cid, env2);
    const inflight = restarted._gapSyncInFlight.get(f.cid);
    if (inflight) await inflight;

    assert.equal(lkgRescueSyncTriggered, true, 'same-epoch TooDistantInThePast must trigger LKG self-rescue');
    assert.equal((await restarted.storage.loadMessage('msg-0002'))?.text, 'lkg-rescued-2');
    assert.equal(
      rescueIssues.filter((r) => r === 'forward_secrecy_consumed').length,
      0,
      'rescued message must NOT be quarantined',
    );
  } finally {
    if (restarted) {
      const s = restarted.storage;
      restarted.destroy();
      await s?.close?.();
    }
    await f.close();
  }
});

test('DEF5-L1-UNIT: RealtimeMsgSeqGapGate defaults match spec (smallGapMax=5, reorderHoldMs=250) and timer escalates on timeout', async () => {
  assert.equal(REALTIME_SMALL_GAP_MAX, 5);
  assert.equal(REALTIME_REORDER_HOLD_MS, 250);
  const escalations = [];
  const gate = new RealtimeMsgSeqGapGate({
    reorderHoldMs: 40,
    onGapEscalated: (scope, cid, reason) => escalations.push({ scope, cid, reason }),
  });
  try {
    gate.recordContiguousSeq('team:c1', 'team:c1', 10);
    const d1 = gate.evaluateIncoming('team:c1', 'team:c1', 12, { id: 'm12' });
    assert.equal(d1.action, 'hold_reorder');
    assert.equal(escalations.length, 0);
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(escalations.length, 1);
    assert.equal(escalations[0].reason, 'reorder_timeout');
    assert.equal(gate.isScopeGapLocked('team:c1'), true);
    assert.equal(gate.evaluateIncoming('team:c1', 'team:c1', 13, { id: 'm13' }).action, 'defer_locked');
    gate.unlockScope('team:c1');
    assert.equal(gate.isScopeGapLocked('team:c1'), false);
  } finally {
    gate.destroy();
  }
});

test('DEF5-L3-ERRORS: normalizeMlsOperationError maps WrongEpoch to mls_protocol_epoch_gap and all structured decrypt codes', () => {
  const mk = (name) => ({ code_name: () => name, free: () => {} });
  assert.equal(normalizeMlsOperationError(mk('WrongEpoch')).code, 'mls_protocol_epoch_gap');
  assert.equal(normalizeMlsOperationError(mk('EpochConflict')).code, 'mls_protocol_epoch_gap');
  assert.equal(normalizeMlsOperationError(mk('TooDistantInThePast')).code, 'mls_too_distant_in_the_past');
  assert.equal(normalizeMlsOperationError(mk('TooDistantInTheFuture')).code, 'mls_too_distant_in_the_future');
  assert.equal(normalizeMlsOperationError(mk('NoPastEpochData')).code, 'mls_no_past_epoch_data');
  assert.equal(normalizeMlsOperationError(mk('CannotDecryptOwnMessage')).code, 'mls_cannot_decrypt_own_message');
  assert.equal(normalizeMlsOperationError(mk('AeadDecryptionError')).code, 'mls_aead_decryption_error');
  assert.equal(normalizeMlsOperationError(mk('MessageAlreadyConsumed')).code, 'mls_message_already_consumed');
});

test('BUG-WEB-STALE-WELCOME-DEADLOCK-01: _recoverEpochStaleGroup catches welcome_disposition_required on replay and self-heals via retained rejoin', async () => {
  const f = await createRealFixture();
  try {
    let rejoinCalled = false;
    let fakeEpoch = 2;
    f.manager.getEpoch = () => fakeEpoch;
    f.manager.ensureChannelReady = async () => {
      const err = new Error('[Encryption] welcome_disposition_required');
      err.code = 'welcome_disposition_required';
      throw err;
    };
    f.manager._syncChannelFromCursor = async () => {
      const err = new Error('[Encryption] welcome_disposition_required');
      err.code = 'welcome_disposition_required';
      throw err;
    };
    f.manager._rejoinEpochStaleGroup = async () => {
      rejoinCalled = true;
      fakeEpoch = 5;
      return fakeEpoch;
    };
    const staleErr = { response: { status: 400, data: { code: 'epoch_stale', current_epoch: 4 } } };
    const recovered = await f.manager._recoverEpochStaleGroup('team', f.cid.slice(5), f.cid, staleErr);
    assert.equal(rejoinCalled, true, 'Must fall through to retained rejoin when replay throws welcome_disposition_required');
    assert.equal(recovered, 5);
  } finally {
    await f.close();
  }
});

test('BUG-WEB-PAST-EPOCH-AEAD-01: _isPastEpochTerminalDecryptError quarantines past-epoch AeadDecryptionError while keeping same-epoch non-terminal', async () => {
  const f = await createRealFixture();
  try {
    assert.equal(f.manager._isPastEpochTerminalDecryptError(39, { mls_epoch: 37 }, 'AeadDecryptionError'), true);
    assert.equal(f.manager._isPastEpochTerminalDecryptError(39, { mls_epoch: 39 }, 'AeadDecryptionError'), false);
    assert.equal(f.manager._isPastEpochTerminalDecryptError(39, { mls_epoch: 40 }, 'AeadDecryptionError'), false);
  } finally {
    await f.close();
  }
});

test('BUG-WEB-GAP-GATE-LOCK-STUCK-01: _triggerGapScopeSync drains multi-page has_more, unlocks scope, and includes observed topic CIDs', async () => {
  const f = await createRealFixture();
  try {
    const topicCid = `topic:sub-${randomUUID().slice(0, 8)}`;
    f.manager._getRealtimeGapGate().recordContiguousSeq(topicCid, f.cid, 10);
    assert.ok(f.manager._pendingRouteCidsForScope(f.cid).includes(topicCid));

    let calls = 0;
    let flushed = false;
    f.manager.e2eeClient = { scopeSync: async () => ({}) };
    f.manager._syncChannelFromCursor = async (scopeCid) => {
      calls += 1;
      if (calls === 1) {
        return {
          cid: scopeCid,
          status: 'syncing',
          has_more: true,
          needs_retry: false,
          processed_event_cursor: { created_at: '2026-12-11T00:00:01.000Z', event_id: 'ev-1' },
        };
      }
      return {
        cid: scopeCid,
        status: 'ready',
        has_more: false,
        needs_retry: false,
        processed_event_cursor: { created_at: '2026-12-11T00:00:02.000Z', event_id: 'ev-2' },
      };
    };
    f.manager._flushPendingSnapshotsForScope = async () => {
      flushed = true;
      return { decrypted: [], pending: [] };
    };

    f.manager._getRealtimeGapGate().lockScope(f.cid);
    await f.manager._triggerGapScopeSync(f.cid, 'reorder_timeout');
    assert.equal(calls, 2, 'Must drain has_more pages until ready');
    assert.equal(f.manager._getRealtimeGapGate().isScopeGapLocked(f.cid), false, 'Must unlock scope after converging ready');
    assert.equal(flushed, true, 'Must flush pending snapshots after unlocking');
  } finally {
    await f.close();
  }
});

test('BUG-WEB-TIMELINE-ORDER-INVERSION-01: ChannelState.addMessageSorted orders concurrent messages by canonical msg_seq over skewed timestamps', () => {
  const client = new ErmisChat('local-key', 'local-project', 'http://example.test', { browser: false, logger: () => {} });
  client.userID = 'u1';
  client.user = { id: 'u1' };
  const ch = client.channel('team', 'order-test');
  ch.state.addMessageSorted({
    id: 'm-own',
    text: 'W1-001',
    status: 'sending',
    created_at: '2026-12-11T02:25:00.100Z',
  });
  ch.state.addMessageSorted({
    id: 'm-peer',
    text: 'W2-001',
    status: 'received',
    msg_seq: 1473,
    created_at: '2026-12-11T02:25:00.200Z',
  });
  // Server confirmation updates m-own with canonical msg_seq 1474 (created_at still earlier than m-peer!).
  ch.state.addMessageSorted({
    id: 'm-own',
    text: 'W1-001',
    status: 'received',
    msg_seq: 1474,
    created_at: '2026-12-11T02:25:00.100Z',
  }, false, false);
  const seqs = ch.state.latestMessages.map((m) => m.msg_seq);
  assert.deepEqual(seqs, [1473, 1474], 'Canonical msg_seq 1473 MUST precede 1474');
});

test('BUG-WEB-OUTBOUND-SEQ-GAP-SKIP-01: observeKnownSeq preserves missing gap, resolves micro-races without /sync, and escalates genuine offline gaps', async () => {
  const escalations = [];
  const gate = new RealtimeMsgSeqGapGate({
    reorderHoldMs: 40,
    onGapEscalated: (scope, cid, reason) => escalations.push({ scope, cid, reason }),
  });
  try {
    // 1. Concurrent micro-race: last=100, own POST returns 102 before peer 101 arrives -> 0 /sync!
    gate.recordContiguousSeq('topic:t1', 'team:g1', 100);
    assert.deepEqual(gate.observeKnownSeq('topic:t1', 'team:g1', 102), []);
    assert.equal(gate.getLastContiguousSeq('topic:t1'), 100, 'Must NOT jump lastContiguous past missing 101');
    const held103 = gate.evaluateIncoming('topic:t1', 'team:g1', 103, { id: 'm103' });
    assert.equal(held103.action, 'hold_reorder');
    // Peer 101 arrives within 40ms -> advances seamlessly across known 102 and drains 103!
    const ready = gate.recordContiguousSeq('topic:t1', 'team:g1', 101);
    assert.deepEqual(ready.map((m) => m.id), ['m103']);
    assert.equal(gate.getLastContiguousSeq('topic:t1'), 102);
    assert.equal(escalations.length, 0);

    // 2. Genuine offline gap (4 missed msgs 1444..1447, own POST returns 1448):
    //    Must NOT jump anchor to 1448 and MUST escalate to scope_sync after reorderHoldMs!
    gate.recordContiguousSeq('topic:t2', 'team:g2', 1443);
    gate.observeKnownSeq('topic:t2', 'team:g2', 1448);
    assert.equal(gate.getLastContiguousSeq('topic:t2'), 1443);
    // Repeated cached WS echo of 1448 must still NOT jump anchor
    gate.observeKnownSeq('topic:t2', 'team:g2', 1448);
    assert.equal(gate.getLastContiguousSeq('topic:t2'), 1443);
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(escalations.length, 1);
    assert.equal(escalations[0].scope, 'team:g2');
    assert.equal(escalations[0].reason, 'reorder_timeout');
    assert.equal(gate.isScopeGapLocked('team:g2'), true);

    // 3. Large outbound gap (> 5): escalates immediately with large_gap!
    gate.recordContiguousSeq('topic:t3', 'team:g3', 500);
    gate.observeKnownSeq('topic:t3', 'team:g3', 510);
    assert.equal(gate.getLastContiguousSeq('topic:t3'), 500);
    assert.equal(gate.isScopeGapLocked('team:g3'), true);
    assert.equal(escalations.length, 2);
    assert.equal(escalations[1].reason, 'large_gap');
  } finally {
    gate.destroy();
  }
});

test('BUG-WEB-GAP-SYNC-RELOCK-RACE-01: re-locking scope while _flushPendingSnapshotsForScope is awaiting automatically triggers follow-up sync and never strands scope locked', async () => {
  const f = await createRealFixture();
  try {
    let syncCalls = 0;
    let relockedOnce = false;
    f.manager.e2eeClient = { scopeSync: async () => ({}) };
    f.manager._syncChannelFromCursor = async (scopeCid) => {
      syncCalls += 1;
      return {
        cid: scopeCid,
        status: 'ready',
        has_more: false,
        needs_retry: false,
      };
    };
    f.manager._flushPendingSnapshotsForScope = async (scopeCid) => {
      if (!relockedOnce) {
        relockedOnce = true;
        // Simulate a concurrent reorder_timeout re-locking the scope while work1 is awaiting flush!
        f.manager._getRealtimeGapGate().lockScope(scopeCid);
        void f.manager._triggerGapScopeSync(scopeCid, 'reorder_timeout');
      }
      return { decrypted: [], pending: [] };
    };

    f.manager._getRealtimeGapGate().lockScope(f.cid);
    await f.manager._triggerGapScopeSync(f.cid, 'reorder_timeout');
    // Wait for follow-up sync spawned in finally()
    const followUp = f.manager._gapSyncInFlight.get(f.cid);
    if (followUp) await followUp;

    assert.equal(syncCalls, 2, 'Follow-up scope_sync MUST run after re-lock during flush');
    assert.equal(
      f.manager._getRealtimeGapGate().isScopeGapLocked(f.cid),
      false,
      'Scope must NEVER remain stranded in _gapLockedScopes',
    );
  } finally {
    await f.close();
  }
});

test('BUG-WEB-UNCERTAIN-NO-AUTOHEAL-01: setting _providerPersistenceUncertain automatically arms LKG auto-heal without manual sync()', async () => {
  const f = await createRealFixture();
  try {
    f.manager._scheduleLkgBackup('commit_merged');
    await f.manager.flushPendingLkgBackup();
    assert.equal(f.manager._autoHealState, null);
    let rollbackCalls = 0;
    const origRollback = f.manager.recoverFromLkgProviderBackup.bind(f.manager);
    f.manager.recoverFromLkgProviderBackup = async (reason) => {
      rollbackCalls += 1;
      return origRollback(reason);
    };
    f.manager.sync = async () => {};
    // Speed up test backoff cleanly
    const origBackoff = EncryptionManager._AUTO_HEAL_BACKOFF_MS;
    EncryptionManager._AUTO_HEAL_BACKOFF_MS = [30, 60, 120];
    try {
      // Simulate live event flipping _providerPersistenceUncertain = true (NO sync() called!)
      f.manager._providerPersistenceUncertain = true;
      assert.ok(f.manager._autoHealState?.timer, 'Auto-heal timer MUST be armed immediately when uncertain flips true');
      await new Promise((r) => setTimeout(r, 150));
      assert.ok(rollbackCalls >= 1, 'recoverFromLkgProviderBackup MUST run automatically');
      assert.equal(f.manager._providerPersistenceUncertain, false, 'provider_persistence_uncertain MUST self-heal to false');
    } finally {
      EncryptionManager._AUTO_HEAL_BACKOFF_MS = origBackoff;
    }
  } finally {
    await f.close();
  }
});

test('SH-MANUAL-RETRY-WEB-01: manual Try again recovers LKG uncertainty, escalates stuck groups, restores retry button on failure, and respects manual_intervention_required', async () => {
  const f = await createRealFixture();
  try {
    // (a) provider_persistence_uncertain -> manual Try again rolls back to LKG backup and restores ready
    f.manager._scheduleLkgBackup('commit_merged');
    await f.manager.flushPendingLkgBackup();
    const origBackoff = EncryptionManager._AUTO_HEAL_BACKOFF_MS;
    EncryptionManager._AUTO_HEAL_BACKOFF_MS = [60_000];
    try {
      f.manager._providerPersistenceUncertain = true;
      let ensureCalls = 0;
      const origReconcileRefresh = f.manager.reconcileGroupInfoRefresh.bind(f.manager);
      f.manager.reconcileGroupInfoRefresh = async () => {};
      f.manager.recoverMlsGeneration = async () => ({
        cid: f.cid,
        generation: 0,
        epoch: f.manager.getEpoch(f.cid),
        status: 'recovered',
        reason: 'ok',
        retryable: false,
      });
      f.manager.ensureChannelReady = async () => {
        ensureCalls += 1;
        f.manager._publishCommonState(f.manager._commonSnapshot(f.cid, 'ready', 'local_checkpoint_verified'));
        return { status: 'ready', epoch: f.manager.getEpoch(f.cid) };
      };
      await f.manager.retryMlsChannelRecovery(f.cid);
      assert.equal(f.manager._providerPersistenceUncertain, false, 'Manual retry MUST recover from LKG backup');
      assert.equal(ensureCalls, 1);
      assert.equal(f.manager.getMlsRecoveryPresentation(f.cid), undefined, 'Ready scope MUST clear recovery banner');

      // (b) Stuck local group (welcome_disposition_required) -> manual Try again escalates to _rejoinEpochStaleGroup -> ready
      let rejoinCalls = 0;
      f.manager._publishCommonState(f.manager._commonSnapshot(f.cid, 'repairing', 'welcome_disposition_required'));
      f.manager.ensureChannelReady = async () => ({
        status: 'needs_retry',
        epoch: f.manager.getEpoch(f.cid),
        sync_state: { status: 'needs_retry', needs_retry: true, error: 'welcome_disposition_required' },
      });
      f.manager._rejoinEpochStaleGroup = async () => {
        rejoinCalls += 1;
        return f.manager.getEpoch(f.cid) + 1;
      };
      f.manager.refreshE2eeState = async () => {
        const snap = f.manager._commonSnapshot(f.cid, 'ready', 'local_checkpoint_verified');
        f.manager._publishCommonState(snap);
        return snap;
      };
      await f.manager.retryMlsChannelRecovery(f.cid);
      assert.equal(rejoinCalls, 1, 'Manual retry MUST escalate stuck local group via retained rejoin');
      assert.equal(f.manager.getMlsRecoveryPresentation(f.cid), undefined);

      // (c) Transient failure returning needs_retry without throwing -> MUST NOT hang in checking; MUST restore retry button
      f.manager._publishCommonState(f.manager._commonSnapshot(f.cid, 'repairing', 'network_offline'));
      f.manager._setMlsRecoveryPresentation(f.cid, { phase: 'retry' });
      f.manager.ensureChannelReady = async () => ({
        status: 'needs_retry',
        epoch: f.manager.getEpoch(f.cid),
        sync_state: { status: 'needs_retry', needs_retry: true, error: 'network_offline' },
      });
      rejoinCalls = 0;
      await f.manager.retryMlsChannelRecovery(f.cid);
      assert.equal(rejoinCalls, 0, 'Transient network failure MUST NOT trigger external rejoin on healthy group');
      assert.equal(
        f.manager.getMlsRecoveryPresentation(f.cid)?.phase,
        'retry',
        'Non-ready outcome MUST restore phase=retry so Try again button reappears immediately',
      );

      // (d) manual_intervention_required MUST NEVER be bypassed by manual retry
      f.manager._recoveryControls.set(f.cid, {
        group_generation: 0,
        recovery_action: 'manual_intervention_required',
        recovery_revision: 'rev-1',
      });
      f.manager._publishCommonState(f.manager._commonSnapshot(f.cid, 'repairing', 'welcome_disposition_required'));
      f.manager.recoverMlsGeneration = async () => {
        const res = {
          cid: f.cid,
          generation: 0,
          epoch: f.manager.getEpoch(f.cid),
          status: 'manual_intervention_required',
          reason: 'repair_timeout_elapsed',
          retryable: false,
        };
        f.manager._presentGenerationRecovery(f.cid, res);
        return res;
      };
      rejoinCalls = 0;
      await f.manager.retryMlsChannelRecovery(f.cid);
      assert.equal(rejoinCalls, 0, 'manual_intervention_required MUST NEVER escalate');
      assert.equal(f.manager.getMlsRecoveryPresentation(f.cid)?.phase, 'support');
      f.manager.reconcileGroupInfoRefresh = origReconcileRefresh;
    } finally {
      EncryptionManager._AUTO_HEAL_BACKOFF_MS = origBackoff;
    }
  } finally {
    await f.close();
  }
});

test('BUG-WEB-GAP-SYNC-EMPTY-EVENT-ID-01: _triggerGapScopeSync always sends valid ZERO_EVENT_ID when no cursor is saved yet', async () => {
  const f = await createRealFixture();
  try {
    f.manager.e2eeClient = {};
    let capturedSince = null;
    f.manager._syncChannelFromCursor = async (_cid, since) => {
      capturedSince = since;
      return { status: 'ready', has_more: false, needs_retry: false };
    };
    f.manager._getRealtimeGapGate().lockScope(f.cid);
    await f.manager._triggerGapScopeSync(f.cid, 'reorder_timeout');
    assert.ok(capturedSince, '_syncChannelFromCursor must be invoked');
    assert.equal(
      capturedSince.event_id,
      '00000000-0000-0000-0000-000000000000',
      'event_id MUST be valid ZERO_EVENT_ID (never empty string) for creator scopes without saved cursor',
    );
  } finally {
    await f.close();
  }
});

test('BUG-WEB-PENDING-SNAPSHOT-CLOBBER-01: concurrent _rememberPendingE2eeSnapshot during _flushPendingSnapshotsForScope is never overwritten and drains completely', async () => {
  const f = await createRealFixture();
  try {
    const m1 = f.encryptSeq(1, 'CLOBBER-MSG-1');
    const m2 = f.encryptSeq(2, 'CLOBBER-MSG-2');
    const m3 = f.encryptSeq(3, 'CLOBBER-MSG-3');

    await f.manager._rememberPendingE2eeSnapshot(f.cid, m1);

    let injectedConcurrent = false;
    const origDecrypt = f.manager.decryptApplicationMessages.bind(f.manager);
    f.manager.decryptApplicationMessages = async (scopeCid, messages) => {
      if (!injectedConcurrent) {
        injectedConcurrent = true;
        // Simulate 2 realtime messages arriving concurrently while pass 1 is awaiting decryptApplicationMessages
        await Promise.all([
          f.manager._rememberPendingE2eeSnapshot(f.cid, m2),
          f.manager._rememberPendingE2eeSnapshot(f.cid, m3),
        ]);
      }
      return origDecrypt(scopeCid, messages);
    };

    const res = await f.manager._flushPendingSnapshotsForScope(f.cid, 'gap_sync_reorder_timeout');
    const texts = res.decrypted.map((m) => m.text).sort();
    assert.deepEqual(
      texts,
      ['CLOBBER-MSG-1', 'CLOBBER-MSG-2', 'CLOBBER-MSG-3'],
      'Snapshots written concurrently during flush MUST NOT be clobbered and MUST all decrypt',
    );
    const remaining = await f.storage.loadPendingE2eeSnapshots(f.cid);
    assert.equal(remaining.length, 0);
  } finally {
    await f.close();
  }
});

test('BUG-WEB-GAP-FLUSH-LEAPFROG-01: gap-aware _flushPendingSnapshotsForScope never leapfrogs missing msg_seq when /sync lags behind concurrent commit, and drains cleanly once missing seq arrives', async () => {
  const f = await createRealFixture();
  try {
    const m72 = f.encryptSeq(72, 'LEAP-72');
    const m73 = f.encryptSeq(73, 'LEAP-73');
    const m74 = f.encryptSeq(74, 'LEAP-74');
    const m75 = f.encryptSeq(75, 'LEAP-75');

    // Decrypt 72 normally -> anchor is 72
    const dec72 = await f.manager.decryptApplicationMessages(f.cid, [m72]);
    assert.equal(dec72.decrypted.length, 1);
    assert.equal(f.manager._getRealtimeGapGate().getLastContiguousSeq(f.cid), 72);

    // Out-of-order 74 & 75 arrive and are buffered while 73 hasn't committed to DB yet
    await f.manager._rememberPendingE2eeSnapshot(f.cid, m74);
    await f.manager._rememberPendingE2eeSnapshot(f.cid, m75);
    f.manager._getRealtimeGapGate().lockScope(f.cid);

    // Gap-aware flush MUST NOT decrypt 74/75 or jump lastContiguousSeq past missing 73
    const blockedRes = await f.manager._flushPendingSnapshotsForScope(f.cid, 'gap_sync_reorder_timeout', {
      respectGapGate: true,
    });
    assert.equal(blockedRes.gapBlocked, true, 'Must report gapBlocked while seq 73 is missing');
    assert.equal(blockedRes.decrypted.length, 0, 'Must NOT decrypt seq 74/75 ahead of missing seq 73');
    assert.equal(f.manager._getRealtimeGapGate().getLastContiguousSeq(f.cid), 72, 'lastContiguousSeq MUST remain 72');
    assert.equal((await f.storage.loadPendingE2eeSnapshots(f.cid)).length, 2, 'seq 74/75 must stay buffered');

    // Now /sync retry #1 fetches & decrypts delayed seq 73 -> lastContiguousSeq becomes 73
    const dec73 = await f.manager.decryptApplicationMessages(f.cid, [m73]);
    assert.equal(dec73.decrypted.length, 1);
    assert.equal(f.manager._getRealtimeGapGate().getLastContiguousSeq(f.cid), 73);

    // Gap-aware flush immediately drains 74 & 75 in strict ascending order -> 72 -> 73 -> 74 -> 75!
    const healedRes = await f.manager._flushPendingSnapshotsForScope(f.cid, 'gap_sync_reorder_timeout', {
      respectGapGate: true,
    });
    assert.equal(healedRes.gapBlocked, false);
    assert.deepEqual(
      healedRes.decrypted.map((m) => m.text),
      ['LEAP-74', 'LEAP-75'],
    );
    assert.equal(f.manager._getRealtimeGapGate().getLastContiguousSeq(f.cid), 75);
    assert.equal((await f.storage.loadPendingE2eeSnapshots(f.cid)).length, 0);

    // Also verify non-E2EE system message seq 76 advances contiguous anchor without false gap (once unlocked)
    f.manager._getRealtimeGapGate().unlockScope(f.cid);
    f.manager.observeNonE2eeMessageSeq(f.cid, { id: 'sys-76', cid: f.cid, msg_seq: 76, type: 'system' });
    assert.equal(f.manager._getRealtimeGapGate().getLastContiguousSeq(f.cid), 76);
  } finally {
    await f.close();
  }
});

test('BUG-WEB-HISTORY-TAIL-MISS-SYNC-01: scheduleHistoryCacheMissSync triggers rate-limited scope_sync for live-epoch uncached history rows and ignores past-epoch rows', async () => {
  const f = await createRealFixture();
  try {
    f.manager.e2eeClient = {};
    const triggered = [];
    f.manager._triggerGapScopeSync = async (scopeCid, reason) => {
      triggered.push({ scopeCid, reason });
    };
    const localEp = f.manager._localEpoch(f.cid);
    // Past-epoch message MUST NOT spam scope_sync (only relevant if localEp > 0)
    const pastTriggered = f.manager.scheduleHistoryCacheMissSync(f.cid, [{ id: 'old-1', mls_epoch: localEp - 1 }]);
    assert.equal(pastTriggered, false, 'Past-epoch uncached rows must not trigger live scope_sync');
    assert.equal(triggered.length, 0);

    // Current-epoch tail message dropped by WS MUST trigger scope_sync even with archive disabled
    const liveTriggered = f.manager.scheduleHistoryCacheMissSync(f.cid, [{ id: 'tail-75', mls_epoch: localEp }]);
    assert.equal(liveTriggered, true, 'Current-epoch uncached tail row must trigger scope_sync');
    assert.equal(triggered.length, 1);
    assert.equal(triggered[0].reason, 'history_cache_miss');

    // Immediate repeated call within 2s cooldown MUST be suppressed
    const throttled = f.manager.scheduleHistoryCacheMissSync(f.cid, [{ id: 'tail-75', mls_epoch: localEp }]);
    assert.equal(throttled, false, 'Repeated calls within 2s cooldown must be throttled');
    assert.equal(triggered.length, 1);
  } finally {
    await f.close();
  }
});

test('BUG-WEB-UNCERTAIN-OUTBOUND-FENCE-DEADLOCK-01: provider_persistence_uncertain with outbound_fence_advanced reconciles safely from authoritative durable checkpoint while preserving signer_mismatch fail-closed', async () => {
  const f = await createRealFixture();
  try {
    // Capture a valid active durable checkpoint in storage
    const validBytes = new Uint8Array(f.manager.provider.to_bytes());
    f.storage.loadProviderCheckpoint = async () => ({
      revision: 'rev-live-42',
      provider_bytes: validBytes,
    });
    f.storage.saveProviderState = async () => {};
    f.manager._providerDurableBase = {
      storage: f.storage,
      userId: f.manager.userId,
      deviceId: f.manager.deviceId,
      revision: 'rev-live-42',
    };

    // 1. Security fence (signer_mismatch) MUST stay fail-closed!
    f.storage.rollbackToLkgProviderBackup = async () => ({
      rolledBack: false,
      reason: 'signer_mismatch',
    });
    f.manager._providerPersistenceUncertainFlag = true;
    const refused = await f.manager.recoverFromLkgProviderBackup('auto_heal_persistence_uncertain');
    assert.equal(refused, false, 'signer_mismatch must remain strictly fail-closed');
    assert.equal(f.manager._providerPersistenceUncertainFlag, true);

    // 2. outbound_fence_advanced MUST reconcile safely from authoritative durable checkpoint!
    f.storage.rollbackToLkgProviderBackup = async () => ({
      rolledBack: false,
      reason: 'outbound_fence_advanced',
    });
    const healed = await f.manager.recoverFromLkgProviderBackup('auto_heal_persistence_uncertain');
    assert.equal(healed, true, 'outbound_fence_advanced must reconcile from durable checkpoint instead of bricking');
    assert.equal(f.manager._providerPersistenceUncertainFlag, false, 'uncertainty flag must clear after reconciliation');
    assert.ok(f.manager.groups.has(f.cid), 'active group must remain loaded after reconciliation');
  } finally {
    await f.close();
  }
});

test('BUG-WEB-CANCELED-DRAFT-BLOCKS-LEAVE-01: unsealed canceled/failed_terminal drafts do not block loadMlsCleanupState while active sending/sealed rows still fence leave', async () => {
  const f = await createRealFixture();
  try {
    const cid = f.cid;
    const base = {
      cid,
      e2ee_group_id: cid,
      channel_type: 'team',
      channel_id: cid.slice(5),
      operation_kind: 'send',
      text: 'draft',
      payload: { text: 'draft' },
      e2ee_attachment_ids: [],
      send_envelope: {},
      retry_count: 0,
      created_at: Date.now(),
      updated_at: Date.now(),
    };
    await f.storage.savePendingE2eeSend({ ...base, message_id: 'canceled-unsealed', status: 'canceled', last_error: 'user_canceled' });
    await f.storage.savePendingE2eeSend({ ...base, message_id: 'failed-terminal-unsealed', status: 'failed_terminal', last_error: 'terminal' });
    const cleanState = await f.storage.loadMlsCleanupState(cid);
    assert.equal(cleanState.pending_sends.length, 0, 'Unsealed canceled and failed_terminal drafts MUST NOT block channel leave');

    // A sealed or active sending row MUST still fence cleanup!
    await f.storage.savePendingE2eeSend({ ...base, message_id: 'active-sending', status: 'sending' });
    const fencedState = await f.storage.loadMlsCleanupState(cid);
    assert.equal(fencedState.pending_sends.length, 1, 'Active sending rows must still fence leave');
  } finally {
    await f.close();
  }
});

test('BUG-WEB-RETRY-UNCERTAIN-UI-EVENT-01: toggling _providerPersistenceUncertain dispatches e2ee.state_changed so UhmMessageInput and SecureSessionBanner react live', async () => {
  const f = await createRealFixture();
  try {
    const events = [];
    const origDispatch = f.manager.client?.dispatchEvent;
    f.manager.client = {
      ...(f.manager.client || {}),
      dispatchEvent: (ev) => {
        events.push(ev?.type);
        return origDispatch?.call(f.manager.client, ev);
      },
    };
    f.manager._providerPersistenceUncertain = true;
    assert.ok(events.includes('e2ee.state_changed'), 'Setting _providerPersistenceUncertain=true MUST dispatch e2ee.state_changed');
    assert.equal(f.manager.getE2eeState(f.cid)?.reason, 'provider_persistence_uncertain');

    events.length = 0;
    f.manager._providerPersistenceUncertain = false;
    assert.ok(events.includes('e2ee.state_changed'), 'Clearing _providerPersistenceUncertain=false MUST dispatch e2ee.state_changed');
  } finally {
    await f.close();
  }
});

test('BUG-WEB-MANUAL-RETRY-DISCOVERY-COOLDOWN-01: forceManualRetry resets transport/budget discovery cooldown immediately while strictly refusing upgrade/authorization/manual fences', async () => {
  const f = await createRealFixture();
  try {
    const cid = f.cid;
    f.manager._wasmArtifactSha256 = 'a'.repeat(64);
    f.manager._groupGenerations.set(cid, { cid, group_generation: 0, group_id: null, current_epoch: f.manager.getEpoch(cid), status: 'active', updated_at: 1 });
    await f.manager._writeMlsMutation(cid, null);
    await f.manager._saveEncryptionSyncCheckpoint();
    const coord = f.manager._getRecoveryDiscoveryCoordinator();
    coord.arm = () => {};
    let failMode = 'transport';
    let fetchCalls = 0;
    const origFetch = coord.fetchBatch;
    coord.fetchBatch = async (cids) => {
      fetchCalls += 1;
      if (failMode === 'transport') {
        return {
          states: Object.fromEntries(cids.map((c) => [c, { result: 'error', reason: 'infrastructure_unavailable', retryable: true }])),
          unsupported: false,
        };
      }
      if (failMode === 'upgrade') {
        return {
          states: Object.fromEntries(cids.map((c) => [c, { result: 'error', reason: 'client_upgrade_required', retryable: false }])),
          unsupported: false,
        };
      }
      return {
        states: Object.fromEntries(cids.map((c) => [c, { result: 'state', generation: { group_generation: 0, current_epoch: 0, state: 'activated', reason: 'ok', retryable: false, recovery_action: 'none', recovery_revision: '1', capability: { protocol_version: 1, automatic_enabled: true } } }])),
        unsupported: false,
      };
    };

    // 1. Initial failure schedules a 30s transport cooldown
    const first = await coord.request([cid]);
    assert.equal(first.states[cid].result, 'error');
    assert.equal(fetchCalls, 1);

    // 2. Automatic request within 30s cooldown MUST remain throttled (0 extra HTTP calls)
    failMode = 'ok';
    const throttled = await coord.request([cid]);
    assert.equal(throttled.states[cid].result, 'error');
    assert.equal(fetchCalls, 1, 'Background automatic discovery must still respect 30s cooldown');

    // 3. Explicit manual Try again (forceManualRetry: true) MUST bypass transport cooldown immediately!
    const manual = await coord.request([cid], { forceManualRetry: true });
    assert.equal(manual.states[cid].result, 'state', 'Manual Try again must run fresh discovery immediately after transport failure');
    assert.equal(fetchCalls, 2);

    // 4. Security fence: client_upgrade_required (deferred/upgrade) MUST NEVER be bypassed by forceManualRetry!
    failMode = 'upgrade';
    const upg = await coord.request([cid]);
    assert.equal(upg.states[cid].reason, 'client_upgrade_required');
    assert.equal(fetchCalls, 3);
    failMode = 'ok';
    const refused = await coord.request([cid], { forceManualRetry: true });
    assert.equal(refused.states[cid].reason, 'client_upgrade_required', 'forceManualRetry must never override client_upgrade_required');
    assert.equal(fetchCalls, 3, 'No HTTP fetch allowed after deferred upgrade fence');

    coord.fetchBatch = origFetch;
  } finally {
    await f.close();
  }
});
