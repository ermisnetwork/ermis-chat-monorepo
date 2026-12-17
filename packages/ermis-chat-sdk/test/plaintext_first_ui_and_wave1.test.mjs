import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { webcrypto, randomUUID } from 'node:crypto';
import 'fake-indexeddb/auto';

globalThis.crypto ??= webcrypto;

import { Channel, ErmisChat } from '../dist/index.mjs';
import { EncryptionManager, IndexedDBEncryptionStorage, sha256Hex } from '../dist/encryption/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const startCursor = {
  created_at: '2026-12-01T00:00:00.000Z',
  event_id: '00000000-0000-4000-8000-000000000000',
};
const cursorAt = (n) => ({
  created_at: new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString(),
  event_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
});

let seq = 0;
let wasmPromise;
const wasmBytesPath = path.resolve(__dirname, '../src/encryption/wasm/openmls_wasm_bg.wasm');

async function loadWasm() {
  wasmPromise ??= (async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../src/encryption/wasm/openmls_wasm.js')));
    await mod.default({ module_or_path: fs.readFileSync(wasmBytesPath) });
    return mod;
  })();
  return wasmPromise;
}

async function createReceiverFixture(scopeCount = 1, { createPeerSender = true } = {}) {
  const w = await loadWasm();
  const user = `pf-wave1-${++seq}`;
  const device = `web-dev-${seq}`;
  const storage = new IndexedDBEncryptionStorage(user);
  const events = [];
  const client = new ErmisChat('fixture-key', 'project', 'https://fixture.invalid', {
    browser: false,
    logger: () => {},
  });
  client._setUser({ id: user, name: 'Receiver' });
  client.deviceId = device;
  client.state.users[user] = { id: user, name: 'Receiver' };
  client.state.users['peer-alice'] = { id: 'peer-alice', name: 'Alice' };
  client.on('e2ee.message_decrypted', (ev) => events.push(ev));
  client.on('e2ee.message_terminal_unavailable', (ev) => events.push(ev));
  client.on('e2ee.post_join_sync', (ev) => events.push(ev));

  const m = new EncryptionManager();
  Object.assign(m, {
    userId: user,
    deviceId: device,
    storage,
    client,
    _injectedWasm: w,
    _wasmArtifactSha256: sha256Hex(fs.readFileSync(wasmBytesPath)),
  });
  await m._initWasm();
  await m._initIdentity();
  await m._persistProviderStrict();
  m.initialized = true;
  client.encryptionManager = m;

  const senderProvider = createPeerSender ? new w.Provider() : null;
  const senderIdentity = createPeerSender ? new w.Identity(senderProvider, 'peer-alice') : null;
  const senderGroups = new Map();
  const channels = [];

  for (let i = 0; i < scopeCount; i++) {
    const channelId = `${user}-ch-${String(i).padStart(2, '0')}`;
    const cid = `team:${channelId}`;
    const ch = client.channel('team', channelId, { cid, mls_enabled: true });
    ch.data = { cid, id: channelId, type: 'team', mls_enabled: true };
    ch.initialized = true;
    ch.state.membership = { user_id: user, channel_role: 'member', created_at: startCursor.created_at };
    ch.state.members[user] = ch.state.membership;
    ch.state.members['peer-alice'] = { user_id: 'peer-alice', channel_role: 'member', created_at: startCursor.created_at };

    if (createPeerSender) {
      const sGroup = w.Group.create_with_cid(senderProvider, senderIdentity, cid);
      const kp = m.identity.key_package_typed(m.provider);
      const bundle = sGroup.add_members(senderProvider, senderIdentity, [kp]);
      sGroup.merge_pending_commit(senderProvider);
      sGroup.save_state(senderProvider);
      const rGroup = w.Group.join(m.provider, bundle.welcome, sGroup.export_ratchet_tree());
      rGroup.save_state(m.provider);
      m.groups.set(cid, rGroup);
      m._groupGenerations.set(cid, {
        cid,
        group_generation: 0,
        group_id: null,
        current_epoch: Number(rGroup.epoch()),
        status: 'active',
        updated_at: Date.now(),
      });
      senderGroups.set(cid, sGroup);
    } else {
      const rGroup = w.Group.create_with_cid(m.provider, m.identity, cid);
      rGroup.save_state(m.provider);
      m.groups.set(cid, rGroup);
      m._groupGenerations.set(cid, {
        cid,
        group_generation: 0,
        group_id: null,
        current_epoch: 0,
        status: 'active',
        updated_at: Date.now(),
      });
    }
    await m._writeMlsMutation(cid, null);
    await storage.saveScopeSyncCursor(cid, startCursor);
    channels.push(ch);
  }

  m._warmScopeCids = () => channels.map((c) => c.cid);
  m._discoverMlsRecoveryStates = async () => ({ states: {}, unsupported: false });
  m.recoverMlsGeneration = async () => ({ status: 'active' });
  m._replayLaggingEpochs = async () => {};
  m._resumeExternalJoinCandidates = async () => {};
  m._resumePendingMlsMutations = async () => {};
  m._ensureWelcomeHistorySubscription = () => {};
  m._drainWelcomeHistoryWork = async () => {};
  m._markKnownChannelsPendingRecoveryUnlock = async () => {};
  m.safeArchiveCurrentEpochForCid = async () => {};
  m.ensureKeyPackagesFromServer = async () => {};

  function encryptFromPeer(cid, text, extra = {}) {
    const sGroup = senderGroups.get(cid);
    const epoch = Number(sGroup.epoch());
    const msg = {
      id: randomUUID(),
      cid,
      type: 'regular',
      content_type: 'mls',
      created_at: extra.created_at || new Date().toISOString(),
      mls_epoch: epoch,
      group_generation: 0,
      user: { id: 'peer-alice', name: 'Alice' },
      user_id: 'peer-alice',
      device_id: 'alice-dev-1',
      text: '',
      ...extra,
    };
    const aad = m._expectedAadForMessage(cid, cid, msg);
    msg.mls_ciphertext = sGroup.create_message(
      senderProvider,
      senderIdentity,
      new TextEncoder().encode(JSON.stringify({ text })),
      aad,
    );
    sGroup.save_state(senderProvider);
    return msg;
  }

  async function close() {
    m.destroy();
    await storage.close();
    for (const g of senderGroups.values()) g.free();
    senderIdentity?.free();
    senderProvider?.free();
  }

  return { w, client, m, storage, channels, events, user, device, encryptFromPeer, close };
}

test('Realtime Plaintext-First: message.new never inserts pending ciphertext, Gap Gate hold emits zero failed events, post-commit plaintext pushes directly', async () => {
  const f = await createReceiverFixture(1);
  try {
    const ch = f.channels[0];
    const msg1 = f.encryptFromPeer(ch.cid, 'First real message', {
      msg_seq: 1,
      last_event_seq: 1,
      created_at: '2026-12-01T00:01:01.000Z',
    });
    const msg2 = f.encryptFromPeer(ch.cid, 'Second real message', {
      msg_seq: 2,
      last_event_seq: 2,
      created_at: '2026-12-01T00:01:02.000Z',
    });
    const msg3 = f.encryptFromPeer(ch.cid, 'Out-of-order third message', {
      msg_seq: 3,
      last_event_seq: 3,
      created_at: '2026-12-01T00:01:03.000Z',
    });

    // 1. Hold decrypt in-flight via a latch to verify raw ciphertext is NOT in ChannelState during decrypt
    let releaseDecrypt;
    const enteredDecrypt = new Promise((resolve) => {
      const orig = f.m.processE2eeMessage.bind(f.m);
      f.m.processE2eeMessage = async (cid, msg) => {
        if (msg.id === msg1.id) {
          resolve();
          await new Promise((r) => { releaseDecrypt = r; });
        }
        return orig(cid, msg);
      };
    });

    await ch._handleChannelEvent({
      type: 'message.new',
      cid: ch.cid,
      user: msg1.user,
      message: { ...msg1 },
      created_at: msg1.created_at,
    });
    await enteredDecrypt;

    assert.equal(
      ch.state.latestMessages.length,
      0,
      'pending raw ciphertext MUST NOT be inserted into channel.state.latestMessages before decryption',
    );

    releaseDecrypt();
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(ch.state.latestMessages.length, 1);
    assert.equal(ch.state.latestMessages[0].id, msg1.id);
    assert.equal(ch.state.latestMessages[0].content_type, 'standard');
    assert.equal(ch.state.latestMessages[0].text, 'First real message');
    assert.equal(ch.state.latestMessages[0].e2ee_status, undefined);
    const decryptedEvents = f.events.filter((e) => e.type === 'e2ee.message_decrypted');
    assert.equal(decryptedEvents.length, 1);
    assert.equal(decryptedEvents[0].message.text, 'First real message');

    // 2. Deliver msg3 (msg_seq=3) before msg2 (msg_seq=2) -> triggers Gap Gate 250ms hold (returns null!)
    //    Must NOT add raw ciphertext to state AND must NOT emit e2ee_status: 'failed'!
    f.m.e2eeClient = {
      scopeSync: async () => ({ channels: { [ch.cid]: { events: [], has_more: false, next_cursor: startCursor } } }),
    };
    await ch._handleChannelEvent({
      type: 'message.new',
      cid: ch.cid,
      user: msg3.user,
      message: { ...msg3 },
      created_at: msg3.created_at,
    });
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(
      ch.state.latestMessages.some((m) => m.id === msg3.id),
      false,
      'Gap Gate held message must remain hidden from ChannelState',
    );
    const failedEvents = f.events.filter(
      (e) => e.type === 'e2ee.message_decrypted' && e.message?.e2ee_status === 'failed',
    );
    assert.equal(failedEvents.length, 0, 'Gap Gate null return MUST NOT emit e2ee_status: failed');

    // 3. Deliver msg2 -> unlocks msg2 AND drains held msg3 directly to plaintext!
    await ch._handleChannelEvent({
      type: 'message.new',
      cid: ch.cid,
      user: msg2.user,
      message: { ...msg2 },
      created_at: msg2.created_at,
    });
    await new Promise((r) => setTimeout(r, 120));

    const idsInState = ch.state.latestMessages.map((m) => m.id);
    assert.deepEqual(idsInState, [msg1.id, msg2.id, msg3.id]);
    assert.deepEqual(
      ch.state.latestMessages.map((m) => m.text),
      ['First real message', 'Second real message', 'Out-of-order third message'],
    );
    assert.equal(
      f.events.some((e) => e.type === 'e2ee.message_decrypted' && e.message?.e2ee_status === 'failed'),
      false,
      'No failed status event should ever be emitted during normal Gap Gate hold/drain',
    );
  } finally {
    await f.close();
  }
});

test('Option A Terminal Classification & Cold-Restart Persistence + /query No-Blank-Timeline Guard', async () => {
  const f = await createReceiverFixture(1);
  try {
    const ch = f.channels[0];
    // Simulate a group currently at epoch 20
    const fakeHighEpochGroup = { epoch: () => 20, free: () => {} };
    const origGroup = f.m.groups.get(ch.cid);
    f.m.groups.set(ch.cid, fakeHighEpochGroup);
    f.m._groupGenerations.set(ch.cid, {
      ...f.m._groupGenerations.get(ch.cid),
      current_epoch: 20,
    });

    // Record a consumed-secret terminal message at epoch 19 (within 16 epochs, so only persisted marker makes it terminal!)
    const consumedMsg = {
      id: 'consumed-msg-1',
      cid: ch.cid,
      content_type: 'mls',
      mls_epoch: 19,
      group_generation: 0,
      msg_seq: 10,
      mls_ciphertext: new Uint8Array([9, 9, 9]),
      created_at: '2026-12-01T00:05:00.000Z',
    };
    await f.m._recordTerminalUnavailable(ch.cid, consumedMsg);

    // Verify classification survives a simulated cold restart (clearing RAM cache)
    f.m._terminalUnavailableByRouteCid.clear();
    f.m._terminalUnavailableLoaded.clear();
    await f.m.warmEncryptedMessageClassification(ch.cid, ch.data);

    assert.equal(
      f.m.classifyEncryptedMessageState(ch.cid, consumedMsg, ch.data),
      'terminal_unavailable',
      'persisted forward_secrecy_consumed marker must survive cold restart',
    );

    // Past-epoch > 16 epochs without retained provider -> terminal_unavailable
    const tooOldMsg = {
      id: 'too-old-msg-2',
      cid: ch.cid,
      content_type: 'mls',
      mls_epoch: 3, // 20 - 3 = 17 > 16
      group_generation: 0,
      msg_seq: 11,
      mls_ciphertext: new Uint8Array([8, 8, 8]),
      created_at: '2026-12-01T00:05:01.000Z',
    };
    assert.equal(
      f.m.classifyEncryptedMessageState(ch.cid, tooOldMsg, ch.data),
      'terminal_unavailable',
      'localEpoch - mls_epoch > 16 must classify as terminal_unavailable',
    );

    // Recent epoch (20 - 18 = 2 <= 16) uncached -> pending (hidden from UI!)
    const pendingMsg = {
      id: 'pending-msg-3',
      cid: ch.cid,
      content_type: 'mls',
      mls_epoch: 18,
      group_generation: 0,
      msg_seq: 12,
      mls_ciphertext: new Uint8Array([7, 7, 7]),
      created_at: '2026-12-01T00:05:02.000Z',
    };
    assert.equal(
      f.m.classifyEncryptedMessageState(ch.cid, pendingMsg, ch.data),
      'pending',
      'recent uncached message must classify as pending',
    );

    // Seed a cached plaintext message into IndexedDB
    const cachedPlaintext = {
      id: 'cached-msg-4',
      cid: ch.cid,
      content_type: 'standard',
      text: 'Already decrypted in IDB',
      user_id: 'peer-alice',
      msg_seq: 13,
      created_at: '2026-12-01T00:05:03.000Z',
    };
    await f.storage.saveMessage(cachedPlaintext);

    // Verify _hydrateE2eeMessagesFromLocalCache:
    // - Keeps cached plaintext, system, deleted, and terminal_unavailable (annotated with e2ee_status: 'unavailable')
    // - Hides pending raw ciphertext AND still calls scheduleHistoryCacheMissSync(cid, [pendingMsg])
    const scheduledMisses = [];
    f.m.scheduleHistoryCacheMissSync = (cid, msgs) => scheduledMisses.push({ cid, ids: msgs.map((x) => x.id) });

    const hydrated = await ch._hydrateE2eeMessagesFromLocalCache(
      [
        consumedMsg,
        tooOldMsg,
        pendingMsg,
        { id: 'cached-msg-4', cid: ch.cid, content_type: 'mls', mls_epoch: 20, msg_seq: 13, mls_ciphertext: new Uint8Array([1]), created_at: cachedPlaintext.created_at },
        { id: 'sys-msg-5', cid: ch.cid, type: 'system', text: 'System notice', msg_seq: 14, created_at: '2026-12-01T00:05:04.000Z' },
      ],
      ch.data,
      false,
    );

    assert.deepEqual(
      hydrated.map((m) => ({ id: m.id, content_type: m.content_type, e2ee_status: m.e2ee_status, text: m.text })),
      [
        { id: 'consumed-msg-1', content_type: 'mls', e2ee_status: 'unavailable', text: undefined },
        { id: 'too-old-msg-2', content_type: 'mls', e2ee_status: 'unavailable', text: undefined },
        { id: 'cached-msg-4', content_type: 'standard', e2ee_status: undefined, text: 'Already decrypted in IDB' },
        { id: 'sys-msg-5', content_type: undefined, e2ee_status: undefined, text: 'System notice' },
      ],
    );
    assert.deepEqual(scheduledMisses, [{ cid: ch.cid, ids: ['pending-msg-3'] }]);

    // No-Blank-Timeline Guard in channel.query():
    // Seed local ChannelState with existing decrypted messages [m1, m2]
    ch.state.clearMessages();
    ch.state.addMessagesSorted([
      { id: 'local-1', cid: ch.cid, content_type: 'standard', text: 'Local plaintext 1', msg_seq: 1, created_at: '2026-12-01T00:01:00.000Z', user: { id: 'peer-alice' } },
      { id: 'local-2', cid: ch.cid, content_type: 'standard', text: 'Local plaintext 2', msg_seq: 2, created_at: '2026-12-01T00:02:00.000Z', user: { id: 'peer-alice' } },
    ]);

    f.client.wsPromise = Promise.resolve();
    f.m.postMlsBootstrap = async () => ({
      channel: { ...ch.data, members: [{ user_id: f.user, user: { id: f.user, name: 'Receiver' } }] },
      messages: [
        { id: 'new-pending-1', cid: ch.cid, content_type: 'mls', mls_epoch: 20, msg_seq: 20, mls_ciphertext: new Uint8Array([3, 3]), created_at: '2026-12-01T00:10:00.000Z', user_id: 'peer-alice' },
        { id: 'new-pending-2', cid: ch.cid, content_type: 'mls', mls_epoch: 20, msg_seq: 21, mls_ciphertext: new Uint8Array([4, 4]), created_at: '2026-12-01T00:10:01.000Z', user_id: 'peer-alice' },
      ],
      pinned_messages: [],
      read: [],
      membership: ch.state.membership,
    });
    scheduledMisses.length = 0;

    const queryRes = await ch.query({ messages_seq: { limit: 25 } });
    assert.deepEqual(
      ch.state.latestMessages.map((m) => m.id),
      ['local-1', 'local-2', 'cached-msg-4'],
      'No-Blank-Timeline Guard: latest-page /query with only pending ciphertexts MUST preserve existing decrypted timeline (and local IDB seed must not gap-prune RAM history)',
    );
    assert.deepEqual(
      queryRes.messages.map((m) => m.id),
      ['local-1', 'local-2', 'cached-msg-4'],
      'query() returned messages should reflect preserved timeline rather than empty blank array',
    );
    assert.deepEqual(scheduledMisses, [{ cid: ch.cid, ids: ['new-pending-1', 'new-pending-2'] }]);

    // Also verify skipGapPrune: when /query has pending ciphertexts [seq 20, 21] PLUS a system message [seq 22],
    // existing local [seq 1, 2, 13] are NOT pruned as a false gap!
    f.m.postMlsBootstrap = async () => ({
      channel: { ...ch.data, members: [{ user_id: f.user, user: { id: f.user, name: 'Receiver' } }] },
      messages: [
        { id: 'new-pending-1', cid: ch.cid, content_type: 'mls', mls_epoch: 20, msg_seq: 20, mls_ciphertext: new Uint8Array([3, 3]), created_at: '2026-12-01T00:10:00.000Z', user_id: 'peer-alice' },
        { id: 'new-sys-22', cid: ch.cid, type: 'system', text: 'Joined', msg_seq: 22, created_at: '2026-12-01T00:10:02.000Z' },
      ],
      pinned_messages: [],
      read: [],
      membership: ch.state.membership,
    });
    await ch.query({ messages_seq: { limit: 25 } });
    assert.deepEqual(
      ch.state.latestMessages.map((m) => m.id),
      ['local-1', 'local-2', 'cached-msg-4', 'new-sys-22'],
      'No-Blank-Timeline Guard: filtered pending ciphertexts must not trigger false msg_seq gap pruning of local history',
    );

    // Restore original WASM group before close so it frees cleanly
    f.m.groups.set(ch.cid, origGroup);
  } finally {
    await f.close();
  }
});

test('Wave 1 Perf: Pipelined scope_sync chunks (20/chunk, foreground first, max 2 in-flight prefetch overlap)', async () => {
  const f = await createReceiverFixture(45, { createPeerSender: false });
  try {
    const activeCid = f.channels[44].cid;
    f.m.setActiveHistoryScope?.(activeCid);
    f.m._activeHistoryScope = activeCid;

    const chunkCalls = [];
    let inFlight = 0;
    let maxInFlight = 0;
    let chunk1OverlappedWithChunk0Process = false;
    let processingChunk0 = false;
    let chunk0EventsStartedResolve;
    const chunk0EventsStarted = new Promise((r) => { chunk0EventsStartedResolve = r; });

    const origProcess = f.m._processChannelEvents.bind(f.m);
    f.m._processChannelEvents = async (cid, events, started) => {
      if (cid === activeCid) {
        processingChunk0 = true;
        if (inFlight > 0 && chunkCalls.length >= 2) {
          chunk1OverlappedWithChunk0Process = true;
        }
        chunk0EventsStartedResolve();
        // Keep chunk 0 processing busy while chunk 1's HTTP request completes on the wire
        await new Promise((r) => setTimeout(r, 30));
        processingChunk0 = false;
      }
      return origProcess(cid, events, started);
    };

    f.m.e2eeClient = {
      scopeSync: async (cursors) => {
        const keys = Object.keys(cursors);
        const callIndex = chunkCalls.length;
        chunkCalls.push(keys);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 10));
        if (callIndex === 1 && processingChunk0) {
          chunk1OverlappedWithChunk0Process = true;
        }
        inFlight -= 1;
        return {
          channels: Object.fromEntries(
            keys.map((cid) => [
              cid,
              cid === activeCid
                ? {
                    events: [
                      {
                        type: 'application',
                        cid,
                        event_id: cursorAt(1).event_id,
                        created_at: cursorAt(1).created_at,
                        data: {
                          id: 'sys-active-1',
                          cid,
                          content_type: 'standard',
                          type: 'system',
                          text: 'active-sys',
                          created_at: cursorAt(1).created_at,
                        },
                      },
                    ],
                    next_cursor: cursorAt(1),
                    has_more: false,
                  }
                : { events: [], next_cursor: startCursor, has_more: false },
            ]),
          ),
        };
      },
    };

    await f.m.sync();
    await chunk0EventsStarted;

    assert.deepEqual(
      chunkCalls.map((c) => c.length),
      [20, 20, 5],
      '45 scopes must partition into 20-channel chunks [20, 20, 5]',
    );
    assert.equal(chunkCalls[0][0], activeCid, 'active foreground channel must be prioritized first in chunk 0');
    assert.equal(
      chunk1OverlappedWithChunk0Process,
      true,
      'next chunk HTTP fetch must overlap with current chunk processing (pipelined prefetch)',
    );
    assert.ok(maxInFlight <= 2, `max in-flight HTTP chunks must stay <= 2 (got ${maxInFlight})`);
    assert.equal(new Set(chunkCalls.flat()).size, 45, 'all 45 scopes covered exactly once');
  } finally {
    await f.close();
  }
});

test('Wave 1 Perf: Multi-scope wave-coalesced batch checkpoint commits 4 scopes in 1 IDB tx without cloning provider_bytes, and isolates partial scope failure cleanly', async () => {
  const f = await createReceiverFixture(4, { createPeerSender: true });
  try {
    // Track saveApplicationReceiveBatchCheckpoint calls and verify zero redundant structuredClone on provider_bytes
    let batchSaveCalls = 0;
    let batchVerifyCalls = 0;
    const savedBatchCounts = [];
    const origSave = f.storage.saveApplicationReceiveBatchCheckpoint.bind(f.storage);
    const origVerify = f.storage.verifyApplicationReceiveBatchCheckpoint.bind(f.storage);
    let lastSavedBytesRef = null;
    let verifyUsedSameBytesRef = true;

    f.storage.saveApplicationReceiveBatchCheckpoint = async (cp) => {
      batchSaveCalls += 1;
      savedBatchCounts.push(cp.messages.length);
      lastSavedBytesRef = cp.provider_bytes;
      return origSave(cp);
    };
    f.storage.verifyApplicationReceiveBatchCheckpoint = async (cp) => {
      batchVerifyCalls += 1;
      if (cp.provider_bytes !== lastSavedBytesRef) verifyUsedSameBytesRef = false;
      return origVerify(cp);
    };

    // Wave 1 (Healthy): 4 scopes × 5 messages = 20 real encrypted MLS messages in ONE scope_sync response
    const wave1EventsByCid = {};
    let eventCounter = 1;
    for (const ch of f.channels) {
      const evs = [];
      for (let k = 1; k <= 5; k++) {
        const cur = cursorAt(eventCounter++);
        const enc = f.encryptFromPeer(ch.cid, `wave1-${ch.id}-m${k}`, {
          msg_seq: k,
          last_event_seq: k,
          created_at: cur.created_at,
        });
        evs.push({
          type: 'application',
          cid: ch.cid,
          event_id: cur.event_id,
          created_at: cur.created_at,
          data: enc,
        });
      }
      wave1EventsByCid[ch.cid] = {
        events: evs,
        next_cursor: cursorAt(eventCounter - 1),
        has_more: false,
      };
    }

    f.m.e2eeClient = {
      scopeSync: async (cursors) => ({
        channels: Object.fromEntries(
          Object.keys(cursors).map((cid) => [cid, wave1EventsByCid[cid]]),
        ),
      }),
    };

    await f.m.sync();

    assert.equal(batchSaveCalls, 1, 'all 4 healthy scopes (20 messages) must coalesce into 1 single atomic IDB batch checkpoint');
    assert.equal(batchVerifyCalls, 1, 'all 4 healthy scopes must share 1 single readback verification');
    assert.deepEqual(savedBatchCounts, [20]);
    assert.equal(verifyUsedSameBytesRef, true, 'manager.ts must pass provider_bytes without redundant structuredClone');

    for (const ch of f.channels) {
      assert.equal(ch.state.latestMessages.length, 5, `${ch.cid} must have all 5 decrypted messages pushed to ChannelState`);
      assert.deepEqual(
        ch.state.latestMessages.map((m) => m.text),
        [1, 2, 3, 4, 5].map((k) => `wave1-${ch.id}-m${k}`),
      );
      const stored = await f.storage.getMessages(ch.cid, 20);
      assert.equal(stored.length, 5, `${ch.cid} must have all 5 messages committed durably in IDB`);
    }

    // Wave 2 (Partial-error isolation):
    // Scope 1 has 2 messages: msg #1 is valid (mutates candidateProvider!), msg #2 has corrupted ciphertext (fails!).
    // Scopes 0, 2, 3 each have 2 valid messages.
    // Expected:
    // - Scopes 0, 2, 3 STILL coalesce cleanly into 1 wave checkpoint (6 messages)!
    // - Scope 1 falls back cleanly to per-scope processing so Scope 1's valid msg #1 STILL decrypts without losing its ratchet,
    //   while corrupted msg #2 is isolated without breaking Scopes 0, 2, 3!
    batchSaveCalls = 0;
    savedBatchCounts.length = 0;
    const poisonedCid = f.channels[1].cid;
    const wave2EventsByCid = {};
    for (const ch of f.channels) {
      const evs = [];
      for (let k = 6; k <= 7; k++) {
        const cur = cursorAt(eventCounter++);
        const enc = f.encryptFromPeer(ch.cid, `wave2-${ch.id}-m${k}`, {
          msg_seq: k,
          last_event_seq: k,
          created_at: cur.created_at,
        });
        if (ch.cid === poisonedCid && k === 7) {
          // Corrupt ciphertext bytes to force failure on message #2 of scope 1 after message #1 succeeded
          const corrupted = new Uint8Array(enc.mls_ciphertext);
          corrupted[corrupted.length - 1] ^= 0xff;
          corrupted[corrupted.length - 2] ^= 0xff;
          enc.mls_ciphertext = corrupted;
        }
        evs.push({
          type: 'application',
          cid: ch.cid,
          event_id: cur.event_id,
          created_at: cur.created_at,
          data: enc,
        });
      }
      wave2EventsByCid[ch.cid] = {
        events: evs,
        next_cursor: cursorAt(eventCounter - 1),
        has_more: false,
      };
    }

    f.m.e2eeClient = {
      scopeSync: async (cursors) => ({
        channels: Object.fromEntries(
          Object.keys(cursors).map((cid) => [cid, wave2EventsByCid[cid]]),
        ),
      }),
    };

    await f.m.sync();

    assert.equal(batchSaveCalls, 1, '3 healthy scopes (6 messages) must still coalesce into 1 clean wave checkpoint after excluding poisoned scope');
    assert.deepEqual(savedBatchCounts, [6]);

    // Healthy scopes 0, 2, 3 all have 7 decrypted messages
    for (const idx of [0, 2, 3]) {
      const ch = f.channels[idx];
      assert.equal(ch.state.latestMessages.length, 7, `healthy scope ${ch.cid} must have all 7 decrypted messages`);
      assert.equal(ch.state.latestMessages[5].text, `wave2-${ch.id}-m6`);
      assert.equal(ch.state.latestMessages[6].text, `wave2-${ch.id}-m7`);
    }
    // Poisoned scope 1 still decrypted its valid msg #6 via clean per-scope fallback without losing ratchet!
    const poisonedCh = f.channels[1];
    assert.equal(poisonedCh.state.latestMessages.length, 6, 'poisoned scope valid prefix message #6 must still decrypt cleanly on fallback');
    assert.equal(poisonedCh.state.latestMessages[5].text, `wave2-${poisonedCh.id}-m6`);
  } finally {
    await f.close();
  }
});

test('Option A Cold-Reload Regression: pre-init channel hydration falls back to client.messageStorage terminal IDs and warmEncryptedMessageClassification does not poison cache when storage is missing', async () => {
  const f = await createReceiverFixture(1);
  try {
    const ch = f.channels[0];
    const cid = ch.cid;
    const preJoinId = 'prejoin-cold-reload-1';
    const postJoinId = 'postjoin-cold-reload-2';

    await f.storage.saveTerminalUnavailableMessages(cid, [preJoinId]);
    await f.storage.saveMessage({
      id: postJoinId,
      cid,
      type: 'regular',
      content_type: 'standard',
      text: 'POSTJOIN-VISIBLE',
      msg_seq: 2,
      created_at: new Date().toISOString(),
    });

    // 1) Simulate cold reload where warmEncryptedMessageClassification runs before storage is attached
    const savedStorage = f.m.storage;
    f.m.storage = undefined;
    await f.m.warmEncryptedMessageClassification(cid, ch.data);
    f.m.storage = savedStorage;
    await f.m.warmEncryptedMessageClassification(cid, ch.data);
    assert.equal(
      f.m.classifyEncryptedMessageState(cid, { id: preJoinId, content_type: 'mls', mls_ciphertext: 'AA==' }, ch.data),
      'terminal_unavailable',
      'warmEncryptedMessageClassification must retry once storage is attached',
    );

    // 2) Simulate cold-reload channel.query() running BEFORE client.encryptionManager is initialized
    const savedManager = f.client.encryptionManager;
    f.client.encryptionManager = undefined;
    f.client.messageStorage = f.storage;
    const rawFromServer = [
      { id: preJoinId, cid, msg_seq: 1, type: 'regular', content_type: 'mls', mls_ciphertext: 'AA==', mls_epoch: 1 },
      { id: postJoinId, cid, msg_seq: 2, type: 'regular', content_type: 'mls', mls_ciphertext: 'BB==', mls_epoch: 2 },
    ];
    const hydrated = await ch._hydrateE2eeMessagesFromLocalCacheWithMeta(rawFromServer, ch.data, false, false);
    f.client.encryptionManager = savedManager;

    assert.equal(hydrated.pendingCount, 0, 'persisted pre-join terminal message must not be treated as pending');
    assert.equal(hydrated.messages.length, 2, 'both terminal-unavailable and cached plaintext must remain visible');
    assert.equal(hydrated.messages[0].id, preJoinId);
    assert.equal(hydrated.messages[0].e2ee_status, 'unavailable');
    assert.equal(hydrated.messages[1].text, 'POSTJOIN-VISIBLE');
  } finally {
    await f.close();
  }
});


test('Internal Epoch Archive Preservation: archive-recoverable epochs stay pending when Recovery Vault exists while definitive terminal repair_issues still render Option A unavailable', async () => {
  const f = await createReceiverFixture(1);
  try {
    const ch = f.channels[0];
    const origGroup = f.m.groups.get(ch.cid);
    f.m.groups.set(ch.cid, { epoch: () => 20, free: () => {} });
    f.m._groupGenerations.set(ch.cid, {
      ...f.m._groupGenerations.get(ch.cid),
      current_epoch: 20,
    });
    // Simulate Internal user with an active Recovery Vault (unlocked or configured)
    f.m._recoveryPrivateKey = new Uint8Array(32).fill(7);
    f.m._recoveryKeyId = 'rk-internal-1';

    const oldEpochMsg = {
      id: 'archive-old-epoch-1',
      cid: ch.cid,
      content_type: 'mls',
      mls_epoch: 2, // 20 - 2 = 18 > 16
      group_generation: 0,
      msg_seq: 1,
      mls_ciphertext: new Uint8Array([5, 5, 5]),
      created_at: '2026-12-01T00:01:00.000Z',
    };
    const expiredWindowMsg = {
      id: 'expired-restore-msg-2',
      cid: ch.cid,
      content_type: 'mls',
      mls_epoch: 1,
      group_generation: 0,
      msg_seq: 2,
      mls_ciphertext: new Uint8Array([6, 6, 6]),
      created_at: '2026-12-01T00:01:01.000Z',
    };

    // Persist a definitively terminal repair issue (expired_restore_window -> status: 'terminal')
    await f.m._recordRepairIssue(ch.cid, expiredWindowMsg, 'expired_restore_window', false);
    f.m._terminalUnavailableByRouteCid.clear();
    f.m._terminalUnavailableLoaded.clear();
    await f.m.warmEncryptedMessageClassification(ch.cid, ch.data);

    assert.equal(
      f.m.classifyEncryptedMessageState(ch.cid, oldEpochMsg, ch.data),
      'pending',
      'with Internal Recovery Vault available, past-epoch messages must stay pending so Epoch Archive repair is not suppressed',
    );
    assert.equal(
      f.m.classifyEncryptedMessageState(ch.cid, expiredWindowMsg, ch.data),
      'terminal_unavailable',
      'definitively terminal repair_issues (expired_restore_window) must still classify as terminal_unavailable',
    );

    // Verify channel hydration still passes all uncached encrypted candidates to restoreHistoryPage
    const restoreCalls = [];
    f.m.restoreHistoryPage = async (_type, _id, rows) => {
      restoreCalls.push(rows.map((r) => r.id));
      return [];
    };
    const res = await ch._hydrateE2eeMessagesFromLocalCacheWithMeta([oldEpochMsg, expiredWindowMsg], ch.data, true, false);
    assert.deepEqual(res.messages.map((m) => ({ id: m.id, e2ee_status: m.e2ee_status })), [
      { id: 'expired-restore-msg-2', e2ee_status: 'unavailable' },
    ]);
    assert.equal(res.pendingCount, 1);
    assert.deepEqual(restoreCalls, [['archive-old-epoch-1', 'expired-restore-msg-2']]);

    f.m.groups.set(ch.cid, origGroup);
  } finally {
    await f.close();
  }
});

test('Realtime E2EE message.updated edit overwrites existing plaintext in ChannelState', async () => {
  const f = await createReceiverFixture(1);
  try {
    const ch = f.channels[0];
    ch.state.clearMessages();
    const origEnvelope = {
      id: 'edit-msg-1',
      cid: ch.cid,
      type: 'regular',
      content_type: 'mls',
      mls_ciphertext: 'AQID',
      mls_epoch: 1,
      msg_seq: 1,
      user: { id: 'peer-alice' },
      created_at: '2026-12-16T11:50:00.000Z',
    };
    const editedEnvelope = {
      ...origEnvelope,
      mls_ciphertext: 'BAUG',
      updated_at: '2026-12-16T11:50:05.000Z',
    };

    let call = 0;
    f.m.processE2eeMessage = async (_cid, msg) => {
      call++;
      return {
        id: msg.id,
        cid: ch.cid,
        content_type: 'standard',
        text: call === 1 ? 'ORIGINAL_TEXT' : 'EDITED_TEXT',
        is_edited: call > 1,
        user: { id: 'peer-alice' },
      };
    };

    ch._handleChannelEvent({ type: 'message.new', cid: ch.cid, message: origEnvelope, user: { id: 'peer-alice' } });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(ch.state.findMessage('edit-msg-1')?.text, 'ORIGINAL_TEXT');
    assert.equal(ch.state.findMessage('edit-msg-1')?.mls_ciphertext, undefined);

    ch._handleChannelEvent({ type: 'message.updated', cid: ch.cid, message: editedEnvelope, user: { id: 'peer-alice' } });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      ch.state.findMessage('edit-msg-1')?.text,
      'EDITED_TEXT',
      'Decrypted E2EE edit must overwrite existing plaintext in ChannelState immediately',
    );
    assert.equal(ch.state.findMessage('edit-msg-1')?.mls_ciphertext, undefined);
  } finally {
    await f.close();
  }
});

test('Option A Normal-Welcome Pre-Join: classifies terminal_unavailable when no archive key, stays pending when Recovery Vault exists', async () => {
  const f = await createReceiverFixture(1);
  try {
    const ch = f.channels[0];
    const cid = ch.cid;
    const origGroup = f.m.groups.get(cid);
    f.m.groups.set(cid, { epoch: () => 2n });
    f.m._groupGenerations.set(cid, {
      cid,
      group_generation: 0,
      current_epoch: 2,
      status: 'active',
      welcome_created_at: '2026-12-16T12:54:18.446589637Z',
    });

    const preJoinMsg = {
      id: 'welcome-prejoin-int-1',
      cid,
      content_type: 'mls',
      mls_epoch: 1,
      group_generation: 0,
      mls_ciphertext: 'AA==',
      created_at: '2026-12-16T12:54:13.112220735Z',
    };

    // Without recovery key -> terminal_unavailable
    f.m.isRecoveryVaultUnlocked = () => false;
    f.m.hasRecoveryKey = () => false;
    assert.equal(f.m.classifyEncryptedMessageState(cid, preJoinMsg, ch.data), 'terminal_unavailable');

    // With recovery key / vault -> pending (Epoch Archive can restore it!)
    f.m.hasRecoveryKey = () => true;
    assert.equal(f.m.classifyEncryptedMessageState(cid, preJoinMsg, ch.data), 'pending');

    f.m.groups.set(cid, origGroup);
  } finally {
    await f.close();
  }
});
