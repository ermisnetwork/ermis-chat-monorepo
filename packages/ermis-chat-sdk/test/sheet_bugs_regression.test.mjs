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

test('uhm-021: createE2eeChannel attaches structured missingUserIds when recipients lack KeyPackages', async () => {
  const h = await makeMlsHarness();
  const { manager } = h;
  manager.e2eeClient = {
    getKeyPackagesByUserIds: async () => ({
      members: [
        { user_id: 'alice', key_packages: [] },
        { user_id: 'bob', key_packages: [{ device_id: 'b-1', key_package: new Uint8Array([1, 2, 3]) }] },
        { user_id: 'carol', key_packages: [] },
      ],
    }),
  };

  await assert.rejects(
    manager.createE2eeChannel('team', 'proj:uhm021', 'team:proj:uhm021', [manager.userId, 'alice', 'bob', 'carol']),
    (err) =>
      err?.code === 'missing_key_packages' &&
      Array.isArray(err.missingUserIds) &&
      err.missingUserIds.length === 2 &&
      err.missingUserIds[0] === 'alice' &&
      err.missingUserIds[1] === 'carol' &&
      /Cannot create E2EE channel/.test(err.message),
  );

  manager.destroy();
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
