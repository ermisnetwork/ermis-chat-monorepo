const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { webcrypto, randomUUID, createHash } = require('node:crypto');
require('fake-indexeddb/auto');
globalThis.crypto ??= webcrypto;

const {
  EncryptionManager,
  IndexedDBEncryptionStorage,
  sha256Hex,
  sha256HexAsync,
  verifyLkgProviderChecksum,
  verifyLkgProviderChecksumAsync,
} = require('../dist/encryption/index.cjs');
const { ErmisChat } = require('../dist/index.cjs');

let seq = 0;
let wasmPromise;

async function loadWasm() {
  return (wasmPromise ??= (async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../src/encryption/wasm/openmls_wasm.js')));
    await mod.default({
      module_or_path: fs.readFileSync(path.resolve(__dirname, '../src/encryption/wasm/openmls_wasm_bg.wasm')),
    });
    return mod;
  })());
}

async function createNode(label, baseURL = 'https://api-trieve.ermis.network') {
  const w = await loadWasm();
  const user = `${label}-${++seq}`;
  const device = `dev-${seq}`;
  const wasmSha = createHash('sha256')
    .update(fs.readFileSync(path.resolve(__dirname, '../src/encryption/wasm/openmls_wasm_bg.wasm')))
    .digest('hex');

  const m = new EncryptionManager();
  const storage = new IndexedDBEncryptionStorage(user);
  const client = new ErmisChat('fixture', 'project', baseURL, {
    browser: false,
    logger: () => {},
  });
  client._setUser({ id: user });
  client.deviceId = device;
  client.encryptionManager = m;
  Object.assign(m, {
    storage,
    userId: user,
    deviceId: device,
    client,
    _injectedWasm: w,
    _wasmArtifactSha256: wasmSha,
  });
  await m._initWasm();
  await m._initIdentity();
  m.initialized = true;
  m._buildFullMessageWithQuoted = async (msg) => msg;
  return { w, m, storage, client, user, device, wasmSha };
}

test('SH-LKG-BACKUP-WEB-01: write-then-verify LKG backup, owner-fence rejection, checksum verification & outbound fence safety', async () => {
  const node = await createNode('lkg-fence');
  const { m, storage, user, device } = node;
  try {
    const cid = `team:lkg-fence-${seq}`;
    const cursorBefore = { created_at: '2026-12-10T10:00:00.000Z', event_id: randomUUID() };
    await storage.saveScopeSyncCursor(cid, cursorBefore);

    const saved = await m._captureVerifiedLkgBackup('commit_merged');
    assert.equal(saved, true);

    const loaded = await storage.loadLkgProviderBackup(user, device);
    assert.ok(loaded, 'LKG backup should be persisted');
    assert.equal(loaded.version, 1);
    assert.equal(loaded.owner.user_id, user);
    assert.equal(loaded.owner.device_id, device);
    assert.equal(loaded.owner.backend_origin, 'https://api-trieve.ermis.network');
    assert.ok(/^[0-9a-f]{64}$/.test(loaded.owner.signer_pub_key_sha256 || ''));
    assert.equal(verifyLkgProviderChecksum(loaded), true);
    assert.deepEqual(loaded.sync_cursors[cid], cursorBefore);

    // Owner-fence mismatches MUST be rejected (wrong origin, wrong signer, wrong device).
    const wrongOrigin = await storage.rollbackToLkgProviderBackup({
      ...loaded.owner,
      backend_origin: 'https://evil.example.invalid',
    });
    assert.equal(wrongOrigin.rolledBack, false);
    assert.equal(wrongOrigin.reason, 'owner_fence_mismatch');

    const wrongSigner = await storage.rollbackToLkgProviderBackup({
      ...loaded.owner,
      signer_pub_key_sha256: '0'.repeat(64),
    });
    assert.equal(wrongSigner.rolledBack, false);
    assert.equal(wrongSigner.reason, 'owner_fence_mismatch');

    // Corrupted backup write MUST NOT overwrite existing verified LKG backup.
    const badSaved = await storage.saveLkgProviderBackup({
      ...loaded,
      provider_sha256: 'f'.repeat(64),
    });
    assert.equal(badSaved, false);
    const stillGood = await storage.loadLkgProviderBackup(user, device);
    assert.equal(stillGood.provider_sha256, loaded.provider_sha256);

    // Advancing outbound fence MUST block rollback (0% AEAD nonce reuse risk).
    await storage.invalidateReceiveCheckpointForOutbound(user, device, cid);
    const fencedOut = await storage.rollbackToLkgProviderBackup(loaded.owner);
    assert.equal(fencedOut.rolledBack, false);
    assert.equal(fencedOut.reason, 'outbound_fence_advanced');

    // Capturing a fresh verified LKG backup after outbound commit re-arms rollback safely.
    const refreshed = await m._captureVerifiedLkgBackup('outbound_commit');
    assert.equal(refreshed, true);
    const reloaded = await storage.loadLkgProviderBackup(user, device);
    assert.equal(reloaded.outbound_fence, 1);
  } finally {
    await m.destroy();
  }
});

test('SH-LKG-BACKUP-WEB-02: startup primary provider corruption & in-session provider_persistence_uncertain auto-recover from LKG backup + rewind cursor', async () => {
  const node = await createNode('lkg-recover');
  const { w, m, storage, user, device, wasmSha } = node;
  const cid = `team:lkg-recover-${seq}`;
  const lkgCursor = { created_at: '2026-12-10T10:05:00.000Z', event_id: randomUUID() };
  const advancedCursor = { created_at: '2026-12-10T10:09:00.000Z', event_id: randomUUID() };

  try {
    const group = w.Group.create_with_cid(m.provider, m.identity, cid);
    m.groups.set(cid, group);
    m._groupGenerations.set(cid, {
      cid,
      group_generation: 0,
      group_id: null,
      current_epoch: 0,
      status: 'active',
      updated_at: 1,
    });
    await m._writeMlsMutation(cid, null);
    await storage.saveScopeSyncCursor(cid, lkgCursor);
    assert.equal(await m._captureVerifiedLkgBackup('session_hydration'), true);

    // Advance cursor & inject in-session provider_persistence_uncertain.
    await storage.saveScopeSyncCursor(cid, advancedCursor);
    m._providerPersistenceUncertain = true;
    assert.throws(() => m.provider, (e) => e.code === 'provider_persistence_uncertain');

    // In-session recovery restores provider + rewinds cursor to LKG + clears uncertain flag.
    const healed = await m.recoverFromLkgProviderBackup('test_persistence_uncertain');
    assert.equal(healed, true);
    assert.equal(m._providerPersistenceUncertain, false);
    assert.ok(m.provider, 'provider must be accessible again after LKG recovery');
    assert.deepEqual(await storage.loadScopeSyncCursor(cid), lkgCursor);
    const postRollbackCp = await storage.loadProviderCheckpoint(user, device);
    assert.deepEqual(new Uint8Array(m.provider.to_bytes()), new Uint8Array(postRollbackCp.provider_bytes));
    assert.equal(m._providerDurableBase?.revision, postRollbackCp.revision);

    // Now corrupt primary provider bytes in IndexedDB and restart fresh EncryptionManager.
    await storage.saveScopeSyncCursor(cid, advancedCursor);
    await storage.saveProviderState(user, device, new Uint8Array([0xff, 0x00, 0xde, 0xad, 0xbe, 0xef]));

    const restarted = new EncryptionManager();
    const restartClient = new ErmisChat('fixture', 'project', 'https://api-trieve.ermis.network', {
      browser: false,
      logger: () => {},
    });
    restartClient._setUser({ id: user });
    restartClient.deviceId = device;
    Object.assign(restarted, {
      storage,
      userId: user,
      deviceId: device,
      client: restartClient,
      _injectedWasm: w,
      _wasmArtifactSha256: wasmSha,
    });
    await restarted._initWasm();
    await restarted._initIdentity();
    assert.ok(restarted.provider, 'restarted provider must auto-recover from LKG backup on startup corruption');
    assert.deepEqual(await storage.loadScopeSyncCursor(cid), lkgCursor);
    await restarted.destroy();
  } finally {
    await m.destroy();
  }
});

test('SH-INSTANT-REDECRYPT-WEB-01: early future-epoch ciphertext is durably buffered with full metadata and immediately re-decrypted on commit merge into live timeline & Channel Info event', async () => {
  const alice = await createNode('redec-alice');
  const bob = await createNode('redec-bob');
  const cid = `team:redec-${seq}`;
  try {
    // Alice creates group & adds Bob via Welcome (epoch 1).
    const bobKp = bob.m.identity.key_package_typed(bob.m.provider);
    const aliceGroup = alice.w.Group.create_with_cid(alice.m.provider, alice.m.identity, cid);
    alice.m.groups.set(cid, aliceGroup);
    const addRes = aliceGroup.add_members(alice.m.provider, alice.m.identity, [bobKp]);
    aliceGroup.merge_pending_commit(alice.m.provider);
    aliceGroup.save_state(alice.m.provider);

    const bobGroup = bob.w.Group.join_with_welcome(
      bob.m.provider,
      addRes.welcome,
      aliceGroup.export_ratchet_tree(),
    );
    bobGroup.save_state(bob.m.provider);
    bob.m.groups.set(cid, bobGroup);
    bob.m._groupGenerations.set(cid, {
      cid,
      group_generation: 0,
      group_id: null,
      current_epoch: Number(bobGroup.epoch()),
      status: 'active',
      updated_at: 1,
    });
    await bob.m._writeMlsMutation(cid, null);

    // Attach live channel state + Channel Info listener on Bob.
    const addedToTimeline = [];
    const dispatchedEvents = [];
    const fakeChannel = {
      cid,
      data: { cid, mls_enabled: true },
      state: {
        messageSets: [{ messages: [] }],
        addMessagesSorted(msgs) {
          addedToTimeline.push(...msgs);
        },
      },
    };
    bob.client.activeChannels = { [cid]: fakeChannel };
    bob.client.dispatchEvent = (ev) => dispatchedEvents.push(ev);

    // Alice rotates epoch (1 -> 2) and encrypts a message at epoch 2 BEFORE Bob receives Commit!
    const updateCommit = aliceGroup.self_update(alice.m.provider, alice.m.identity);
    aliceGroup.merge_pending_commit(alice.m.provider);
    aliceGroup.save_state(alice.m.provider);
    const epoch2 = Number(aliceGroup.epoch());
    assert.equal(epoch2, 2);

    const msgId = randomUUID();
    const plaintext = 'Instant re-decrypt live payload without F5';
    const ctBytes = aliceGroup.create_message(
      alice.m.provider,
      alice.m.identity,
      new TextEncoder().encode(JSON.stringify({ text: plaintext })),
    );
    const ctB64 = Buffer.from(ctBytes).toString('base64');
    const futureMessage = {
      id: msgId,
      cid,
      e2ee_group_id: cid,
      group_generation: 0,
      msg_seq: 42,
      last_event_seq: 42,
      content_type: 'mls',
      mls_epoch: epoch2,
      mls_ciphertext: ctB64,
      user: { id: alice.user },
      created_at: '2026-12-10T10:15:00.000Z',
    };

    // Bob receives epoch-2 message while still at epoch 1 -> durably buffered with rich metadata.
    const resBeforeCommit = await bob.m.decryptApplicationMessages(cid, [futureMessage]);
    assert.equal(resBeforeCommit.decrypted.length, 0);
    assert.equal(resBeforeCommit.buffered.length, 1);
    await bob.m._rememberPendingE2eeSnapshot(cid, futureMessage);

    const bufferedSnapshots = await bob.storage.loadPendingE2eeSnapshots(cid);
    assert.equal(bufferedSnapshots.length, 1);
    assert.equal(bufferedSnapshots[0].cid, cid);
    assert.equal(bufferedSnapshots[0].e2ee_group_id, cid);
    assert.equal(bufferedSnapshots[0].msg_seq, 42);
    assert.equal(bufferedSnapshots[0].mls_epoch, epoch2);
    assert.equal(bufferedSnapshots[0].ciphertext_hash, sha256Hex(ctBytes));
    assert.equal(bufferedSnapshots[0].aad.message_id, msgId);

    // Now Bob processes the Commit (epoch 1 -> 2) and triggers immediate re-decryption!
    bobGroup.process_message(bob.m.provider, new Uint8Array(updateCommit.commit));
    bobGroup.save_state(bob.m.provider);
    await bob.m._writeMlsMutation(cid, null);

    const flushed = await bob.m._flushPendingSnapshotsForScope(cid, 'commit_merged');
    assert.equal(flushed.decrypted.length, 1);
    assert.equal(flushed.pending.length, 0);
    assert.equal(flushed.decrypted[0].text, plaintext);

    // Verify immediate UI push to live timeline + Channel Info / preview event without reload!
    assert.equal(addedToTimeline.length, 1);
    assert.equal(addedToTimeline[0].id, msgId);
    assert.equal(addedToTimeline[0].text, plaintext);
    const postJoinEvents = dispatchedEvents.filter((e) => e.type === 'e2ee.post_join_sync');
    assert.equal(postJoinEvents.length, 1);
    assert.equal(postJoinEvents[0].cid, cid);
    assert.equal(postJoinEvents[0].messages[0].text, plaintext);
    assert.equal((await bob.storage.loadPendingE2eeSnapshots(cid)).length, 0);
  } finally {
    await alice.m.destroy();
    await bob.m.destroy();
  }
});

test('SH-FAST-FG-AUTOHEAL-WEB: foreground active channel uses fast 1.5s probe while strictly honoring manual_intervention_required and client_upgrade_required', async () => {
  const node = await createNode('fg-autoheal');
  const { m } = node;
  try {
    const fgCid = `team:fg-fast-${seq}`;
    const manualCid = `team:manual-blocked-${seq}`;
    const upgradeCid = `team:upgrade-blocked-${seq}`;
    m._activeHistoryScope = fgCid;
    m._recoveryControls.set(manualCid, { recovery_action: 'manual_intervention_required' });
    m._lastSyncStates.set(upgradeCid, { cid: upgradeCid, status: 'needs_retry', needs_retry: true, error: 'client_upgrade_required' });
    m._lastSyncStates.set(fgCid, { cid: fgCid, status: 'needs_retry', needs_retry: true, error: 'decrypt_error' });

    assert.equal(m._isAutoHealableScope(manualCid), false);
    assert.equal(m._isAutoHealableScope(upgradeCid), false);
    assert.equal(m._isAutoHealableScope(fgCid), true);
    assert.equal(m._isForegroundPriorityScope(fgCid), true);

    let syncCalls = 0;
    const startedAt = Date.now();
    let probeDelayMs = null;
    m.sync = async () => {
      syncCalls += 1;
      probeDelayMs = Date.now() - startedAt;
      m._lastSyncStates.set(fgCid, { cid: fgCid, status: 'ready', needs_retry: false });
    };

    m._scheduleAutoHeal([manualCid, upgradeCid, fgCid]);
    assert.equal(m._autoHealState.pendingCids.has(manualCid), false);
    assert.equal(m._autoHealState.pendingCids.has(upgradeCid), false);
    assert.equal(m._autoHealState.pendingCids.has(fgCid), true);

    await new Promise((r) => setTimeout(r, 1850));
    assert.equal(syncCalls, 1);
    assert.ok(probeDelayMs >= 1300 && probeDelayMs <= 2200, `expected fast foreground auto-heal ~1500ms, got ${probeDelayMs}ms`);
  } finally {
    await m.destroy();
  }
});

test('SH-LKG-BACKUP-WEB-03: WebCrypto sha256HexAsync parity, concurrent save serialization (0 race), and burst coalescing with trailing flush', async () => {
  const node = await createNode('lkg-perf-race');
  const { m, storage, user, device } = node;
  try {
    const sample = new Uint8Array(64 * 1024);
    for (let i = 0; i < sample.length; i++) sample[i] = (i * 31) & 0xff;
    assert.equal(await sha256HexAsync(sample), sha256Hex(sample));

    // Concurrent overlapping saveLkgProviderBackup calls must serialize cleanly without staging/active race.
    const owner = m._buildLkgOwnerFence();
    const concurrentResults = await Promise.all(
      Array.from({ length: 6 }, async (_, idx) => {
        const bytes = new Uint8Array(m.provider.to_bytes());
        bytes[0] = (bytes[0] + idx) & 0xff;
        const hash = await sha256HexAsync(bytes);
        return storage.saveLkgProviderBackup({
          version: 1,
          owner,
          provider_bytes: bytes,
          provider_sha256: hash,
          provider_revision: `rev-${idx}`,
          outbound_fence: 0,
          sync_cursors: {},
          trigger: 'commit_merged',
          saved_at: Date.now() + idx,
        });
      }),
    );
    assert.deepEqual(concurrentResults, [true, true, true, true, true, true]);
    const latest = await storage.loadLkgProviderBackup(user, device);
    assert.ok(latest);
    assert.equal(await verifyLkgProviderChecksumAsync(latest), true);

    // Burst _scheduleLkgBackup coalesces rapidly into leading + trailing capture without blocking caller.
    let saveCalls = 0;
    const origSave = storage.saveLkgProviderBackup.bind(storage);
    storage.saveLkgProviderBackup = async (rec) => {
      saveCalls += 1;
      return origSave(rec);
    };
    m._lkgBackupCooldownMs = 120;
    m._lastLkgBackupSavedAt = 0;
    for (let i = 0; i < 20; i++) {
      m._scheduleLkgBackup(i === 19 ? 'outbound_commit' : 'commit_merged');
    }
    const flushed = await m.flushPendingLkgBackup();
    assert.equal(flushed, true);
    assert.ok(saveCalls <= 2, `expected burst of 20 triggers to coalesce into <=2 saves, got ${saveCalls}`);
    const afterBurst = await storage.loadLkgProviderBackup(user, device);
    assert.equal(afterBurst.trigger, 'outbound_commit');
  } finally {
    await m.destroy();
  }
});
