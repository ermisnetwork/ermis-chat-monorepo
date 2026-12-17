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
  WasmWorkerPool,
  ScopeLeaseCoordinator,
  runDecryptBatchInProcess,
  groupIdBytesToKey,
  shardedGroupStateKey,
  shardedProviderMetaKey,
  shardedProviderV1BackupKey,
  sha256Hex,
} = require('../dist/index.cjs');

globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange = IDBKeyRange;

const wasmBytes = fs.readFileSync(new URL('../src/encryption/wasm/openmls_wasm_bg.wasm', import.meta.url));
await init({ module_or_path: wasmBytes });
wasm.init();
const wasmSha = sha256Hex(wasmBytes);

let fixtureSeq = 0;

function cursorAt(step) {
  const sec = String(step % 60).padStart(2, '0');
  const min = String(Math.floor(step / 60) % 60).padStart(2, '0');
  return {
    created_at: `2026-12-02T00:${min}:${sec}.000Z`,
    event_id: `00000000-0000-4000-8000-${String(step).padStart(12, '0')}`,
  };
}

const START_CURSOR = {
  created_at: '2026-12-01T00:00:00.000Z',
  event_id: '00000000-0000-4000-8000-000000000000',
};

function makeAadMessage(group, provider, identity, { cid, msgId, text, msgSeq, createdAt, senderId, groupGeneration = 0 }) {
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
    group_generation: groupGeneration,
    msg_seq: msgSeq,
    last_event_seq: msgSeq,
    created_at: createdAt,
  };
}

/**
 * Creates a receiver fixture with `cids` joined via real Welcome from a peer sender.
 * Leaves storage initially in monolithic v1 state (`provider_sharded_v2` absent) unless `migrateToV2` is true.
 */
async function createShardedTestFixture(cids, { migrateToV2 = true, maxDecryptWorkers = 4, decryptWorkerRunner } = {}) {
  const seq = ++fixtureSeq;
  const user = `wave3-user-${seq}`;
  const device = `wave3-dev-${seq}`;
  const storage = new IndexedDBEncryptionStorage(user);
  const client = new ErmisChat('test-key', 'test-project', 'https://fixture.test', { browser: false });
  client.userID = user;
  client.deviceId = device;
  client.user = { id: user, name: 'Receiver' };

  const peerProvider = new wasm.Provider();
  const peerIdentity = new wasm.Identity(peerProvider, 'peer-alice');
  const peerGroups = new Map();
  const groupGenerationByCid = new Map();

  // Build receiver's v1 monolithic provider + identity with all `cids` joined via real Welcome.
  const rxProvider = new wasm.Provider();
  const rxIdentity = new wasm.Identity(rxProvider, user);
  const rxIdentityBytes = new Uint8Array(rxIdentity.to_bytes());
  const rxGroups = new Map();

  for (const spec of cids) {
    const cid = typeof spec === 'string' ? spec : spec.cid;
    const explicitGroupId = typeof spec === 'object' && spec.groupId ? spec.groupId : null;
    const kp = rxIdentity.key_package(rxProvider);
    const peerGroup = explicitGroupId
      ? wasm.Group.create_with_group_id(peerProvider, peerIdentity, explicitGroupId)
      : wasm.Group.create_with_cid(peerProvider, peerIdentity, cid);
    const add = peerGroup.add_members(peerProvider, peerIdentity, [kp]);
    peerGroup.merge_pending_commit(peerProvider);
    const tree = peerGroup.export_ratchet_tree();
    const rxGroup = wasm.Group.join_with_welcome(rxProvider, add.welcome, tree);
    rxGroup.save_state(rxProvider);
    peerGroup.save_state(peerProvider);
    peerGroups.set(cid, peerGroup);
    groupGenerationByCid.set(cid, explicitGroupId ? 1 : 0);
    rxGroups.set(cid, {
      group: rxGroup,
      groupId: new Uint8Array(rxGroup.group_id()),
      generation: explicitGroupId ? 1 : 0,
    });
    add.free();
    try { kp.free(); } catch { /* consumed */ }
  }

  // Persist initial monolithic v1 state (exact legacy v1 format: identity + provider + revision + group markers)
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

  const channels = [];
  for (const [cid, info] of rxGroups.entries()) {
    const [type, ...rest] = cid.split(':');
    const id = rest.join(':');
    const ch = client.channel(type, id);
    ch.data = { cid, type, id, mls_enabled: true };
    client.activeChannels[cid] = ch;
    channels.push(ch);

    await storage.saveGroupState(cid, {
      cid,
      group_generation: info.generation,
      group_id: info.generation > 0 ? info.groupId : null,
      current_epoch: Number(info.group.epoch()),
      status: 'active',
      updated_at: Date.now(),
    });
    await storage.saveScopeSyncCursor(cid, START_CURSOR);
    info.group.free();
  }
  rxIdentity.free();
  rxProvider.free();

  async function openManager({
    overrideStorage = storage,
    overrideMaxWorkers = maxDecryptWorkers,
    overrideRunner = decryptWorkerRunner,
  } = {}) {
    const events = [];
    const origDispatch = client.dispatchEvent.bind(client);
    client.dispatchEvent = (ev) => {
      events.push(ev);
      return origDispatch(ev);
    };

    const m = new EncryptionManager();
    Object.assign(m, {
      storage: overrideStorage,
      userId: user,
      deviceId: device,
      client,
      _injectedWasm: wasm,
      _wasmArtifactSha256: wasmSha,
      _maxDecryptWorkers: overrideMaxWorkers,
      _decryptWorkerRunner: overrideRunner,
    });
    await m._initWasm();
    if (!m.isShardedStorageActive()) {
      // Match real initialize(): re-checkpoint monolithic provider bytes after Provider.from_bytes()
      // so HashMap serialization order aligns with IDB.
      await m._initIdentity();
    } else {
      m.identity = wasm.Identity.from_bytes(m._activeProvider, rxIdentityBytes);
    }
    // Load group handles into manager
    for (const ch of channels) {
      const marker = await overrideStorage.loadGroupState(ch.cid);
      const grp =
        marker?.group_generation > 0 && marker.group_id
          ? wasm.Group.load_with_group_id(m._activeProvider, new Uint8Array(marker.group_id))
          : wasm.Group.load(m._activeProvider, ch.cid);
      m.groups.set(ch.cid, grp);
      m._groupGenerations.set(ch.cid, marker);
    }
    m.initialized = true;
    client.encryptionManager = m;
    // Stub non-tested recovery/readiness side-effects cleanly so sync tests stay focused & fast.
    m._discoverMlsRecoveryStates = async () => ({ states: {}, unsupported: false });
    m.bootstrapKnownE2eeChannels = async () => {};
    m._replayLaggingEpochs = async () => {};
    m._resumeExternalJoinCandidates = async () => {};
    m._resumePendingMlsMutations = async () => {};
    m._captureVerifiedLkgBackup = async () => false;
    m._scheduleLkgBackup = () => {};
    m.ensureChannelReady = async (_t, _i, cid) => ({ status: 'ready', cid });
    m._listKnownE2eeChannels = () => channels.map((c) => ({ cid: c.cid, data: c.data }));
    m._warmScopeCids = () => channels.map((c) => c.cid);
    m._membershipBoundedEventCursor = (_ch, saved) => saved || START_CURSOR;
    return { m, events };
  }

  let msgCounter = 1;
  function encryptFromPeer(cid, text, opts = {}) {
    const pg = peerGroups.get(cid);
    const step = opts.msgSeq ?? msgCounter++;
    const cur = opts.cursor ?? cursorAt(step);
    return makeAadMessage(pg, peerProvider, peerIdentity, {
      cid,
      msgId: opts.msgId ?? `w3-msg-${seq}-${cid.replace(/[^a-z0-9]/gi, '_')}-${step}`,
      text,
      msgSeq: step,
      createdAt: cur.created_at,
      senderId: 'peer-alice',
      groupGeneration: groupGenerationByCid.get(cid) ?? 0,
    });
  }

  let opened = null;
  if (migrateToV2) {
    opened = await openManager();
  }

  return {
    user,
    device,
    storage,
    client,
    channels,
    v1ProviderBytes,
    initialRevision,
    peerProvider,
    peerIdentity,
    peerGroups,
    rxIdentityBytes,
    m: opened?.m ?? null,
    events: opened?.events ?? [],
    openManager,
    encryptFromPeer,
    async close() {
      try { opened?.m?.destroy(); } catch { /* ignore */ }
      for (const pg of peerGroups.values()) {
        try { pg.free(); } catch { /* ignore */ }
      }
      try { peerIdentity.free(); } catch { /* ignore */ }
      try { peerProvider.free(); } catch { /* ignore */ }
      await storage.close();
    },
  };
}

// ============================================================================
// (a) Atomic v1 -> v2 Migration + Cold Reload
// ============================================================================
test('(a) Atomic v1 -> v2 Migration retains v1 backup, shards overlapping prefixes & explicit group IDs, and survives cold reload', async () => {
  const explicitGid = new TextEncoder().encode('explicit-gen1-group-0001');
  const f = await createShardedTestFixture(
    [
      'team:alpha',
      'team:alpha_2',
      'team:alpha:sub',
      { cid: 'team:gen1_explicit', groupId: explicitGid },
    ],
    { migrateToV2: false },
  );

  try {
    // Before opening: legacy monolithic v1 exists, sharded v2 flag is absent
    assert.equal(await f.storage.loadShardedProviderMeta(f.user, f.device), null);
    assert.equal(await f.storage.loadShardedProviderBackup(f.user, f.device), null);

    // Opening manager triggers automatic atomic v1 -> v2 migration
    const { m } = await f.openManager();
    assert.equal(m.isShardedStorageActive(), true, 'sharded v2 must activate automatically on legacy v1 load');

    // Verify verbatim v1 backup retained and SHA-256 verified
    const backup = await f.storage.loadShardedProviderBackup(f.user, f.device);
    assert.ok(backup, 'provider_v1_backup must be retained');
    assert.equal(backup.sha256, sha256Hex(f.v1ProviderBytes));
    assert.deepEqual(Array.from(backup.provider_bytes), Array.from(f.v1ProviderBytes));

    // Verify provider_sharded_v2 metadata & mls_group_states contents (all 4 groups, zero prefix collisions)
    const meta = await f.storage.loadShardedProviderMeta(f.user, f.device);
    assert.ok(meta && meta.version === 2 && meta.active === true);
    assert.equal(meta.group_keys.length, 4, 'all 4 groups must be sharded individually');
    assert.equal(meta.revision, f.initialRevision);

    // Decrypt messages across all 4 scopes via sharded wave checkpoint
    const waveResponses = {};
    const firstMsgByCid = new Map();
    let step = 1;
    for (const ch of f.channels) {
      const cur = cursorAt(step++);
      const enc = f.encryptFromPeer(ch.cid, `hello-${ch.cid}`, { msgSeq: 1, cursor: cur });
      firstMsgByCid.set(ch.cid, enc);
      waveResponses[ch.cid] = {
        events: [{ type: 'application', cid: ch.cid, event_id: cur.event_id, created_at: cur.created_at, data: enc }],
        next_cursor: cur,
        has_more: false,
      };
    }
    m.e2eeClient = {
      scopeSync: async (cursors) => ({
        channels: Object.fromEntries(Object.keys(cursors).map((cid) => [cid, waveResponses[cid]])),
      }),
    };
    await m.sync();

    for (const ch of f.channels) {
      const saved = await f.storage.loadMessage(firstMsgByCid.get(ch.cid).id);
      assert.equal(saved?.text, `hello-${ch.cid}`);
    }

    // Simulate COLD RELOAD: destroy manager, close IndexedDB, open fresh storage + manager
    m.destroy();
    await f.storage.close();

    const coldStorage = new IndexedDBEncryptionStorage(f.user);
    try {
      const loadedState = await coldStorage.loadShardedProviderState(f.user, f.device);
      assert.equal(loadedState.mode, 'sharded', 'cold reload must load directly from sharded v2');
      assert.equal(loadedState.groups.length, 4);

      const { m: coldM } = await f.openManager({ overrideStorage: coldStorage });
      assert.equal(coldM.isShardedStorageActive(), true);

      // Replay already-decrypted message -> MUST fail with MessageAlreadyConsumed!
      for (const ch of f.channels) {
        const grp = coldM.groups.get(ch.cid);
        const replayOut = grp.decrypt_application_batch_deferred(coldM._activeProvider, [
          firstMsgByCid.get(ch.cid).mls_ciphertext,
        ]);
        try {
          assert.equal(replayOut.len(), 0);
          assert.equal(replayOut.failed_index, 0);
          assert.equal(replayOut.error_code, 'MessageAlreadyConsumed');
        } finally {
          replayOut.free();
        }
      }

      // Decrypt brand-new message after cold reload -> MUST succeed on all 4 groups!
      const wave2 = {};
      const msg2ByCid = new Map();
      for (const ch of f.channels) {
        const cur = cursorAt(step++);
        const enc2 = f.encryptFromPeer(ch.cid, `post-reload-${ch.cid}`, { msgSeq: 2, cursor: cur });
        msg2ByCid.set(ch.cid, enc2);
        wave2[ch.cid] = {
          events: [{ type: 'application', cid: ch.cid, event_id: cur.event_id, created_at: cur.created_at, data: enc2 }],
          next_cursor: cur,
          has_more: false,
        };
      }
      coldM.e2eeClient = {
        scopeSync: async (cursors) => ({
          channels: Object.fromEntries(Object.keys(cursors).map((cid) => [cid, wave2[cid]])),
        }),
      };
      await coldM.sync();

      for (const ch of f.channels) {
        const saved = await coldStorage.loadMessage(msg2ByCid.get(ch.cid).id);
        assert.equal(saved?.text, `post-reload-${ch.cid}`);
      }
      coldM.destroy();
    } finally {
      await coldStorage.close();
    }
  } finally {
    await f.close();
  }
});

// ============================================================================
// (b) Auto-Rollback on Migration Fault (beforeCommit abort & beforeVerify failure)
// ============================================================================
test('(b) Auto-Rollback on migration fault preserves legacy monolithic v1 untouched with zero key loss', async () => {
  for (const faultPhase of ['beforeCommit', 'beforeVerify']) {
    const f = await createShardedTestFixture(['team:rb-1', 'team:rb-2'], { migrateToV2: false });
    try {
      const migrationRes = await f.storage.migrateMonolithicProviderToShardedV2(
        f.user,
        f.device,
        wasm,
        faultPhase === 'beforeCommit'
          ? { beforeCommit: () => { throw new Error('injected_idb_tx_abort'); } }
          : { beforeVerify: () => { throw new Error('injected_readback_fault'); } },
      );

      assert.equal(migrationRes.migrated, false, `${faultPhase}: migration must report false`);
      assert.equal(migrationRes.rolledBack, true, `${faultPhase}: migration must report rolledBack=true`);
      assert.equal(
        await f.storage.loadShardedProviderMeta(f.user, f.device),
        null,
        `${faultPhase}: provider_sharded_v2 flag must stay inactive after rollback`,
      );

      // Legacy v1 provider_bytes must be 100% bit-for-bit untouched
      const v1After = await f.storage.loadProviderState(f.user, f.device);
      assert.deepEqual(Array.from(v1After), Array.from(f.v1ProviderBytes));

      // Verify EncryptionManager transparently falls back to v1 if migration keeps failing
      const origMigrate = f.storage.migrateMonolithicProviderToShardedV2.bind(f.storage);
      f.storage.migrateMonolithicProviderToShardedV2 = async () => ({
        migrated: false,
        rolledBack: true,
        groupCount: 0,
        revision: f.initialRevision,
        error: 'simulated_persistent_migration_fault',
      });
      const { m } = await f.openManager();
      assert.equal(m.isShardedStorageActive(), false, 'must fall back cleanly to monolithic v1');

      // Decrypt real message on monolithic v1 fallback with ZERO key loss
      const cur = cursorAt(1);
      const enc = f.encryptFromPeer('team:rb-1', `v1-recovered-${faultPhase}`, { msgSeq: 1, cursor: cur });
      m.e2eeClient = {
        scopeSync: async (cursors) => ({
          channels: Object.fromEntries(
            Object.keys(cursors).map((cid) => [
              cid,
              cid === 'team:rb-1'
                ? { events: [{ type: 'application', cid, event_id: cur.event_id, created_at: cur.created_at, data: enc }], next_cursor: cur, has_more: false }
                : { events: [], next_cursor: START_CURSOR, has_more: false },
            ]),
          ),
        }),
      };
      await m.sync();
      const saved = await f.storage.loadMessage(enc.id);
      assert.equal(saved?.text, `v1-recovered-${faultPhase}`);
      f.storage.migrateMonolithicProviderToShardedV2 = origMigrate;
      m.destroy();
    } finally {
      await f.close();
    }
  }
});

// ============================================================================
// (c) Per-Group Incremental Write Size Proof (Mutate 1 of 25 Stored Groups)
// ============================================================================
test('(c) Per-Group Incremental Write Size Proof: mutating 1 of 25 groups writes ONLY 1 mls_group_states key (~7-25 KB) and 0 monolithic provider rewrites', async () => {
  const cids = Array.from({ length: 25 }, (_, i) => `team:shard-size-${String(i).padStart(2, '0')}`);
  const f = await createShardedTestFixture(cids, { migrateToV2: true });

  try {
    const m = f.m;
    assert.equal(m.isShardedStorageActive(), true);
    const fullMonolithicSize = m._activeProvider.to_bytes().byteLength;

    // Instrument raw IDB `put` on `mls_group_states` and `meta` during a single-group sync!
    const db = await f.storage.getDB();
    const writtenGroupKeys = [];
    const writtenGroupBytes = [];
    let monolithicProviderPutCount = 0;
    const origTx = db.transaction.bind(db);
    db.transaction = (storeNames, mode) => {
      const tx = origTx(storeNames, mode);
      const origObjectStore = tx.objectStore.bind(tx);
      tx.objectStore = (name) => {
        const store = origObjectStore(name);
        if (mode === 'readwrite' && (name === 'mls_group_states' || name === 'meta')) {
          const origPut = store.put.bind(store);
          store.put = (val, key) => {
            if (name === 'mls_group_states') {
              writtenGroupKeys.push(String(key));
              writtenGroupBytes.push(val?.bytes?.byteLength ?? 0);
            }
            if (name === 'meta' && String(key) === `provider:${f.user}:${f.device}`) {
              monolithicProviderPutCount += 1;
            }
            return origPut(val, key);
          };
        }
        return store;
      };
      return tx;
    };

    const targetCid = cids[12];
    const targetGroupIdBytes = new Uint8Array(m.groups.get(targetCid).group_id());
    const expectedShardKey = shardedGroupStateKey(f.user, f.device, groupIdBytesToKey(targetGroupIdBytes));

    const eventsForTarget = [];
    for (let k = 1; k <= 5; k += 1) {
      const cur = cursorAt(k);
      const enc = f.encryptFromPeer(targetCid, `incremental-msg-${k}`, { msgSeq: k, cursor: cur });
      eventsForTarget.push({ type: 'application', cid: targetCid, event_id: cur.event_id, created_at: cur.created_at, data: enc });
    }

    m.e2eeClient = {
      scopeSync: async (cursors) => ({
        channels: Object.fromEntries(
          Object.keys(cursors).map((cid) => [
            cid,
            cid === targetCid
              ? { events: eventsForTarget, next_cursor: cursorAt(5), has_more: false }
              : { events: [], next_cursor: START_CURSOR, has_more: false },
          ]),
        ),
      }),
    };

    await m.sync();
    db.transaction = origTx;

    assert.equal(monolithicProviderPutCount, 0, 'monolithic provider blob must NOT be rewritten during sharded sync');
    assert.deepEqual(
      writtenGroupKeys,
      [expectedShardKey],
      `ONLY the 1 mutated group shard must be written out of 25 stored groups (got ${writtenGroupKeys.length})`,
    );
    const shardBytes = writtenGroupBytes[0];
    assert.ok(
      shardBytes > 0 && shardBytes < 32 * 1024,
      `single group shard write must stay small (~7-25 KB, got ${shardBytes} bytes)`,
    );
    assert.ok(
      fullMonolithicSize > shardBytes * 10,
      `monolithic provider (${fullMonolithicSize} B) must be >10x larger than 1 group shard (${shardBytes} B)`,
    );

    // Cold reload verifies all 25 groups reconstruct cleanly with mutated group's ratchet durable
    m.destroy();
    await f.storage.close();
    const coldStorage = new IndexedDBEncryptionStorage(f.user);
    try {
      const loaded = await coldStorage.loadShardedProviderState(f.user, f.device);
      assert.equal(loaded.mode, 'sharded');
      assert.equal(loaded.groups.length, 25);
      const restored = wasm.Provider.from_sharded_bundles(loaded.account_bundle, loaded.groups.map((g) => g.bytes));
      try {
        const gTarget = wasm.Group.load_with_group_id(restored, targetGroupIdBytes);
        const replayOut = gTarget.decrypt_application_batch_deferred(restored, [eventsForTarget[0].data.mls_ciphertext]);
        assert.equal(replayOut.error_code, 'MessageAlreadyConsumed');
        replayOut.free();
        gTarget.free();
      } finally {
        restored.free();
      }
    } finally {
      await coldStorage.close();
    }
  } finally {
    await f.close();
  }
});

// ============================================================================
// (d) K = 1 Kill-Switch vs K = 4 Parallel Worker Pool Parity, Overlap & Layer 4 Durability
// ============================================================================
test('(d) K=1 kill-switch vs K=4 parallel Worker Pool decrypts 24 scopes x 20 msgs (480 real MLS msgs) identically, proves peakActiveWorkers=4, and enforces Layer 4 durability on IDB failure', async () => {
  const scopeCount = 24;
  const msgsPerScope = 20;
  const cids = Array.from({ length: scopeCount }, (_, i) => `team:par-${String(i).padStart(2, '0')}`);

  async function runParallelExperiment(maxWorkers) {
    let activeNow = 0;
    let peakActive = 0;
    const asyncRunner = async (task) => {
      activeNow += 1;
      peakActive = Math.max(peakActive, activeNow);
      // Async delay simulates parallel Web Worker thread overlap so we can observe true concurrency
      await new Promise((r) => setTimeout(r, 8));
      try {
        return runDecryptBatchInProcess(wasm, task);
      } finally {
        activeNow -= 1;
      }
    };

    const f = await createShardedTestFixture(cids, {
      migrateToV2: true,
      maxDecryptWorkers: maxWorkers,
      decryptWorkerRunner: asyncRunner,
    });
    try {
      const m = f.m;
      assert.equal(m.getMaxDecryptWorkers(), maxWorkers);

      // Prepare 24 × 20 = 480 real MLS encrypted messages
      const eventsByCid = {};
      const expectedTexts = new Map();
      const firstCiphertextByCid = new Map();
      let step = 1;
      for (const cid of cids) {
        const evs = [];
        for (let k = 1; k <= msgsPerScope; k += 1) {
          const cur = cursorAt(step++);
          const text = `msg-${cid}-${k}`;
          const enc = f.encryptFromPeer(cid, text, { msgSeq: k, cursor: cur });
          expectedTexts.set(enc.id, text);
          if (k === 1) firstCiphertextByCid.set(cid, enc.mls_ciphertext);
          evs.push({ type: 'application', cid, event_id: cur.event_id, created_at: cur.created_at, data: enc });
        }
        eventsByCid[cid] = { events: evs, next_cursor: cursorAt(step - 1), has_more: false };
      }

      // Layer 4 Durability check on K=4 run: inject 1 IDB commit failure BEFORE healthy sync!
      if (maxWorkers === 4) {
        const targetCid = cids[0];
        const origSave = f.storage.saveShardedGroupBatchCheckpoint.bind(f.storage);
        let failedOnce = false;
        f.storage.saveShardedGroupBatchCheckpoint = async (cp) => {
          if (!failedOnce) {
            failedOnce = true;
            throw Object.assign(new Error('injected_idb_quota_error'), { code: 'QuotaExceededError' });
          }
          return origSave(cp);
        };
        const probeCur = cursorAt(9999);
        const probeEnc = f.encryptFromPeer(targetCid, 'layer4-must-survive-idb-fail', { msgSeq: 999, cursor: probeCur });
        // Attempt wave commit that fails at IDB save -> main Provider must remain UNTOUCHED!
        const failedRes = await m._receiveShardedMultiScopeWaveCheckpoint([
          {
            scopeCid: targetCid,
            startedCursor: START_CURSOR,
            isForegroundScope: true,
            entries: [{ routeCid: targetCid, groupCid: targetCid, eventCursor: probeCur, rawEventIndex: 0, envelope: probeEnc }],
          },
        ]);
        assert.equal(failedRes, null, 'failed IDB commit must return null without publishing');
        assert.equal(failedOnce, true);
        // Restore storage and verify the EXACT same ciphertext still decrypts cleanly (main Provider was NOT mutated!)
        f.storage.saveShardedGroupBatchCheckpoint = origSave;
        const retryRes = await m._receiveShardedMultiScopeWaveCheckpoint([
          {
            scopeCid: targetCid,
            startedCursor: START_CURSOR,
            isForegroundScope: true,
            entries: [{ routeCid: targetCid, groupCid: targetCid, eventCursor: probeCur, rawEventIndex: 0, envelope: probeEnc }],
          },
        ]);
        assert.ok(retryRes?.get(targetCid), 'retry after IDB failure must succeed because Layer 4 kept main Provider untouched');
        assert.equal(retryRes.get(targetCid).decrypted[0].text, 'layer4-must-survive-idb-fail');
        // Reset cursor back so main 480-msg sync runs cleanly
        await f.storage.saveScopeSyncCursor(targetCid, START_CURSOR);
      }

      m.e2eeClient = {
        scopeSync: async (cursors) => ({
          channels: Object.fromEntries(Object.keys(cursors).map((cid) => [cid, eventsByCid[cid]])),
        }),
      };

      await m.sync();

      // Verify all 480 / 480 messages decrypted and committed to IDB!
      const decryptedTexts = new Map();
      for (const [id, expected] of expectedTexts.entries()) {
        const stored = await f.storage.loadMessage(id);
        assert.equal(stored?.text, expected, `message ${id} mismatch at K=${maxWorkers}`);
        decryptedTexts.set(id, stored.text);
      }

      // Cold reload forward-secrecy proof on K=4 run: replay rejects with MessageAlreadyConsumed, msg #21 succeeds
      if (maxWorkers === 4) {
        m.destroy();
        await f.storage.close();
        const coldStorage = new IndexedDBEncryptionStorage(f.user);
        try {
          const loaded = await coldStorage.loadShardedProviderState(f.user, f.device);
          assert.equal(loaded.mode, 'sharded');
          const restored = wasm.Provider.from_sharded_bundles(loaded.account_bundle, loaded.groups.map((g) => g.bytes));
          try {
            for (const cid of cids) {
              const g = wasm.Group.load(restored, cid);
              const replay = g.decrypt_application_batch_deferred(restored, [firstCiphertextByCid.get(cid)]);
              assert.equal(replay.error_code, 'MessageAlreadyConsumed', `${cid} replay must fail after cold reload`);
              replay.free();
              const msg21 = f.encryptFromPeer(cid, `msg21-${cid}`, { msgSeq: 21 });
              const fresh = g.decrypt_application_batch_deferred(restored, [msg21.mls_ciphertext]);
              assert.equal(fresh.len(), 1);
              assert.equal(JSON.parse(new TextDecoder().decode(fresh.content_at(0))).text, `msg21-${cid}`);
              fresh.free();
              g.free();
            }
          } finally {
            restored.free();
          }
        } finally {
          await coldStorage.close();
        }
      }

      return { peakActive, poolPeak: m.getWorkerPool().getStats().peakActiveWorkers, decryptedTexts };
    } finally {
      await f.close();
    }
  }

  const runK1 = await runParallelExperiment(1);
  const runK4 = await runParallelExperiment(4);

  assert.equal(runK1.peakActive, 1, 'K=1 kill-switch must strictly cap active workers at 1');
  assert.equal(runK1.poolPeak, 1);
  assert.ok(runK4.peakActive >= 2 && runK4.peakActive <= 4, `K=4 must overlap concurrently (got peak=${runK4.peakActive})`);
  assert.equal(runK4.peakActive, 4, `K=4 across 24 scopes must saturate 4 workers (got ${runK4.peakActive})`);
  assert.equal(runK1.decryptedTexts.size, 480);
  assert.equal(runK4.decryptedTexts.size, 480);
  // Assert exact 480/480 plaintext parity between K=1 and K=4 (comparing values by index order)
  assert.deepEqual(Array.from(runK4.decryptedTexts.values()), Array.from(runK1.decryptedTexts.values()));
});

// ============================================================================
// (e) Foreground Preemption, Per-Scope Lease Contention & Partial-Error Prefix Preservation
// ============================================================================
test('(e) Foreground preemption, per-scope lease serialization (concurrent send/commit), and mid-batch partial-error prefix commit + Option A terminal unavailable', async () => {
  // 1. Foreground Preemption in WasmWorkerPool (K=2):
  {
    const startOrder = [];
    let releaseFirstWave;
    const gate = new Promise((r) => { releaseFirstWave = r; });
    const pool = new WasmWorkerPool({
      maxDecryptWorkers: 2,
      workerRunner: async (task) => {
        startOrder.push(task.scopeCid);
        if (startOrder.length <= 2) {
          await gate;
        } else {
          await new Promise((r) => setTimeout(r, 5));
        }
        return { jobId: task.jobId, scopeCid: task.scopeCid, messages: [], updatedGroupBundle: null };
      },
    });

    // Submit 6 scopes while first 2 occupy both worker slots
    const scopes = ['team:bg-1', 'team:bg-2', 'team:bg-3', 'team:bg-4', 'team:bg-5', 'team:fg-hot'];
    const promises = scopes.map((scopeCid) =>
      pool.submitDecryptBatch({
        scopeCid,
        groupIdBytes: new Uint8Array([1]),
        groupBundle: new Uint8Array([2]),
        ciphertexts: [],
      }),
    );
    // Wait a tick for slots 1 & 2 to start on bg-1, bg-2; then promote team:fg-hot!
    await new Promise((r) => setTimeout(r, 5));
    pool.setActiveScope('team:fg-hot');
    releaseFirstWave();
    await Promise.all(promises);
    pool.terminate();

    assert.equal(startOrder[0], 'team:bg-1');
    assert.equal(startOrder[1], 'team:bg-2');
    assert.equal(
      startOrder[2],
      'team:fg-hot',
      `active foreground scope MUST preempt queued background scopes on the very next free slot (got ${JSON.stringify(startOrder)})`,
    );
  }

  // 2. Per-Scope Lease Contention: same scope serializes, sibling scope runs concurrently!
  {
    const lease = new ScopeLeaseCoordinator();
    const timeline = [];
    let scopeAOverlap = false;
    let scopeACount = 0;
    let scopeBOverlappedWithA = false;

    const pWorkerA = lease.withScopeLease('team:scope-A', async () => {
      scopeACount += 1;
      if (scopeACount > 1) scopeAOverlap = true;
      timeline.push('workerA:start');
      await new Promise((r) => setTimeout(r, 25));
      timeline.push('workerA:end');
      scopeACount -= 1;
    });
    const pSendA = lease.withScopeLease('team:scope-A', async () => {
      scopeACount += 1;
      if (scopeACount > 1) scopeAOverlap = true;
      timeline.push('sendA:start');
      await new Promise((r) => setTimeout(r, 5));
      timeline.push('sendA:end');
      scopeACount -= 1;
    });
    const pCommitA = lease.withScopeLease('team:scope-A', async () => {
      scopeACount += 1;
      if (scopeACount > 1) scopeAOverlap = true;
      timeline.push('commitA:start');
      await new Promise((r) => setTimeout(r, 5));
      timeline.push('commitA:end');
      scopeACount -= 1;
    });
    const pWorkerB = lease.withScopeLease('team:scope-B', async () => {
      if (scopeACount > 0) scopeBOverlappedWithA = true;
      timeline.push('workerB:run');
      await new Promise((r) => setTimeout(r, 5));
    });

    await Promise.all([pWorkerA, pSendA, pCommitA, pWorkerB]);
    assert.equal(scopeAOverlap, false, 'worker / send / commit on the SAME scopeCid must NEVER overlap');
    assert.equal(scopeBOverlappedWithA, true, 'sibling scopeB must run concurrently without waiting on scopeA');
    assert.ok(timeline.indexOf('workerA:end') < timeline.indexOf('sendA:start'));
    assert.ok(timeline.indexOf('sendA:end') < timeline.indexOf('commitA:start'));
  }

  // 3. Mid-Batch Partial-Error Prefix Preservation + Option A Terminal Unavailable (Zero Sibling Blocking)
  {
    const f = await createShardedTestFixture(['team:sib-0', 'team:partial-1', 'team:sib-2'], {
      migrateToV2: true,
      maxDecryptWorkers: 3,
      decryptWorkerRunner: async (task) => {
        await new Promise((r) => setTimeout(r, 5));
        return runDecryptBatchInProcess(wasm, task);
      },
    });
    try {
      const m = f.m;
      const terminalEvents = [];
      const origDispatch = f.client.dispatchEvent.bind(f.client);
      f.client.dispatchEvent = (ev) => {
        if (ev?.type === 'e2ee.message_terminal_unavailable') terminalEvents.push(ev);
        return origDispatch(ev);
      };

      let step = 1;
      const makeHealthyEvents = (cid, count) => {
        const out = [];
        for (let k = 1; k <= count; k += 1) {
          const cur = cursorAt(step++);
          const enc = f.encryptFromPeer(cid, `${cid}-m${k}`, { msgSeq: k, cursor: cur });
          out.push({ type: 'application', cid, event_id: cur.event_id, created_at: cur.created_at, data: enc });
        }
        return out;
      };

      const sib0Events = makeHealthyEvents('team:sib-0', 5);
      const sib2Events = makeHealthyEvents('team:sib-2', 5);

      // Build partial-1: 2 healthy prefix messages, 1 corrupt terminal message (index 2), 2 healthy tail messages!
      const p1 = [];
      for (const k of [1, 2]) {
        const cur = cursorAt(step++);
        const enc = f.encryptFromPeer('team:partial-1', `partial-prefix-${k}`, { msgSeq: k, cursor: cur });
        p1.push({ type: 'application', cid: 'team:partial-1', event_id: cur.event_id, created_at: cur.created_at, data: enc });
      }
      const corruptCur = cursorAt(step++);
      // Flip the AEAD auth tag on a real MLS ciphertext (past epoch 0 < local epoch 1) -> real AeadDecryptionError!
      const realEncToCorrupt = f.encryptFromPeer('team:partial-1', 'corrupted-payload', { msgSeq: 3, cursor: corruptCur });
      const flippedCt = new Uint8Array(realEncToCorrupt.mls_ciphertext);
      flippedCt[flippedCt.length - 1] ^= 0xff;
      const corruptMsg = {
        ...realEncToCorrupt,
        id: 'corrupt-mid-batch-3',
        mls_ciphertext: flippedCt,
        mls_epoch: 0,
      };
      p1.push({ type: 'application', cid: 'team:partial-1', event_id: corruptCur.event_id, created_at: corruptCur.created_at, data: corruptMsg });
      for (const k of [4, 5]) {
        const cur = cursorAt(step++);
        const enc = f.encryptFromPeer('team:partial-1', `partial-tail-${k}`, { msgSeq: k, cursor: cur });
        p1.push({ type: 'application', cid: 'team:partial-1', event_id: cur.event_id, created_at: cur.created_at, data: enc });
      }

      // Count how many times Stage B committed healthy scopes in 1 atomic wave
      let waveSaveCalls = 0;
      const origShardedSave = f.storage.saveShardedGroupBatchCheckpoint.bind(f.storage);
      f.storage.saveShardedGroupBatchCheckpoint = async (cp) => {
        if (cp.group_updates.length >= 2) waveSaveCalls += 1;
        return origShardedSave(cp);
      };

      const pages = {
        'team:sib-0': { events: sib0Events, next_cursor: sib0Events[4], has_more: false },
        'team:partial-1': { events: p1, next_cursor: p1[4], has_more: false },
        'team:sib-2': { events: sib2Events, next_cursor: sib2Events[4], has_more: false },
      };
      m.e2eeClient = {
        scopeSync: async (cursors) => ({
          channels: Object.fromEntries(
            Object.keys(cursors).map((cid) => [
              cid,
              {
                events: pages[cid].events,
                next_cursor: {
                  created_at: pages[cid].next_cursor.created_at,
                  event_id: pages[cid].next_cursor.event_id,
                },
                has_more: false,
              },
            ]),
          ),
        }),
      };

      await m.sync();

      // 1. Wave coalesced all 3 scopes' healthy prefix/full batches into 1 atomic sharded tx!
      assert.equal(waveSaveCalls, 1, 'healthy siblings + partial-1 prefix must coalesce into 1 atomic wave tx');

      // 2. Both sibling scopes 5/5 decrypted cleanly
      for (const ev of [...sib0Events, ...sib2Events]) {
        const stored = await f.storage.loadMessage(ev.data.id);
        assert.ok(stored && stored.text.includes('-m'), `sibling msg ${ev.data.id} must be committed`);
      }

      // 3. partial-1 healthy prefix (#1, #2) AND healthy tail (#4, #5) BOTH decrypted & committed!
      assert.equal((await f.storage.loadMessage(p1[0].data.id))?.text, 'partial-prefix-1');
      assert.equal((await f.storage.loadMessage(p1[1].data.id))?.text, 'partial-prefix-2');
      assert.equal((await f.storage.loadMessage(p1[3].data.id))?.text, 'partial-tail-4');
      assert.equal((await f.storage.loadMessage(p1[4].data.id))?.text, 'partial-tail-5');

      // 4. Corrupt mid-batch item #3 classified as Option A terminal unavailable (never crashes or blocks tail!)
      const terminalEmitted = terminalEvents.some((ev) =>
        ev.messages?.some((msg) => msg.id === 'corrupt-mid-batch-3' && msg.e2ee_status === 'unavailable'),
      );
      assert.equal(terminalEmitted, true, 'corrupt past-epoch item must emit e2ee.message_terminal_unavailable');
      assert.equal(
        m.classifyEncryptedMessageState('team:partial-1', corruptMsg),
        'terminal_unavailable',
        'corrupt item must persist Option A terminal classification',
      );
    } finally {
      await f.close();
    }
  }
});

// ============================================================================
// (f) Retained Terminal/Historical pending_e2ee_snapshots MUST NOT block WasmWorkerPool,
//     while LIVE actionable same-epoch pending snapshots stay on serial _processChannelEvents
// ============================================================================
test('(f) Retained terminal pending_e2ee_snapshots do not block WasmWorkerPool, while live actionable pending snapshots still serialize', async () => {
  const cids = ['team:term-pending-0', 'team:term-pending-1', 'team:term-pending-2', 'team:live-pending-3'];
  const dispatchedWorkerScopes = [];
  const f = await createShardedTestFixture(cids, {
    migrateToV2: true,
    maxDecryptWorkers: 4,
    decryptWorkerRunner: async (task) => {
      dispatchedWorkerScopes.push(task.scopeCid);
      return runDecryptBatchInProcess(wasm, task);
    },
  });

  try {
    const m = f.m;
    const localEpoch = Number(m.groups.get('team:term-pending-0').epoch());

    await f.storage.savePendingE2eeSnapshots('team:term-pending-0', [
      {
        message_id: 'retained-fs-0',
        cid: 'team:term-pending-0',
        version: 'retained-fs-0',
        event_type: 'application',
        received_cursor: '2026-12-01T00:00:00.000Z',
        message: {
          id: 'retained-fs-0',
          cid: 'team:term-pending-0',
          content_type: 'mls',
          mls_ciphertext: new Uint8Array([1, 2, 3]),
          mls_epoch: localEpoch,
          group_generation: 0,
        },
      },
    ]);
    await f.storage.saveTerminalUnavailableMessages('team:term-pending-0', ['retained-fs-0']);

    await f.storage.savePendingE2eeSnapshots('team:term-pending-1', [
      {
        message_id: 'retained-prejoin-1',
        cid: 'team:term-pending-1',
        version: 'retained-prejoin-1',
        event_type: 'application',
        received_cursor: '2026-12-01T00:00:00.000Z',
        message: {
          id: 'retained-prejoin-1',
          cid: 'team:term-pending-1',
          content_type: 'mls',
          mls_ciphertext: new Uint8Array([4, 5, 6]),
          mls_epoch: 0,
          group_generation: 0,
        },
      },
    ]);
    m._partialWelcomeJoin = {
      getCachedState: () => null,
      getState: async () => null,
      isPreJoinHistorical: async (cid, epoch) => cid === 'team:term-pending-1' && epoch === 0,
      isPreJoinHistoricalSync: (cid, epoch) => cid === 'team:term-pending-1' && epoch === 0,
    };

    await f.storage.saveMessage({
      id: 'already-decrypted-2',
      cid: 'team:term-pending-2',
      content_type: 'standard',
      text: 'already here',
      created_at: '2026-12-01T00:00:00.000Z',
    });
    await f.storage.savePendingE2eeSnapshots('team:term-pending-2', [
      {
        message_id: 'already-decrypted-2',
        cid: 'team:term-pending-2',
        version: 'already-decrypted-2',
        event_type: 'application',
        received_cursor: '2026-12-01T00:00:00.000Z',
        message: {
          id: 'already-decrypted-2',
          cid: 'team:term-pending-2',
          content_type: 'mls',
          mls_ciphertext: new Uint8Array([7, 8, 9]),
          mls_epoch: localEpoch,
          group_generation: 0,
        },
      },
    ]);

    const livePendingMsg = f.encryptFromPeer('team:live-pending-3', 'live-buffered-before-wave', { msgSeq: 1 });
    await f.storage.savePendingE2eeSnapshots('team:live-pending-3', [
      {
        message_id: livePendingMsg.id,
        cid: 'team:live-pending-3',
        version: livePendingMsg.id,
        event_type: 'application',
        received_cursor: livePendingMsg.created_at,
        message: livePendingMsg,
      },
    ]);

    let step = 10;
    const pages = {};
    const expectedNew = new Map();
    for (const cid of cids) {
      const evs = [];
      for (let k = 2; k <= 3; k += 1) {
        const cur = cursorAt(step++);
        const text = `wave-msg-${cid}-${k}`;
        const enc = f.encryptFromPeer(cid, text, { msgSeq: k, cursor: cur });
        expectedNew.set(enc.id, text);
        evs.push({ type: 'application', cid, event_id: cur.event_id, created_at: cur.created_at, data: enc });
      }
      pages[cid] = { events: evs, next_cursor: cursorAt(step - 1), has_more: false };
    }

    m.e2eeClient = {
      scopeSync: async (cursors) => ({
        channels: Object.fromEntries(Object.keys(cursors).map((cid) => [cid, pages[cid]])),
      }),
    };

    await m.sync();

    assert.equal(dispatchedWorkerScopes.includes('team:term-pending-0'), true, 'forward_secrecy_consumed pending snapshot must NOT block worker pool');
    assert.equal(dispatchedWorkerScopes.includes('team:term-pending-1'), true, 'pre-join historical pending snapshot must NOT block worker pool');
    assert.equal(dispatchedWorkerScopes.includes('team:term-pending-2'), true, 'already-decrypted pending snapshot must NOT block worker pool');
    assert.equal(dispatchedWorkerScopes.includes('team:live-pending-3'), false, 'live actionable pending snapshot MUST stay on serial drain');

    for (const [id, text] of expectedNew.entries()) {
      assert.equal((await f.storage.loadMessage(id))?.text, text);
    }
    assert.equal((await f.storage.loadMessage(livePendingMsg.id))?.text, 'live-buffered-before-wave');
  } finally {
    await f.close();
  }
});

// ============================================================================
// (g) Multi-chunk Sharded Sync: joined_external uses 20 KB Sharded Ready (0 monolithic to_bytes),
//     and unrelated chunks preserve Ready proofs with O(N) ensureChannelReady calls (0 O(N^2) re-proofs)
// ============================================================================
test('(g) Multi-chunk sharded sync: joined_external uses 20 KB Sharded Ready (0 monolithic provider.to_bytes) and preserves prior chunks Ready proofs in O(N)', async () => {
  const scopeCount = 22;
  const cids = Array.from({ length: scopeCount }, (_, i) => `team:sharded-ready-${String(i).padStart(2, '0')}`);
  const f = await createShardedTestFixture(cids, {
    migrateToV2: true,
    maxDecryptWorkers: 4,
    decryptWorkerRunner: async (task) => runDecryptBatchInProcess(wasm, task),
  });

  try {
    const m = f.m;
    delete m.ensureChannelReady;

    for (let i = 0; i < scopeCount; i += 2) {
      const cid = cids[i];
      const opId = `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      const eventId = `20000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      const commitSha = sha256Hex(new TextEncoder().encode(`commit-${cid}`));
      const grp = m.groups.get(cid);
      const epoch = Number(grp.epoch());
      const now = Date.now();
      const db = await f.storage.getDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['meta'], 'readwrite');
        const store = tx.objectStore('meta');
        store.put(
          {
            cid,
            status: 'joined_external',
            reason: 'external_join_completed',
            operation_id: opId,
            group_generation: 0,
            first_decryptable_epoch: epoch,
            updated_at: now,
          },
          `external_join_readiness:${cid}`,
        );
        store.put(
          {
            version: 1,
            state: 'accepted',
            operation_id: opId,
            cid,
            group_generation: 0,
            group_id: null,
            epoch,
            event_id: eventId,
            commit_sha256: commitSha,
            acceptance_context: {
              version: 1,
              event_id: eventId,
              cid,
              group_generation: 0,
              epoch,
              accepted_at: Math.floor(now / 1000),
              payload_sha256: commitSha,
              provenance: 'bellboy_transition_v1',
            },
          },
          `external_receipt:v1:${cid}`,
        );
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    let readyMonolithicToBytesCalls = 0;
    let totalToBytesCalls = 0;
    let insideReadyOrSyncLoop = false;
    const origToBytes = m._activeProvider.to_bytes.bind(m._activeProvider);
    m._activeProvider.to_bytes = (...args) => {
      totalToBytesCalls += 1;
      if (insideReadyOrSyncLoop) readyMonolithicToBytesCalls += 1;
      return origToBytes(...args);
    };
    const readyCallCounts = new Map();
    const realEnsureReady = EncryptionManager.prototype.ensureChannelReady.bind(m);
    m.ensureChannelReady = async (type, id, cid, opts) => {
      readyCallCounts.set(cid, (readyCallCounts.get(cid) || 0) + 1);
      insideReadyOrSyncLoop = true;
      try {
        return await realEnsureReady(type, id, cid, opts);
      } finally {
        insideReadyOrSyncLoop = false;
      }
    };

    let step = 1;
    const pages = {};
    for (const cid of cids) {
      const cur = cursorAt(step++);
      const enc = f.encryptFromPeer(cid, `hello-ready-${cid}`, { msgSeq: 1, cursor: cur });
      pages[cid] = {
        events: [{ type: 'application', cid, event_id: cur.event_id, created_at: cur.created_at, data: enc }],
        next_cursor: cur,
        has_more: false,
      };
    }

    let scopeSyncCalls = 0;
    m.e2eeClient = {
      scopeSync: async (cursors) => {
        scopeSyncCalls += 1;
        return {
          channels: Object.fromEntries(Object.keys(cursors).map((cid) => [cid, pages[cid]])),
        };
      },
    };

    await m.sync();

    assert.ok(scopeSyncCalls >= 2, `22 scopes must span >= 2 chunks (got ${scopeSyncCalls})`);
    assert.equal(
      readyMonolithicToBytesCalls,
      0,
      `ensureChannelReady (incl. joined_external) MUST make 0 monolithic provider.to_bytes() calls (got ${readyMonolithicToBytesCalls})`,
    );
    assert.ok(
      totalToBytesCalls <= 12,
      `sync() total provider.to_bytes() must stay O(1) bounded (not O(N) per scope), got ${totalToBytesCalls}`,
    );

    let totalReadyCalls = 0;
    for (const cid of cids) {
      const count = readyCallCounts.get(cid) || 0;
      totalReadyCalls += count;
      assert.equal(count, 1, `scope ${cid} must be proved Ready ONCE (O(N)), got ${count}`);
      assert.equal(m.getE2eeState(cid)?.state, 'ready', `scope ${cid} must remain Ready after all chunks`);
    }
    assert.equal(totalReadyCalls, scopeCount, `total Ready proofs must be exactly O(N)=${scopeCount}, got ${totalReadyCalls}`);
  } finally {
    await f.close();
  }
});

// ============================================================================
// (h) Worker Pool In-Job Continuation Across Mid-Batch SecretReuseError
//     + Zero Monolithic Fallback + Option A Terminal Unavailable
// ============================================================================
test('(h) WasmWorkerPool continues past mid-batch SecretReuseError inside 1 worker job without monolithic fallback or LKG rollback', async () => {
  const cids = ['team:reuse-a', 'team:reuse-b'];
  let workerJobs = 0;
  const f = await createShardedTestFixture(cids, {
    migrateToV2: true,
    maxDecryptWorkers: 2,
    decryptWorkerRunner: async (task) => {
      workerJobs += 1;
      return runDecryptBatchInProcess(wasm, task);
    },
  });
  try {
    const m = f.m;
    const terminalEvents = [];
    const origDispatch = f.client.dispatchEvent.bind(f.client);
    f.client.dispatchEvent = (ev) => {
      if (ev?.type === 'e2ee.message_terminal_unavailable') terminalEvents.push(ev);
      return origDispatch(ev);
    };

    let lkgRollbackCalls = 0;
    const origLkg = m.recoverFromLkgProviderBackup.bind(m);
    m.recoverFromLkgProviderBackup = async (...args) => {
      lkgRollbackCalls += 1;
      return origLkg(...args);
    };

    let toBytesCalls = 0;
    const origToBytes = m._activeProvider.to_bytes.bind(m._activeProvider);
    m._activeProvider.to_bytes = (...args) => {
      toBytesCalls += 1;
      return origToBytes(...args);
    };

    let step = 1;
    const a1 = f.encryptFromPeer('team:reuse-a', 'a-valid-1', { msgSeq: 1, cursor: cursorAt(step++) });
    const a2 = f.encryptFromPeer('team:reuse-a', 'a-valid-2', { msgSeq: 2, cursor: cursorAt(step++) });
    const dup1Cur = cursorAt(step++);
    const aDup1 = { ...a1, id: 'dup-gen-1', msg_seq: 3, created_at: dup1Cur.created_at };
    const a3 = f.encryptFromPeer('team:reuse-a', 'a-valid-3', { msgSeq: 4, cursor: cursorAt(step++) });
    const dup2Cur = cursorAt(step++);
    const aDup2 = { ...a2, id: 'dup-gen-2', msg_seq: 5, created_at: dup2Cur.created_at };
    const a4 = f.encryptFromPeer('team:reuse-a', 'a-valid-4', { msgSeq: 6, cursor: cursorAt(step++) });

    const eventsA = [a1, a2, aDup1, a3, aDup2, a4].map((enc, idx) => {
      const cur = cursorAt(100 + idx);
      return { type: 'application', cid: 'team:reuse-a', event_id: cur.event_id, created_at: cur.created_at, data: enc };
    });
    const eventsB = [1, 2, 3].map((k) => {
      const cur = cursorAt(200 + k);
      const enc = f.encryptFromPeer('team:reuse-b', `b-valid-${k}`, { msgSeq: k, cursor: cur });
      return { type: 'application', cid: 'team:reuse-b', event_id: cur.event_id, created_at: cur.created_at, data: enc };
    });

    const pages = {
      'team:reuse-a': { events: eventsA, next_cursor: eventsA[eventsA.length - 1], has_more: false },
      'team:reuse-b': { events: eventsB, next_cursor: eventsB[eventsB.length - 1], has_more: false },
    };
    m.e2eeClient = {
      scopeSync: async (cursors) => ({
        channels: Object.fromEntries(
          Object.keys(cursors).map((cid) => [
            cid,
            {
              events: pages[cid].events,
              next_cursor: {
                created_at: pages[cid].next_cursor.created_at,
                event_id: pages[cid].next_cursor.event_id,
              },
              has_more: false,
            },
          ]),
        ),
      }),
    };

    await m.sync();

    assert.equal(workerJobs, 2, `each scope must finish in 1 single worker job (got ${workerJobs})`);
    assert.equal(lkgRollbackCalls, 0, 'SecretReuseError during scope_sync must NEVER trigger LKG rollback');
    assert.equal(toBytesCalls, 0, 'mid-batch SecretReuseError must stay 100% sharded with 0 provider.to_bytes() calls');

    assert.equal((await f.storage.loadMessage(a1.id))?.text, 'a-valid-1');
    assert.equal((await f.storage.loadMessage(a2.id))?.text, 'a-valid-2');
    assert.equal((await f.storage.loadMessage(a3.id))?.text, 'a-valid-3');
    assert.equal((await f.storage.loadMessage(a4.id))?.text, 'a-valid-4');
    assert.equal(await f.storage.loadMessage('dup-gen-1'), null, 'reused-generation msg must NEVER be stored as decrypted plaintext');
    assert.equal(await f.storage.loadMessage('dup-gen-2'), null, 'reused-generation msg must NEVER be stored as decrypted plaintext');

    assert.equal(m.classifyEncryptedMessageState('team:reuse-a', aDup1), 'terminal_unavailable');
    assert.equal(m.classifyEncryptedMessageState('team:reuse-a', aDup2), 'terminal_unavailable');
    const publishedTerminalIds = terminalEvents.flatMap((e) => (e.messages || []).map((x) => x.id));
    assert.ok(publishedTerminalIds.includes('dup-gen-1'), 'dup-gen-1 must emit Option A terminal unavailable event');
    assert.ok(publishedTerminalIds.includes('dup-gen-2'), 'dup-gen-2 must emit Option A terminal unavailable event');

    assert.equal(m._shardedSyncedRevision, m._providerDurableBase?.revision);
  } finally {
    await f.close();
  }
});

// ============================================================================
// (i) Forward Secrecy Guard: LKG Self-Rescue Never Rewinds Sharded v2 / Scope Sync
// ============================================================================
test('(i) _trySameEpochLkgSelfRescue refuses rollback during scope_sync, SecretReuseError, or when sharded v2 is ahead of monolithic LKG', async () => {
  const f = await createShardedTestFixture(['team:lkg-guard'], { migrateToV2: true });
  try {
    const m = f.m;
    let rollbackAttempts = 0;
    m.storage.rollbackToLkgProviderBackup = async () => {
      rollbackAttempts += 1;
      return { rolledBack: true, provider_bytes: new Uint8Array(m._activeProvider.to_bytes()), provider_revision: 'old-rev', sync_cursors: {} };
    };

    const sampleMsg = { id: 'msg-lkg-1', mls_epoch: 1 };

    assert.equal(
      await m._trySameEpochLkgSelfRescue('team:lkg-guard', 'team:lkg-guard', sampleMsg, 1, 'SecretReuseError: Generation is too old'),
      false,
    );
    assert.equal(
      await m._trySameEpochLkgSelfRescue('team:lkg-guard', 'team:lkg-guard', sampleMsg, 1, 'TooDistantInThePast', false),
      false,
    );
    m._shardedProviderActive = true;
    m._monolithicProviderStale = true;
    assert.equal(
      await m._trySameEpochLkgSelfRescue('team:lkg-guard', 'team:lkg-guard', sampleMsg, 1, 'TooDistantInThePast', true),
      false,
    );
    assert.equal(
      await m.recoverFromLkgProviderBackup('same_epoch_too_distant_in_the_past'),
      false,
    );
    assert.equal(rollbackAttempts, 0, 'monolithic LKG rollback must never execute under any of the 3 guarded conditions');
  } finally {
    await f.close();
  }
});
