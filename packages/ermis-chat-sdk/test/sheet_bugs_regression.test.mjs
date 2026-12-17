import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import init, * as wasm from '../src/encryption/wasm/openmls_wasm.js';

const require = createRequire(import.meta.url);
const {
  ErmisChat,
  EVENT_MAP,
  EncryptionManager,
  IndexedDBEncryptionStorage,
} = require('../dist/index.cjs');

globalThis.indexedDB = indexedDB;
globalThis.IDBKeyRange = IDBKeyRange;
await init({
  module_or_path: fs.readFileSync(
    new URL('../src/encryption/wasm/openmls_wasm_bg.wasm', import.meta.url),
  ),
});

let seq = 0;

async function makeMlsHarness() {
  const cid = `team:sheet-bug-${++seq}`;
  const user = `sheet-user-${seq}`;
  const provider = new wasm.Provider();
  const identity = new wasm.Identity(provider, user);
  const group = wasm.Group.create_with_cid(provider, identity, cid);
  const storage = new IndexedDBEncryptionStorage(user);
  const manager = new EncryptionManager();
  manager.initialized = true;
  manager.userId = user;
  manager.deviceId = 'device-1';
  manager.provider = provider;
  manager.identity = identity;
  manager.storage = storage;
  const durable = await storage.loadProviderCheckpoint(user, 'device-1');
  manager._providerDurableBase = {
    storage,
    userId: user,
    deviceId: 'device-1',
    revision: durable.revision,
  };
  manager.groups.set(cid, group);
  manager._groupGenerations.set(cid, {
    cid,
    group_generation: 0,
    group_id: null,
    status: 'active',
    current_epoch: 0,
    updated_at: Date.now(),
  });
  manager._collectPendingGhosts = async (_, ids = []) => ids;
  manager._cleanupEvictedGhosts = async () => {};
  manager.safeArchiveCurrentEpoch = async () => {};
  manager._injectedWasm = wasm;
  manager._restoreOrCreateProvider = async () => {};
  await manager._initWasm();
  await storage.saveIdentity(user, 'device-1', identity.to_bytes());
  await manager._writeMlsMutation(cid, null);
  return { cid, user, provider, identity, group, storage, manager };
}

test('uhm-018: EVENT_MAP registers chat_dm.deleted_for_everyone and chat_dm.deleted_for_me', () => {
  assert.equal(EVENT_MAP['chat_dm.deleted_for_everyone'], true);
  assert.equal(EVENT_MAP['chat_dm.deleted_for_me'], true);
});

test('uhm-018: chat_dm.deleted_for_everyone clears sequenced messages, call signal messages, pinned messages, and IndexedDB cache', async () => {
  const client = new ErmisChat('test-key', 'project-id', 'https://example.invalid', { browser: false });
  client.userID = 'user-b';
  client.user = { id: 'user-b', name: 'User B' };
  const storage = new IndexedDBEncryptionStorage(`dm-clear-${++seq}`);
  client.messageStorage = storage;

  const channel = client.channel('messaging', `dm-${seq}`);
  const t1 = '2026-12-03T10:00:00.000Z';
  const t2 = '2026-12-03T10:01:00.000Z';
  const t3 = '2026-12-03T10:02:00.000Z';
  const tAfter = '2026-12-03T10:05:00.000Z';

  const msgText = { id: 'm1', cid: channel.cid, type: 'regular', text: 'hello', msg_seq: 10, created_at: t1 };
  const msgCall = { id: 'm2', cid: channel.cid, type: 'signal', text: '111 call-1', created_at: t2 };
  const msgSending = { id: 'm3', cid: channel.cid, type: 'regular', text: 'draft', status: 'sending', created_at: t2 };
  const msgAfter = { id: 'm4', cid: channel.cid, type: 'regular', text: 'after', msg_seq: 11, created_at: tAfter };

  channel.state.messageSets[0].messages = [msgText, msgCall, msgSending, msgAfter];
  channel.state.pinnedMessages = [msgText];
  await storage.saveMessage({ id: 'm1', cid: channel.cid, user_id: 'user-a', text: 'hello', msg_seq: 10, created_at: t1, type: 'regular' });
  await storage.saveMessage({ id: 'm2', cid: channel.cid, user_id: 'user-a', text: '111 call-1', created_at: t2, type: 'signal' });
  await storage.saveMessage({ id: 'm4', cid: channel.cid, user_id: 'user-a', text: 'after', msg_seq: 11, created_at: tAfter, type: 'regular' });

  await channel._handleChannelEvent({
    type: 'chat_dm.deleted_for_everyone',
    cid: channel.cid,
    channel_id: channel.id,
    channel_type: 'messaging',
    created_at: t3,
    last_msg_seq_before_chat_deleted: 10,
    user: { id: 'user-a' },
  });

  const remainingIds = channel.state.latestMessages.map((m) => m.id);
  assert.deepEqual(remainingIds, ['m3', 'm4']);
  assert.equal(channel.state.pinnedMessages.length, 0);

  const stored = await storage.getMessages(channel.cid, 50);
  assert.deepEqual(stored.map((m) => m.id), ['m4']);
});

test('uhm-005: queryE2eeAttachmentMessages includes extracted local decrypted links and skips deleted messages', async () => {
  const storage = new IndexedDBEncryptionStorage(`e2ee-links-${++seq}`);
  const cid = `team:links-${seq}`;
  await storage.saveMessage({
    id: 'msg-link-1',
    cid,
    user_id: 'user-a',
    text: 'Check https://ermis.network/docs and https://example.com/page.',
    created_at: '2026-12-03T10:02:00.000Z',
    type: 'regular',
  });
  await storage.saveMessage({
    id: 'msg-deleted',
    cid,
    user_id: 'user-a',
    text: 'https://deleted.invalid/secret',
    created_at: '2026-12-03T10:03:00.000Z',
    type: 'deleted',
  });

  const manager = new EncryptionManager();
  manager.storage = storage;
  manager.e2eeClient = {
    queryE2eeAttachments: async () => ({
      attachments: [
        {
          attachment_id: 'att-1',
          message_id: 'msg-file-1',
          cid,
          created_by_user_id: 'user-a',
          created_at: '2026-12-03T10:01:00.000Z',
          updated_at: '2026-12-03T10:01:00.000Z',
          assets: [{ kind: 'original', cipher_size: 123 }],
        },
      ],
      has_more: false,
    }),
  };
  manager.client = {
    activeChannels: {
      [cid]: {
        state: {
          latestMessages: [
            {
              id: 'msg-live-link',
              cid,
              user_id: 'user-b',
              text: 'Live link https://uhm.app/chat!',
              created_at: '2026-12-03T10:04:00.000Z',
              type: 'regular',
            },
          ],
        },
      },
    },
  };

  const result = await manager.queryE2eeAttachmentMessages('team', `links-${seq}`);
  const links = result.attachments.filter((a) => a.attachment_type === 'linkPreview');
  assert.deepEqual(
    links.map((l) => l.url),
    ['https://uhm.app/chat', 'https://ermis.network/docs', 'https://example.com/page'],
  );
  assert.equal(result.attachments[result.attachments.length - 1].id, 'att-1');
});

test('uhm-020: addMembers restores E2EE Ready state immediately after settlement instead of staying pending_external_join', async () => {
  const h = await makeMlsHarness();
  const { cid, manager } = h;

  const states = [];
  const sub = manager.subscribeE2eeState(cid, (snap) => states.push(snap));

  const initial = await manager.refreshE2eeState(cid);
  assert.equal(initial.state, 'ready');

  const peerProvider = new wasm.Provider();
  const peer = new wasm.Identity(peerProvider, 'peer-member');
  manager.e2eeClient = {
    getKeyPackagesByUserIds: async () => ({
      members: [
        {
          user_id: 'peer-member',
          key_packages: [
            {
              device_id: 'peer-device',
              key_package: peer.key_package(peerProvider).to_bytes(),
            },
          ],
        },
      ],
    }),
  };
  manager.client = {
    activeChannels: {
      [cid]: {
        addMembersE2ee: async () => ({ ok: true }),
      },
    },
  };

  const res = await manager.addMembers('team', cid.slice(5), cid, ['peer-member']);
  assert.equal(res.epoch, 1);

  const finalState = manager.getE2eeState(cid);
  assert.equal(finalState?.state, 'ready', `Expected ready after addMembers, got ${JSON.stringify(finalState)}`);
  assert.ok(states.some((s) => s.state === 'ready'));

  sub.unsubscribe();
  peer.free();
  peerProvider.free();
  manager.destroy();
});

test('uhm-002: getBatchUsers refreshes stale cached user profiles and emits users.updated', async () => {
  const client = new ErmisChat('test-key', 'project-id', 'https://example.invalid', { browser: false });
  client.userID = 'me';
  client.user = { id: 'me', name: 'Me' };
  const channel = client.channel('messaging', `contact-${seq}`);
  channel.state.members = {
    me: { user_id: 'me', channel_role: 'owner', user: { id: 'me', name: 'Me' } },
    peer: { user_id: 'peer', channel_role: 'owner', user: { id: 'peer', name: 'Old Name', avatar: 'old.png' } },
  };
  client.activeChannels[channel.cid] = channel;
  client.state.updateUsers([{ id: 'peer', name: 'Old Name', avatar: 'old.png' }]);

  let usersUpdatedCount = 0;
  client.on('users.updated', () => {
    usersUpdatedCount += 1;
  });

  client.endUserApi = {
    getBatchUsers: async () => [{ id: 'peer', name: 'New Name', avatar: 'new.png' }],
  };

  await client.getBatchUsers(['peer']);
  assert.equal(client.state.users.peer.name, 'New Name');
  assert.equal(client.state.users.peer.avatar, 'new.png');
  assert.equal(channel.state.members.peer.user.name, 'New Name');
  assert.equal(channel.state.members.peer.user.avatar, 'new.png');
  assert.equal(usersUpdatedCount, 1);
});

test('invite_accepted survives multiple consecutive membership readset replacements and settles Ready', async () => {
  const errors = [];
  const client = new ErmisChat('test-key', 'project-id', 'https://example.invalid', {
    browser: false,
    logger: (level, msg, extra) => {
      if (level === 'error') errors.push({ msg, extra });
    },
  });
  client.userID = 'me';
  client.user = { id: 'me', name: 'Me' };
  const channel = client.channel('team', `invite-churn-${seq}`);
  channel.data = { mls_enabled: true, type: 'team', id: channel.id, cid: channel.cid, members: [] };
  channel.state.membership = { user_id: 'me', channel_role: 'pending', created_at: '2026-12-04T00:00:00Z' };
  channel.state.members = { me: channel.state.membership };
  client.activeChannels[channel.cid] = channel;

  let attempts = 0;
  let owned = false;
  let doneResolve;
  const done = new Promise((r) => { doneResolve = r; });

  client.encryptionManager = {
    initialized: true,
    ownsE2eeGroup: () => owned,
    isRecoveryVaultUnlocked: () => false,
    ensureChannelReady: async () => {
      attempts += 1;
      if (attempts <= 3) {
        // Simulate concurrent channel.query / _updateMemberWatcherReferences replacing self membership.
        channel.state.membership = { user_id: 'me', channel_role: 'member', created_at: '2026-12-04T00:00:00Z', updated_at: `t${attempts}` };
        channel.state.members.me = channel.state.membership;
        throw Object.assign(new Error('[Encryption] recovery_scope_changed'), { code: 'recovery_scope_changed' });
      }
      owned = true;
      doneResolve();
      return { cid: channel.cid, status: 'ready' };
    },
  };

  await channel._handleChannelEvent({
    type: 'notification.invite_accepted',
    cid: channel.cid,
    mls_enabled: true,
    member: { user_id: 'me', user: client.user, channel_role: 'member', created_at: '2026-12-04T00:00:00Z' },
  });

  await Promise.race([
    done,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out waiting for invite_accepted retry (attempts=${attempts})`)), 2500)),
  ]);
  assert.equal(attempts, 4);
  assert.equal(owned, true);
  assert.deepEqual(
    errors.filter((e) => String(e.msg).includes('[Encryption Event]')),
    [],
  );
});

test('_drainForegroundReadiness isolates per-channel membership recovery_scope_changed while propagating session retirement', async () => {
  const h = await makeMlsHarness();
  const { cid, manager } = h;
  const cid2 = `${cid}-second`;

  const p1 = manager._queueForegroundReadiness(cid);
  const p2 = manager._queueForegroundReadiness(cid2);
  let called = [];
  manager.ensureChannelReady = async (_type, _id, targetCid) => {
    called.push(targetCid);
    if (targetCid === cid) {
      throw Object.assign(new Error('[Encryption] recovery_scope_changed'), { code: 'recovery_scope_changed' });
    }
    return { cid: targetCid, status: 'ready' };
  };

  const settled = await manager._drainForegroundReadiness(2);
  assert.deepEqual(called, [cid, cid2]);
  await assert.rejects(p1, (e) => e?.code === 'recovery_scope_changed');
  assert.deepEqual(await p2, { cid: cid2, status: 'ready' });
  assert.equal(settled.length, 1);
  assert.equal(settled[0].cid, cid2);

  // When the session/manager scope itself retires, _drainForegroundReadiness MUST re-throw.
  const p3 = manager._queueForegroundReadiness(cid);
  manager.ensureChannelReady = async () => {
    manager.userId = 'switched-user';
    throw Object.assign(new Error('[Encryption] recovery_scope_changed'), { code: 'recovery_scope_changed' });
  };
  await assert.rejects(manager._drainForegroundReadiness(2), (e) => e?.code === 'recovery_scope_changed');
  await assert.rejects(p3, (e) => e?.code === 'recovery_scope_changed');

  manager.destroy();
});

test('uhm-021 (Option B2): createE2eeChannel & addMembers support partial-KP and zero-KP recipients for deferred External Join', async () => {
  const h = await makeMlsHarness();
  const { cid, manager, storage } = h;
  const bobProvider = new wasm.Provider();
  const bobIdentity = new wasm.Identity(bobProvider, 'bob');
  const bobKpBytes = bobIdentity.key_package(bobProvider).to_bytes();

  try {
    // Case 1: Mixed recipients (bob has KP, alice & carol have 0 KPs) -> creates real Welcome without throwing
    manager.e2eeClient = {
      getKeyPackagesByUserIds: async () => ({
        members: [
          { user_id: 'alice', key_packages: [] },
          { user_id: 'bob', key_packages: [{ device_id: 'b-1', key_package: bobKpBytes }] },
          { user_id: 'carol', key_packages: [] },
        ],
      }),
    };
    const mixedCid = `team:proj:uhm021-mixed-${++seq}`;
    const mixedBundle = await manager.createE2eeChannel('team', mixedCid.slice(5), mixedCid, [
      manager.userId,
      'alice',
      'bob',
      'carol',
    ]);
    assert.ok(mixedBundle.welcome instanceof Uint8Array && mixedBundle.welcome.length > 0, 'mixed KP create should produce non-empty Welcome');
    assert.ok(mixedBundle.ratchet_tree instanceof Uint8Array && mixedBundle.ratchet_tree.length > 0);
    assert.ok(mixedBundle.group_info instanceof Uint8Array && mixedBundle.group_info.length > 0);
    assert.equal(mixedBundle.epoch, 0);

    // Case 2: All recipients have 0 KPs -> creates solo epoch-0 bootstrap with empty welcome + valid GroupInfo for External Join
    manager.e2eeClient = {
      getKeyPackagesByUserIds: async () => ({
        members: [
          { user_id: '0x2ee2180fdbe0bd0c7b3c6f5a6cc6cb0889c5e2e7', key_packages: [] },
        ],
      }),
    };
    const soloCid = `team:proj:uhm021-solo-${++seq}`;
    const soloBundle = await manager.createE2eeChannel('team', soloCid.slice(5), soloCid, [
      manager.userId,
      '0x2ee2180fdbe0bd0c7b3c6f5a6cc6cb0889c5e2e7',
    ]);
    assert.ok(soloBundle.welcome instanceof Uint8Array && soloBundle.welcome.length === 0, 'all-0-KP solo create should emit empty welcome');
    assert.ok(soloBundle.ratchet_tree instanceof Uint8Array && soloBundle.ratchet_tree.length > 0);
    assert.ok(soloBundle.group_info instanceof Uint8Array && soloBundle.group_info.length > 0);
    assert.equal(soloBundle.epoch, 0);

    // Case 3: addMembers to an existing E2EE group when target has 0 KPs -> calls channel.addMembers (membership invite) without throwing
    const addedPlainMembers = [];
    let addMembersE2eeCalls = 0;
    manager.client = {
      activeChannels: {
        [cid]: {
          addMembers: async (ids) => {
            addedPlainMembers.push(...ids);
            return { ok: true };
          },
          addMembersE2ee: async () => {
            addMembersE2eeCalls += 1;
            return { ok: true };
          },
        },
      },
    };
    const addRes = await manager.addMembers('team', cid.slice(5), cid, ['0x2ee2180fdbe0bd0c7b3c6f5a6cc6cb0889c5e2e7']);
    assert.equal(addRes.deferred_external_join, true);
    assert.equal(addRes.epoch, 0);
    assert.deepEqual(addedPlainMembers, ['0x2ee2180fdbe0bd0c7b3c6f5a6cc6cb0889c5e2e7']);
    assert.equal(addMembersE2eeCalls, 0);
  } finally {
    bobIdentity.free();
    bobProvider.free();
    manager.destroy();
    await storage.close();
  }
});

async function makeOfflineReconnectMlsChannelHarness() {
  const h = await makeMlsHarness();
  const { cid, user, provider, identity, group, storage, manager } = h;
  const peerProvider = new wasm.Provider();
  const peerIdentity = new wasm.Identity(peerProvider, 'peer-member');
  const addOut = group.add_members(provider, identity, [peerIdentity.key_package_typed(peerProvider)]);
  group.merge_pending_commit(provider);
  group.save_state(provider);
  const peerGroup = wasm.Group.join(peerProvider, addOut.welcome, group.export_ratchet_tree());
  const currentEpoch = Number(group.epoch());
  manager._groupGenerations.set(cid, {
    cid,
    group_generation: 0,
    group_id: null,
    status: 'active',
    current_epoch: currentEpoch,
    updated_at: Date.now(),
  });
  await manager._writeMlsMutation(cid, null);

  const client = new ErmisChat('test-key', 'project-id', 'https://example.invalid', { browser: false });
  client.userID = user;
  client.user = { id: user, name: 'Sender A' };
  client.deviceId = 'device-1';
  client.encryptionManager = manager;
  manager.client = client;
  let online = true;
  client.wsConnection = {
    get isHealthy() { return online; },
  };

  const originalNavigator = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { get onLine() { return online; } },
  });

  const calls = [];
  const serverAccepted = new Map();
  let msgSeq = 1;
  manager.e2eeClient = {
    getMlsGenerationState: async () => ({
      group_generation: 0,
      group_id: null,
      current_epoch: currentEpoch,
    }),
    sendMessage: async (_type, _id, body, options = {}) => {
      const messageData = body.message;
      const reconcileOnly = Boolean(options?.reconcileOnly);
      calls.push({ id: messageData.id, reconcileOnly, online });
      if (!online) {
        throw Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });
      }
      if (reconcileOnly) {
        if (serverAccepted.has(messageData.id)) {
          return { message: serverAccepted.get(messageData.id) };
        }
        throw Object.assign(new Error('Message delivery unknown'), {
          response: { status: 503, data: { code: 999, message: 'Message delivery unknown' } },
        });
      }
      if (!serverAccepted.has(messageData.id)) {
        const resp = {
          id: messageData.id,
          cid,
          device_id: 'device-1',
          type: 'regular',
          content_type: 'mls',
          text: '',
          mls_ciphertext: messageData.mls_ciphertext,
          mls_epoch: messageData.mls_epoch,
          group_generation: messageData.group_generation || 0,
          e2ee_group_id: messageData.e2ee_group_id,
          user: client.user,
          msg_seq: msgSeq,
          last_event_seq: msgSeq,
          created_at: new Date().toISOString(),
        };
        msgSeq += 1;
        serverAccepted.set(messageData.id, resp);
      }
      return { message: serverAccepted.get(messageData.id) };
    },
  };

  const channel = client.channel('team', cid.slice(5));
  channel.data = { cid, type: 'team', id: cid.slice(5), mls_enabled: true };
  channel.initialized = true;
  client.activeChannels[cid] = channel;

  const decryptCiphertext = (ct) => {
    const dec = peerGroup.process_application_message(peerProvider, ct, undefined);
    return JSON.parse(new TextDecoder().decode(dec.content));
  };

  return {
    cid,
    client,
    channel,
    manager,
    storage,
    peerGroup,
    peerProvider,
    peerIdentity,
    calls,
    serverAccepted,
    setOnline(value) { online = value; },
    decryptCiphertext,
    async cleanup() {
      if (originalNavigator === undefined) delete globalThis.navigator;
      else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator });
      peerIdentity.free();
      peerGroup.free();
      peerProvider.free();
      manager.destroy();
      await storage.close();
    },
  };
}

test('uhm-022: offline E2EE group sends stay undispatched, auto-send via POST /message on reconnect, and allow new online sends', async () => {
  const h = await makeOfflineReconnectMlsChannelHarness();
  try {
    h.setOnline(false);
    const offlineIds = ['uhm022-off-1', 'uhm022-off-2', 'uhm022-off-3'];
    for (let i = 0; i < offlineIds.length; i++) {
      await assert.rejects(
        h.channel.sendMessage({ id: offlineIds[i], text: `offline-${i + 1}` }),
        (err) => err?.code === 'ERR_NETWORK' || err?.isOffline === true,
      );
      const pending = await h.storage.loadPendingE2eeSend(offlineIds[i]);
      assert.ok(pending, `pending send record must exist for ${offlineIds[i]}`);
      assert.equal(Boolean(pending.application_http_started), false, 'offline send must not mark application_http_started=true');
      const uiMsg = h.channel.state.findMessage(offlineIds[i]);
      assert.equal(uiMsg?.status, 'failed_offline');
    }

    // Reconnect and trigger the client's connection.recovered offline retry handler.
    h.setOnline(true);
    h.client.dispatchEvent({ type: 'connection.changed', online: true });
    h.client.dispatchEvent({ type: 'connection.recovered' });

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (offlineIds.every((id) => h.channel.state.findMessage(id)?.status === 'received')) {
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    // Send 3 brand-new messages after coming back online.
    const onlineIds = ['uhm022-on-1', 'uhm022-on-2', 'uhm022-on-3'];
    for (let i = 0; i < onlineIds.length; i++) {
      const res = await h.channel.sendMessage({ id: onlineIds[i], text: `online-${i + 1}` });
      assert.equal(res?.message?.id, onlineIds[i]);
    }

    const allIds = [...offlineIds, ...onlineIds];
    assert.equal(h.calls.filter((c) => c.reconcileOnly).length, 0, 'offline sends must never be trapped on /message/reconcile');
    assert.equal(h.serverAccepted.size, 6);
    for (let i = 0; i < allIds.length; i++) {
      const id = allIds[i];
      const uiMsg = h.channel.state.findMessage(id);
      assert.equal(uiMsg?.status, 'received', `expected ${id} received, got ${uiMsg?.status}`);
      const expectedText = i < 3 ? `offline-${i + 1}` : `online-${i - 2}`;
      const plain = h.decryptCiphertext(h.serverAccepted.get(id).mls_ciphertext);
      assert.equal(plain.text, expectedText);
    }
  } finally {
    await h.cleanup();
  }
});

test('uhm-022: new online E2EE send before connection.recovered settles sealed offline predecessor via POST /message and clears UI failure', async () => {
  const h = await makeOfflineReconnectMlsChannelHarness();
  try {
    h.setOnline(false);
    await assert.rejects(
      h.channel.sendMessage({ id: 'uhm022-pre-1', text: 'offline-before-new' }),
      (err) => err?.code === 'ERR_NETWORK' || err?.isOffline === true,
    );
    assert.equal(h.channel.state.findMessage('uhm022-pre-1')?.status, 'failed_offline');

    // Come back online WITHOUT firing connection.recovered and send a brand-new message immediately.
    h.setOnline(true);
    const res = await h.channel.sendMessage({ id: 'uhm022-new-1', text: 'online-after-offline' });
    assert.equal(res?.message?.id, 'uhm022-new-1');

    assert.equal(h.calls.filter((c) => c.reconcileOnly).length, 0);
    assert.equal(h.channel.state.findMessage('uhm022-pre-1')?.status, 'received');
    assert.equal(h.channel.state.findMessage('uhm022-new-1')?.status, 'received');
    assert.equal(h.decryptCiphertext(h.serverAccepted.get('uhm022-pre-1').mls_ciphertext).text, 'offline-before-new');
    assert.equal(h.decryptCiphertext(h.serverAccepted.get('uhm022-new-1').mls_ciphertext).text, 'online-after-offline');
  } finally {
    await h.cleanup();
  }
});

test('uhm-022: concurrent membership read-set churn during reconnect retry does not strand offline E2EE send on recovery_scope_changed', async () => {
  const h = await makeOfflineReconnectMlsChannelHarness();
  try {
    h.setOnline(false);
    const offlineIds = ['uhm022-churn-off-1', 'uhm022-churn-off-2', 'uhm022-churn-off-3'];
    for (let i = 0; i < offlineIds.length; i++) {
      await assert.rejects(
        h.channel.sendMessage({ id: offlineIds[i], text: `churn-offline-${i + 1}` }),
        (err) => err?.code === 'ERR_NETWORK' || err?.isOffline === true,
      );
    }

    // Simulate benign reconnect read-set churn (e.g. user.presence.changed / channel.query)
    // replacing channel.state.membership and members[userId] while OFF-2 prepares its send.
    let injectedChurn = false;
    const origLoadReadyBase = h.storage.loadMlsReadyBase.bind(h.storage);
    h.storage.loadMlsReadyBase = async (...args) => {
      const res = await origLoadReadyBase(...args);
      if (!injectedChurn) {
        injectedChurn = true;
        const userId = h.client.userID;
        h.channel.state.membership = {
          ...(h.channel.state.membership || {}),
          user_id: userId,
          channel_role: 'member',
          updated_at: new Date().toISOString(),
        };
        h.channel.state.members[userId] = {
          ...(h.channel.state.members[userId] || {}),
          user_id: userId,
          channel_role: 'member',
          user: { id: userId, online: true, last_active: new Date().toISOString() },
        };
      }
      return res;
    };

    h.setOnline(true);
    h.client.dispatchEvent({ type: 'connection.changed', online: true });
    h.client.dispatchEvent({ type: 'connection.recovered' });

    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (offlineIds.every((id) => h.channel.state.findMessage(id)?.status === 'received')) {
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    assert.equal(injectedChurn, true, 'expected loadMlsReadyBase churn to be exercised');
    for (let i = 0; i < offlineIds.length; i++) {
      const id = offlineIds[i];
      assert.equal(h.channel.state.findMessage(id)?.status, 'received', `expected ${id} received after read-set churn`);
      assert.equal(h.decryptCiphertext(h.serverAccepted.get(id).mls_ciphertext).text, `churn-offline-${i + 1}`);
    }
    assert.equal(h.calls.filter((c) => c.reconcileOnly).length, 0);
  } finally {
    await h.cleanup();
  }
});

test('uhm-022: real membership removal during _prepareApplicationSend still fails closed with recovery_scope_changed', async () => {
  const h = await makeOfflineReconnectMlsChannelHarness();
  try {
    const origLoadReadyBase = h.storage.loadMlsReadyBase.bind(h.storage);
    h.storage.loadMlsReadyBase = async (...args) => {
      const res = await origLoadReadyBase(...args);
      const userId = h.client.userID;
      h.channel.state.membership = undefined;
      delete h.channel.state.members[userId];
      return res;
    };

    await assert.rejects(
      h.channel.sendMessage({ id: 'uhm022-removed-1', text: 'must-fail-closed' }),
      (err) => err?.code === 'recovery_scope_changed',
    );
    assert.equal(h.serverAccepted.size, 0);
  } finally {
    await h.cleanup();
  }
});

test('uhm-024: deleting local-only failed standard attachment message removes it locally without HTTP DELETE', async () => {
  const client = new ErmisChat('test-key', 'project-id', 'https://example.invalid', { browser: false });
  client.userID = 'user-a';
  client.user = { id: 'user-a', name: 'User A' };
  const storage = new IndexedDBEncryptionStorage(`uhm024-std-${++seq}`);
  client.messageStorage = storage;

  let deleteHttpCalls = 0;
  client.delete = async () => {
    deleteHttpCalls += 1;
    throw Object.assign(new Error('404 Not Found'), { response: { status: 404 } });
  };

  let persistedDeletedId = null;
  client.standardAttachmentUploadStorage = {
    delete: async (id) => {
      persistedDeletedId = id;
    },
  };

  const channel = client.channel('team', `uhm024-${seq}`);
  const failedMsg = {
    id: 'msg-programdata-err-1',
    cid: channel.cid,
    type: 'regular',
    text: '',
    status: 'error',
    created_at: new Date().toISOString(),
    user: client.user,
    user_id: client.userID,
    attachments: [{ id: 'a1', title: 'system.dat', upload_status: 'failed', local_object_url: 'blob:test-1' }],
  };
  channel.state.addMessageSorted(failedMsg);
  await storage.saveMessage({ ...failedMsg, status: 'received' });

  const deletedEvents = [];
  channel.on('message.deleted', (ev) => deletedEvents.push(ev));

  await channel.deleteMessage(failedMsg.id);
  assert.equal(deleteHttpCalls, 0, 'local-only failed message must never hit DELETE /messages');
  assert.equal(channel.state.findMessage(failedMsg.id), undefined);
  assert.equal(persistedDeletedId, failedMsg.id);
  assert.equal(await storage.loadMessage(failedMsg.id), null);
  assert.equal(deletedEvents.length, 1);
  assert.equal(deletedEvents[0].message_id, failedMsg.id);
  assert.equal(deletedEvents[0].hard_delete, true);
  await storage.close();
});

test('uhm-024: deleting failed E2EE message preserves outcome_unknown durable record and falls through to server DELETE if already sent', async () => {
  const h = await makeOfflineReconnectMlsChannelHarness();
  try {
    let deleteHttpCalls = 0;
    h.client.delete = async () => {
      deleteHttpCalls += 1;
      return { duration: '1ms', message: { id: 'msg-already-sent' } };
    };

    // Case 1: outcome_unknown (sealed ciphertext present in PendingE2eeSend) -> cancel preserves durable record, no HTTP DELETE
    const unknownId = 'msg-e2ee-unknown-1';
    await h.storage.savePendingE2eeSend({
      message_id: unknownId,
      cid: h.cid,
      e2ee_group_id: h.cid,
      channel_type: 'team',
      channel_id: h.cid.slice(5),
      operation_kind: 'send',
      text: 'uncertain',
      mls_ciphertext: new Uint8Array([1, 2, 3]),
      application_http_started: true,
      retry_count: 1,
      status: 'failed_retryable',
      created_at: Date.now(),
      updated_at: Date.now(),
    });
    h.channel.state.addMessageSorted({
      id: unknownId,
      cid: h.cid,
      type: 'regular',
      text: 'uncertain',
      status: 'failed_offline',
      created_at: new Date().toISOString(),
      user: h.client.user,
      user_id: h.client.userID,
    });

    await h.channel.deleteMessageForMe(unknownId);
    assert.equal(deleteHttpCalls, 0);
    assert.equal(h.channel.state.findMessage(unknownId), undefined);
    const canceledRecord = await h.storage.loadPendingE2eeSend(unknownId);
    assert.ok(canceledRecord, 'outcome_unknown durable record must be preserved as canceled');
    assert.equal(canceledRecord.status, 'canceled');
    assert.equal(canceledRecord.last_error, 'acceptance_unknown_after_cancel');

    // Case 2: pending record already marked 'sent' -> must use server DELETE
    const sentId = 'msg-already-sent';
    await h.storage.savePendingE2eeSend({
      message_id: sentId,
      cid: h.cid,
      e2ee_group_id: h.cid,
      channel_type: 'team',
      channel_id: h.cid.slice(5),
      operation_kind: 'send',
      text: 'actually sent',
      mls_ciphertext: new Uint8Array([4, 5, 6]),
      application_http_started: true,
      retry_count: 0,
      status: 'sent',
      created_at: Date.now(),
      updated_at: Date.now(),
    });
    h.channel.state.addMessageSorted({
      id: sentId,
      cid: h.cid,
      type: 'regular',
      text: 'actually sent',
      status: 'error',
      created_at: new Date().toISOString(),
      user: h.client.user,
      user_id: h.client.userID,
    });

    await h.channel.deleteMessage(sentId);
    assert.equal(deleteHttpCalls, 1, 'confirmed-sent E2EE message must call server DELETE');
  } finally {
    await h.cleanup();
  }
});

test('uhm-005: queryE2eeAttachmentMessages extracts www. links, ignores failed messages, and falls back to local links on server error', async () => {
  const storage = new IndexedDBEncryptionStorage(`e2ee-links-www-${++seq}`);
  const cid = `team:links-www-${seq}`;
  await storage.saveMessage({
    id: 'msg-www-1',
    cid,
    user_id: 'user-a',
    text: 'Visit www.ermis.network/pricing and https://uhm.chat/docs.',
    created_at: '2026-12-03T10:02:00.000Z',
    type: 'regular',
  });

  const manager = new EncryptionManager();
  manager.storage = storage;
  manager.e2eeClient = {
    queryE2eeAttachments: async () => {
      throw new Error('temporary network outage');
    },
  };
  manager.client = {
    activeChannels: {
      [cid]: {
        state: {
          latestMessages: [
            {
              id: 'msg-failed-link',
              cid,
              user_id: 'user-a',
              text: 'https://failed.invalid/never-sent',
              status: 'error',
              created_at: '2026-12-03T10:05:00.000Z',
              type: 'regular',
            },
          ],
        },
      },
    },
  };

  const result = await manager.queryE2eeAttachmentMessages('team', `links-www-${seq}`);
  const links = result.attachments.filter((a) => a.attachment_type === 'linkPreview');
  assert.deepEqual(
    links.map((l) => l.url),
    ['https://www.ermis.network/pricing', 'https://uhm.chat/docs'],
  );

  // Live edited or live deleted message in activeChannel overrides stale IndexedDB text
  manager.client.activeChannels[cid].state.latestMessages.push({
    id: 'msg-www-1',
    cid,
    user_id: 'user-a',
    text: 'Edited to https://updated.ermis.network/new-link',
    created_at: '2026-12-03T10:02:00.000Z',
    type: 'regular',
  });
  const afterEdit = await manager.queryE2eeAttachmentMessages('team', `links-www-${seq}`);
  assert.deepEqual(
    afterEdit.attachments.filter((a) => a.attachment_type === 'linkPreview').map((l) => l.url),
    ['https://updated.ermis.network/new-link'],
  );

  manager.client.activeChannels[cid].state.latestMessages[1] = {
    id: 'msg-www-1',
    cid,
    user_id: 'user-a',
    text: '',
    type: 'deleted',
    deleted_at: '2026-12-03T10:06:00.000Z',
  };
  const afterDelete = await manager.queryE2eeAttachmentMessages('team', `links-www-${seq}`);
  assert.deepEqual(
    afterDelete.attachments.filter((a) => a.attachment_type === 'linkPreview'),
    [],
  );
  await storage.close();
});

test('uhm-020: stale settled pending_external_join and dropped hot-ready swap recover to ready via subscribed revalidation', async () => {
  const h = await makeMlsHarness();
  const { cid, manager, storage } = h;
  try {
    const snapshots = [];
    const sub = manager.subscribeE2eeState(cid, (s) => snapshots.push(s));
    const initial = await manager.refreshE2eeState(cid);
    assert.equal(initial.state, 'ready');

    // Simulate settled mutation whose snapshot stayed pending_external_join after _refreshE2eeStateAfterMutation deferred
    manager._publishCommonState(manager._commonSnapshot(cid, 'pending_external_join', 'mls_mutation_outcome_pending'));
    assert.equal(manager.getE2eeState(cid)?.state, 'pending_external_join');

    manager._queueSubscribedReadyRevalidation(cid);
    manager._wakeSubscribedReadyRevalidation();

    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && manager.getE2eeState(cid)?.state !== 'ready') {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(
      manager.getE2eeState(cid)?.state,
      'ready',
      `expected subscribed revalidation to clear stale pending_external_join, got ${JSON.stringify(manager.getE2eeState(cid))}`,
    );

    // Simulate hot-ready deferral while channel ready lock is held — preserves original owner and recovers once lock releases
    manager._publishCommonState(manager._commonSnapshot(cid, 'repairing', 'local_checkpoint_pending'));
    const owned = manager._captureReadyReproofOwner(cid);
    let releaseLock;
    manager._channelReadyLocks.set(cid, new Promise((r) => { releaseLock = r; }));
    manager._retiredHotReady.set(cid, owned);
    manager._hotReadyScopes = [cid];
    await manager._reproveHotReady({ assertCurrent: () => {}, provider: manager._activeProvider });
    manager._channelReadyLocks.delete(cid);
    releaseLock();

    const deadline2 = Date.now() + 3000;
    while (Date.now() < deadline2 && manager.getE2eeState(cid)?.state !== 'ready') {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(
      manager.getE2eeState(cid)?.state,
      'ready',
      `expected deferred hot-ready fallback with original owner to restore ready, got ${JSON.stringify(manager.getE2eeState(cid))}`,
    );

    sub.unsubscribe();
  } finally {
    manager.destroy();
    await storage.close();
  }
});

test('uhm-023: blocked user state respects directionality, suppresses group unread/links/search, and preserves MLS decrypt + unblock restoration', async () => {
  const client = new ErmisChat('test-key', 'project-id', 'https://example.invalid', { browser: false });
  client.userID = 'user-a';
  client.user = { id: 'user-a', name: 'User A' };
  client.projectId = 'proj-1';

  // Directional check on /contacts/list:
  // - (user-a -> user-b, blocked): user-a blocked user-b => isUserBlocked('user-b') === true
  // - (user-c -> user-a, blocked): user-c blocked user-a => isUserBlocked('user-c') === false
  client.post = async (url) => {
    if (String(url).endsWith('/contacts/list')) {
      return {
        project_id_user_ids: {
          'proj-1': [
            { user_id: 'user-a', other_id: 'user-b', relation_status: 'blocked' },
            { user_id: 'user-c', other_id: 'user-a', relation_status: 'blocked' },
            { user_id: 'user-a', other_id: 'user-d', relation_status: 'normal' },
          ],
        },
      };
    }
    return {};
  };

  const blockedUpdates = [];
  client.on('contacts.blocked_updated', (ev) => blockedUpdates.push(ev));

  await client.refreshBlockedUsers();
  assert.equal(client.isUserBlocked('user-b'), true);
  assert.equal(client.isUserBlocked('user-c'), false, 'being blocked by user-c must not mark user-c as blocked by self');
  assert.equal(client.isUserBlocked('user-d'), false);
  assert.equal(blockedUpdates.length, 1);

  // Group channel: incoming message from blocked user-b must NOT increment unreadCount
  const groupChannel = client.channel('team', `uhm023-grp-${++seq}`);
  groupChannel.data = { cid: groupChannel.cid, type: 'team', id: groupChannel.id, mls_enabled: true };
  client.activeChannels[groupChannel.cid] = groupChannel;

  await groupChannel._handleChannelEvent({
    type: 'message.new',
    cid: groupChannel.cid,
    user: { id: 'user-b', name: 'User B' },
    message: {
      id: 'msg-blocked-1',
      cid: groupChannel.cid,
      type: 'regular',
      text: 'https://blocked.example/secret hello from B',
      user: { id: 'user-b', name: 'User B' },
      user_id: 'user-b',
      created_at: '2026-12-17T10:00:00.000Z',
    },
  });
  assert.equal(groupChannel.state.unreadCount, 0, 'blocked sender message must not increment unread count');
  assert.equal(
    groupChannel._countMessageAsUnread({ id: 'm-b', user: { id: 'user-b' }, type: 'regular' }),
    false,
  );
  assert.equal(
    groupChannel._countMessageAsUnread({ id: 'm-d', user: { id: 'user-d' }, type: 'regular' }),
    true,
  );

  // E2EE local links extraction must skip blocked user-b while blocked, then include after unblock
  const storage = new IndexedDBEncryptionStorage(`uhm023-links-${seq}`);
  await storage.saveMessage({
    id: 'msg-blocked-link',
    cid: groupChannel.cid,
    user_id: 'user-b',
    text: 'Check https://from-b.example/link',
    created_at: '2026-12-17T10:01:00.000Z',
    type: 'regular',
  });
  await storage.saveMessage({
    id: 'msg-normal-link',
    cid: groupChannel.cid,
    user_id: 'user-d',
    text: 'Check https://from-d.example/link',
    created_at: '2026-12-17T10:00:30.000Z',
    type: 'regular',
  });
  const mgr = new EncryptionManager();
  mgr.storage = storage;
  mgr.client = client;
  mgr.e2eeClient = {
    queryE2eeAttachments: async () => ({ attachments: [], has_more: false }),
  };

  const linksWhileBlocked = (await mgr.queryE2eeAttachmentMessages('team', groupChannel.id))
    .attachments.filter((a) => a.attachment_type === 'linkPreview')
    .map((a) => a.url);
  assert.deepEqual(linksWhileBlocked, ['https://from-d.example/link']);

  // Unblock via DM member.unblocked event -> restores visibility (consistent with DM uhm-007)
  const dm = client.channel('messaging', `dm-ab-${seq}`);
  dm.state.members = {
    'user-a': { user_id: 'user-a', channel_role: 'owner', blocked: true },
    'user-b': { user_id: 'user-b', channel_role: 'owner', blocked: false },
  };
  client.activeChannels[dm.cid] = dm;
  client._handleClientEvent({
    type: 'member.unblocked',
    cid: dm.cid,
    channel_type: 'messaging',
    member: { user_id: 'user-a', blocked: false },
    user: { id: 'user-a' },
  });
  assert.equal(client.isUserBlocked('user-b'), false);

  const linksAfterUnblock = (await mgr.queryE2eeAttachmentMessages('team', groupChannel.id))
    .attachments.filter((a) => a.attachment_type === 'linkPreview')
    .map((a) => a.url);
  assert.ok(linksAfterUnblock.includes('https://from-b.example/link'));
  assert.ok(linksAfterUnblock.includes('https://from-d.example/link'));

  await storage.close();
});

test('uhm-020: realtime message.new at epoch N+1 waits on in-flight processCommit and decrypts immediately without F5', async () => {
  const h = await makeOfflineReconnectMlsChannelHarness();
  try {
    // Peer creates an epoch-advancing commit (self_update) and immediately sends an application message at the new epoch.
    const commitBundle = h.peerGroup.self_update(h.peerProvider, h.peerIdentity);
    h.peerGroup.merge_pending_commit(h.peerProvider);
    h.peerGroup.save_state(h.peerProvider);
    const nextEpoch = Number(h.peerGroup.epoch());
    const plaintext = JSON.stringify({ text: 'after-reinvite-realtime-msg', attachments: [] });
    const ctBytes = h.peerGroup.create_message(h.peerProvider, h.peerIdentity, new TextEncoder().encode(plaintext));

    // Hold processCommit mid-flight so the realtime application message arrives before commit finishes.
    let releaseCommit;
    const commitGate = new Promise((r) => { releaseCommit = r; });
    const origProcessCommitLeased = h.manager._processCommitLeased.bind(h.manager);
    let commitEntered;
    const commitStarted = new Promise((r) => { commitEntered = r; });
    h.manager._processCommitLeased = async (...args) => {
      commitEntered();
      await commitGate;
      return origProcessCommitLeased(...args);
    };

    const { sha256Hex } = require('../dist/index.cjs');
    const eventId = '00000000-0000-4000-8000-000000000099';
    const acceptanceContext = {
      version: 1,
      event_id: eventId,
      cid: h.cid,
      group_generation: 0,
      epoch: nextEpoch,
      accepted_at: Math.floor(Date.now() / 1000),
      payload_sha256: sha256Hex(commitBundle.commit),
      provenance: 'bellboy_transition_v1',
    };
    const acceptanceEnvelope = {
      event_id: eventId,
      cid: h.cid,
      group_generation: 0,
      epoch: nextEpoch,
    };

    const commitPromise = h.manager.processCommit(h.cid, commitBundle.commit, nextEpoch, 'peer-member', {
      acceptanceContext,
      acceptanceEnvelope,
    });
    await commitStarted;

    const incomingMsg = {
      id: 'uhm020-post-commit-msg-1',
      cid: h.cid,
      type: 'regular',
      text: '',
      mls_epoch: nextEpoch,
      mls_ciphertext: ctBytes,
      user: { id: 'peer-member', name: 'Peer' },
      user_id: 'peer-member',
      created_at: new Date().toISOString(),
    };
    const decryptPromise = h.manager._processE2eeMessageInternal(h.cid, incomingMsg);
    releaseCommit();

    await commitPromise;
    const decrypted = await decryptPromise;
    assert.ok(decrypted, 'message arriving during in-flight commit must decrypt without F5');
    assert.equal(decrypted.text, 'after-reinvite-realtime-msg');
  } finally {
    await h.cleanup();
  }
});

test('uhm-025: stale WASM artifact_sha256 and deferred/upgrade discovery work rows upgrade cleanly and execute HTTP discovery', async () => {
  const h = await makeMlsHarness();
  const { cid, user, manager, storage } = h;
  try {
    const wasmBytes = fs.readFileSync(
      new URL('../src/encryption/wasm/openmls_wasm_bg.wasm', import.meta.url),
    );
    const { sha256Hex } = require('../dist/index.cjs');
    const currentArtifact = sha256Hex(wasmBytes);
    const oldDeployArtifact = '1'.repeat(64);
    assert.notEqual(oldDeployArtifact, currentArtifact);
    manager._wasmArtifactSha256 = currentArtifact;
    manager.client = {
      activeChannels: {
        [cid]: {
          data: { mls_enabled: true },
          state: { members: { [user]: { user_id: user, created_at: '2026-12-01T00:00:00Z' } } },
        },
      },
      dispatchEvent: () => {},
    };

    let discoverCalls = 0;
    manager.e2eeClient = {
      discoverMlsRecovery: async (cids) => {
        discoverCalls += 1;
        return {
          protocol_version: 1,
          capability: { protocol_version: 1 },
          states: Object.fromEntries(
            cids.map((c) => [
              c,
              {
                result: 'state',
                generation: {
                  group_generation: 0,
                  group_id: null,
                  current_epoch: 0,
                  membership_version: '1',
                  state: 'ready',
                  reason: 'ok',
                  retryable: false,
                },
                group_info_refresh: null,
              },
            ]),
          ),
        };
      },
    };

    // Seed an idle persisted discovery row from an older Web build (different artifact_sha256)
    // that had also been poisoned into disposition='deferred', reason='upgrade'.
    const coordinator = manager._getRecoveryDiscoveryCoordinator();
    coordinator.arm = () => {};
    const guard = coordinator.context.captureOwner([cid]);
    const oldRow = {
      version: 1,
      user_id: user,
      device_id: 'device-1',
      cid,
      job_id: crypto.randomUUID(),
      signing_identity_sha256: sha256Hex(manager.identity.signature_public_key()),
      artifact_sha256: oldDeployArtifact,
      hint: null,
      retry_at: Date.now() - 10_000,
      attempts: 3,
      lease_id: null,
      disposition: 'deferred',
      reason: 'upgrade',
    };
    await storage.saveRecoveryDiscoveryWork(
      user,
      'device-1',
      [{ cid, expected: null, next: oldRow }],
      guard.owner,
      guard.assertOwner,
    );

    const result = await coordinator.request([cid]);
    assert.equal(discoverCalls, 1, 'upgraded Web build must execute HTTP discovery instead of silently failing');
    assert.equal(result.states[cid]?.result, 'state');
    const saved = (await storage.loadRecoveryDiscoveryWork('device-1', [cid]))[cid];
    assert.equal(saved.artifact_sha256, currentArtifact);
    assert.equal(saved.disposition, 'settled');
    coordinator.stop();
  } finally {
    manager.destroy();
    await storage.close();
  }
});

test('uhm-023: hydrated group unread count subtracts blocked messages, survives block/unblock/markRead, and filters E2EE projections & search', async () => {
  const client = new ErmisChat('test-key', 'project-id', 'https://example.invalid', { browser: false });
  client.userID = 'user-a';
  client.user = { id: 'user-a', name: 'Alice' };
  client.projectId = 'proj-1';
  client.post = async (url) => {
    if (String(url).endsWith('/contacts/list')) {
      return {
        project_id_user_ids: {
          'proj-1': [
            { user_id: 'user-a', other_id: 'user-b', relation_status: 'blocked' },
            { user_id: 'user-c', other_id: 'user-a', relation_status: 'blocked' },
          ],
        },
      };
    }
    return {};
  };

  // Hydrate group channel BEFORE refreshBlockedUsers() resolves (realistic cold-start race):
  // Server reports 3 unread messages after m0: 1 from Carol (user-c) + 2 from Blocked B (user-b).
  const grp = client.channel('team', `uhm023-hydrated-${++seq}`);
  grp.data = { cid: grp.cid, type: 'team', id: grp.id, mls_enabled: true };
  client.activeChannels[grp.cid] = grp;
  grp._initializeState({
    channel: {
      cid: grp.cid,
      type: 'team',
      id: grp.id,
      mls_enabled: true,
      members: [
        { user_id: 'user-a', user: { id: 'user-a', name: 'Alice' } },
        { user_id: 'user-b', user: { id: 'user-b', name: 'Blocked B' } },
        { user_id: 'user-c', user: { id: 'user-c', name: 'Carol' } },
      ],
    },
    membership: { user_id: 'user-a', channel_role: 'member' },
    messages: [
      { id: 'm0', type: 'regular', text: 'already read', user_id: 'user-c', user: { id: 'user-c' }, created_at: '2026-12-17T09:59:00.000Z' },
      { id: 'm1', type: 'regular', text: 'carol unread', user_id: 'user-c', user: { id: 'user-c' }, created_at: '2026-12-17T10:01:00.000Z' },
      { id: 'm2', type: 'regular', text: 'blocked unread 1', user_id: 'user-b', user: { id: 'user-b' }, created_at: '2026-12-17T10:02:00.000Z' },
      { id: 'm3', type: 'regular', text: 'blocked unread 2', user_id: 'user-b', user: { id: 'user-b' }, created_at: '2026-12-17T10:03:00.000Z' },
    ],
    read: [
      {
        user: { id: 'user-a', name: 'Alice' },
        last_read: '2026-12-17T10:00:00.000Z',
        last_read_message_id: 'm0',
        unread_messages: 3,
      },
    ],
  });
  assert.equal(grp.state.unreadCount, 3, 'before contacts refresh resolves, raw server unread is shown');

  // Once blocked list loads, hydrated group unread count immediately drops from 3 to 1 (only Carol)
  await client.refreshBlockedUsers();
  assert.equal(client.isUserBlocked('user-b'), true);
  assert.equal(client.isUserBlocked('user-c'), false);
  assert.equal(grp.state.unreadCount, 1, 'blocked unread messages subtracted from hydrated unread badge');

  // Partial DM channel payload without boolean membership.blocked must NOT wipe blocked state
  const partialDm = client.channel('messaging', `uhm023-partial-dm-${seq}`);
  partialDm.state.members = {
    'user-a': { user_id: 'user-a', channel_role: 'owner' },
    'user-b': { user_id: 'user-b', channel_role: 'owner' },
  };
  partialDm.state.membership = { user_id: 'user-a', channel_role: 'owner' };
  client._syncBlockedUsersFromChannels([partialDm]);
  assert.equal(client.isUserBlocked('user-b'), true, 'partial DM membership without blocked boolean must not clear blocked set');

  // E2EE attachment projection filtering & local E2EE search filtering
  const storage = new IndexedDBEncryptionStorage(`uhm023-proj-${seq}`);
  try {
    await storage.saveMessage({
      id: 'm2',
      cid: grp.cid,
      user_id: 'user-b',
      text: 'secret keyword from blocked B',
      created_at: '2026-12-17T10:02:00.000Z',
      type: 'regular',
    });
    await storage.saveMessage({
      id: 'm1',
      cid: grp.cid,
      user_id: 'user-c',
      text: 'secret keyword from Carol',
      created_at: '2026-12-17T10:01:00.000Z',
      type: 'regular',
    });
    const mgr = new EncryptionManager();
    mgr.initialized = true;
    mgr.storage = storage;
    mgr.client = client;
    mgr.e2eeClient = {
      queryE2eeAttachments: async () => ({
        attachments: [
          {
            attachment_id: 'att-b',
            message_id: 'm2',
            cid: grp.cid,
            created_by_user_id: 'user-b',
            created_at: '2026-12-17T10:02:00.000Z',
            updated_at: '2026-12-17T10:02:00.000Z',
            assets: [{ kind: 'original', cipher_size: 123 }],
          },
          {
            attachment_id: 'att-c',
            message_id: 'm1',
            cid: grp.cid,
            created_by_user_id: 'user-c',
            created_at: '2026-12-17T10:01:00.000Z',
            updated_at: '2026-12-17T10:01:00.000Z',
            assets: [{ kind: 'original', cipher_size: 456 }],
          },
        ],
        has_more: false,
      }),
    };
    client.encryptionManager = mgr;

    const projWhileBlocked = (await mgr.queryE2eeAttachmentMessages('team', grp.id)).attachments.map((a) => a.id);
    assert.deepEqual(projWhileBlocked, ['att-c'], 'E2EE attachment projection from blocked user must be hidden');

    const searchWhileBlocked = await grp.searchMessage('secret keyword', 0);
    assert.deepEqual(
      searchWhileBlocked.messages.map((m) => m.id),
      ['m1'],
      'E2EE local search must exclude blocked user in group',
    );

    // Unblock restores unread count (3), E2EE attachment projection, and E2EE search results
    client._setUserBlocked('user-b', false);
    assert.equal(grp.state.unreadCount, 3, 'unblocking restores hydrated unread count before markRead');
    const projAfterUnblock = (await mgr.queryE2eeAttachmentMessages('team', grp.id)).attachments.map((a) => a.id);
    assert.deepEqual(projAfterUnblock, ['att-b', 'att-c']);
    const searchAfterUnblock = await grp.searchMessage('secret keyword', 0);
    assert.deepEqual(searchAfterUnblock.messages.map((m) => m.id), ['m2', 'm1']);

    // markRead zeroes both unreadCount and self read baseline so subsequent block/unblock stays 0
    await grp.markRead();
    assert.equal(grp.state.unreadCount, 0);
    client._setUserBlocked('user-b', true);
    client._setUserBlocked('user-b', false);
    assert.equal(grp.state.unreadCount, 0, 'markRead must stay 0 across subsequent block/unblock');
  } finally {
    await storage.close();
  }
});

test('uhm-020: newly joined/re-invited scope is not starved by unrelated background sync for realtime decrypt or Ready revalidation', async () => {
  const h = await makeMlsHarness();
  const { cid: rejoinedCid, manager, storage } = h;
  const bgCid = `team:uhm020-bg-${++seq}`;
  try {
    const sub = manager.subscribeE2eeState(rejoinedCid, () => {});
    const initial = await manager.refreshE2eeState(rejoinedCid);
    assert.equal(initial.state, 'ready');

    // Simulate a long-running global startup sync covering ONLY unrelated background channel `bgCid`
    manager._startSyncGate();
    let releaseBgSync;
    manager._syncWorkPromise = new Promise((resolve) => { releaseBgSync = resolve; });
    manager._setCycleTargetScopes([bgCid]);

    // 1. Background channel remains safely gated, while rejoined channel (not in bg target set) must NOT block realtime decrypt!
    assert.equal(manager.isSyncingScope(bgCid), true, 'background target scope must remain gated until synced');
    assert.equal(manager.isSyncingScope(rejoinedCid), false, 're-invited channel outside active sync cycle must NOT be gated');
    let rejoinedWaitResolved = false;
    await Promise.race([
      manager.waitForScopeSync(rejoinedCid).then(() => { rejoinedWaitResolved = true; }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('waitForScopeSync starved on unrelated bg sync')), 300)),
    ]);
    assert.equal(rejoinedWaitResolved, true);

    // 2. If an unrelated background commit downgrades rejoinedCid to local_checkpoint_pending while _syncWorkPromise is still pending,
    //    _wakeSubscribedReadyRevalidation MUST re-prove rejoinedCid immediately without awaiting _syncWorkPromise!
    manager._publishCommonState(manager._commonSnapshot(rejoinedCid, 'repairing', 'local_checkpoint_pending'));
    assert.equal(manager.getE2eeState(rejoinedCid)?.state, 'repairing');
    manager._queueSubscribedReadyRevalidation(rejoinedCid);
    manager._wakeSubscribedReadyRevalidation();

    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && manager.getE2eeState(rejoinedCid)?.state !== 'ready') {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(
      manager.getE2eeState(rejoinedCid)?.state,
      'ready',
      `expected rejoined channel Ready revalidation to finish while bg sync is still in-flight, got ${JSON.stringify(manager.getE2eeState(rejoinedCid))}`,
    );

    // 3. Even if rejoinedCid WAS initially in _cycleTargetScopes, an explicit waiter must wake immediately once _markCycleScopeSynced fires
    manager._setCycleTargetScopes([bgCid, rejoinedCid]);
    assert.equal(manager.isSyncingScope(rejoinedCid), true);
    let woken = false;
    const waitP = manager.waitForScopeSync(rejoinedCid).then(() => { woken = true; });
    manager._markCycleScopeSynced(rejoinedCid);
    await waitP;
    assert.equal(woken, true);
    assert.equal(manager.isSyncingScope(rejoinedCid), false);

    sub.unsubscribe();
    manager._finishSyncGate();
    releaseBgSync();
  } finally {
    manager.destroy();
    await storage.close();
  }
});

test('uhm-020: owned sharded receive group-handle reload keeps subscribed channel Ready without stranding local_checkpoint_pending', async () => {
  const h = await makeMlsHarness();
  const { cid, manager, storage } = h;
  try {
    const sub = manager.subscribeE2eeState(cid, () => {});
    const initial = await manager.refreshE2eeState(cid);
    assert.equal(initial.state, 'ready');

    // Simulate sharded receive path inside _withProviderMutation:
    // reload native group handle on the same active provider, retire proof, adopt owned group swap, and verify hot reproof succeeds.
    await manager._withProviderMutation(async (provider, assertCurrent) => {
      const prior = manager.groups.get(cid);
      const reloaded = wasm.Group.load(provider, cid);
      const guard = manager._providerWriteGuard();
      const bytes = new Uint8Array(provider.to_bytes());
      await storage.saveProviderState(manager.userId, manager.deviceId, bytes, guard);
      assertCurrent();
      manager.groups.set(cid, reloaded);
      prior.free?.();
      manager._advanceProviderRevision(guard);
      manager._adoptOwnedGroupHandleSwap(cid, prior, reloaded);
    });

    assert.equal(
      manager.getE2eeState(cid)?.state,
      'ready',
      `expected owned sharded handle reload to re-prove Ready immediately, got ${JSON.stringify(manager.getE2eeState(cid))}`,
    );
    assert.equal(manager.canEnqueueApplicationSend(cid), true);
    sub.unsubscribe();
  } finally {
    manager.destroy();
    await storage.close();
  }
});
