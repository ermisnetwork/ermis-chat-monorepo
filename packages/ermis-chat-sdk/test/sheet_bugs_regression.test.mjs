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
