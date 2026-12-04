import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import init, * as wasm from '../src/encryption/wasm/openmls_wasm.js';

const require = createRequire(import.meta.url);
const {
  ErmisChat,
  EncryptionManager,
  IndexedDBEncryptionStorage,
  sha256Hex,
} = require('../dist/index.cjs');

globalThis.indexedDB = indexedDB;
globalThis.IDBKeyRange = IDBKeyRange;

const wasmBinary = fs.readFileSync(
  new URL('../src/encryption/wasm/openmls_wasm_bg.wasm', import.meta.url),
);
await init({ module_or_path: wasmBinary });

let seq = 0;

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 15));
  }
  return predicate();
}

async function createMultiDeviceInviteFixture({
  hydrateMlsOnChannelData = true,
  populateClientUser = true,
  preRegisterChannel = true,
} = {}) {
  const n = ++seq;
  const userId = `multi-dev-user-${n}`;
  const deviceId = `web-device-${n}`;
  const channelId = `project:multi-dev-${n}`;
  const cid = `team:${channelId}`;
  const invitedAt = new Date(Date.now() - 10_000).toISOString();

  const client = new ErmisChat('test-key', 'project', 'https://fixture.invalid', { browser: false });
  client.userID = userId;
  client.user = populateClientUser ? { id: userId, name: 'User A' } : undefined;
  client.wsPromise = Promise.resolve();
  client.state.updateUsers([{ id: userId, name: 'User A' }]);

  const storage = new IndexedDBEncryptionStorage(userId);
  const manager = new EncryptionManager();
  Object.assign(manager, {
    userId,
    deviceId,
    storage,
    _injectedWasm: wasm,
    _wasmArtifactSha256: sha256Hex(wasmBinary),
    client,
  });
  await manager._initWasm();
  await manager._initIdentity();
  manager.initialized = true;
  manager.safeArchiveCurrentEpochForCid = async () => {};
  manager.ensureKeyPackagesFromServer = async () => {};
  manager._armValidationAckRetry = () => {};
  client.encryptionManager = manager;

  // Web Device 1 already has a KeyPackage on server prior to invite.
  const kp = manager.identity.key_package(manager.provider);
  await manager._persistProviderStrict();

  // Remote inviter creates an E2EE team channel and invites Account A (including Web Device 1 KP).
  const remoteP = new wasm.Provider();
  const remoteI = new wasm.Identity(remoteP, 'inviter-user');
  const remoteGroup = wasm.Group.create_with_cid(remoteP, remoteI, cid);
  const bundle = remoteGroup.add_members(remoteP, remoteI, [kp]);
  remoteGroup.merge_pending_commit(remoteP);
  const tree = remoteGroup.export_ratchet_tree();
  const treeBytes = tree.to_bytes();
  tree.free();

  const welcomeEventId = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const welcomeCreatedAt = invitedAt;
  const acceptanceContext = {
    version: 1,
    event_id: welcomeEventId,
    cid,
    group_generation: 0,
    epoch: 1,
    accepted_at: Math.floor(Date.parse(welcomeCreatedAt) / 1000),
    payload_sha256: sha256Hex(bundle.welcome),
    provenance: 'bellboy_transition_v1',
  };

  const scopeSyncWelcomeEvent = {
    type: 'protocol',
    event_id: welcomeEventId,
    cid,
    created_at: welcomeCreatedAt,
    data: {
      type: 'welcome',
      event_id: welcomeEventId,
      epoch: 1,
      group_generation: 0,
      welcome: bundle.welcome,
      ratchet_tree: treeBytes,
      target_user_ids: [userId],
      target_device_ids: [deviceId],
      acceptance_context: acceptanceContext,
      user: { id: 'inviter-user' },
    },
  };

  let externalJoinCalls = 0;
  let scopeSyncCalls = 0;
  manager.joinExternal = async () => {
    externalJoinCalls += 1;
    throw new Error('must join via Welcome, not external join');
  };
  manager.e2eeClient = {
    scopeSync: async (cursors) => {
      scopeSyncCalls += 1;
      const requested = cursors[cid];
      const includeWelcome =
        !requested || Date.parse(requested.created_at) <= Date.parse(welcomeCreatedAt);
      return {
        channels: {
          [cid]: {
            events: includeWelcome ? [scopeSyncWelcomeEvent] : [],
            has_more: false,
            next_cursor: {
              event_id: welcomeEventId,
              created_at: welcomeCreatedAt,
            },
          },
        },
        removed_channels: { events: [], has_more: false },
      };
    },
    getGroupInfo: async () => {
      throw new Error('getGroupInfo should not be needed when Welcome joins');
    },
  };

  const acceptedMember = {
    user_id: userId,
    channel_role: 'member',
    created_at: invitedAt,
    updated_at: new Date().toISOString(),
    banned: false,
    blocked: false,
    user: { id: userId, name: 'User A' },
  };

  // Mock channel query/watch response after Device 2 accepted on server.
  client.post = async (url) => {
    if (url.endsWith(`/channels/team/${channelId}/query`)) {
      return {
        channel: {
          id: channelId,
          type: 'team',
          cid,
          name: `Invite Group ${n}`,
          mls_enabled: true,
          mls_epoch: 1,
          mls_enabled_at: invitedAt,
          e2ee: { group_generation: 0, epoch: 1 },
          members: [acceptedMember],
        },
        membership: { ...acceptedMember },
        messages: [],
        pinned_messages: [],
        watchers: [],
        read: [],
      };
    }
    throw new Error(`Unexpected POST ${url}`);
  };

  let channel = null;
  if (preRegisterChannel) {
    channel = client.channel('team', channelId);
    channel.initialized = true;
    channel.data = hydrateMlsOnChannelData
      ? {
          id: channelId,
          type: 'team',
          cid,
          mls_enabled: true,
          mls_enabled_at: invitedAt,
          members: [],
        }
      : {
          id: channelId,
          type: 'team',
          cid,
          members: [],
        };
    const pendingMember = {
      user_id: userId,
      channel_role: 'pending',
      created_at: invitedAt,
      banned: false,
      blocked: false,
      user: { id: userId, name: 'User A' },
    };
    channel.state.membership = pendingMember;
    channel.state.members = { [userId]: pendingMember };
  }

  // Exact Bellboy SendEvent::invite_accepted payload (note: no channel/channel_type/channel_id).
  const bellboyInviteAcceptedEvent = {
    type: 'notification.invite_accepted',
    cid,
    member: { ...acceptedMember },
    mls_enabled: true,
    created_at: new Date().toISOString(),
  };

  return {
    client,
    manager,
    storage,
    channel,
    cid,
    channelId,
    userId,
    invitedAt,
    bellboyInviteAcceptedEvent,
    remoteGroup,
    remoteP,
    remoteI,
    getExternalJoinCalls: () => externalJoinCalls,
    getScopeSyncCalls: () => scopeSyncCalls,
    cleanup: async () => {
      manager.destroy();
      await storage.close();
      remoteGroup.free();
      remoteI.free();
      remoteP.free();
    },
  };
}

test('multi-device invite_accepted: Web Device 1 auto-joins via Welcome even when a client listener clones membership or triggers watch()', async () => {
  const f = await createMultiDeviceInviteFixture();
  try {
    // Simulate the exact real-world React client listener race on notification.invite_accepted:
    // useChannelListUpdates / usePendingState runs synchronously right after channel._handleChannelEvent
    // and replaces channel.state.membership (or calls channel.watch() for topics_enabled).
    f.client.on('notification.invite_accepted', (event) => {
      const ch = f.client.activeChannels[event.cid];
      if (ch && ch.state && event.member) {
        ch.state.membership = {
          ...ch.state.membership,
          ...event.member,
        };
      }
    });

    f.client.dispatchEvent(f.bellboyInviteAcceptedEvent);

    const ready = await waitFor(
      () => f.manager.groups.has(f.cid) && f.manager.getE2eeState(f.cid)?.state === 'ready',
      2500,
    );
    assert.equal(
      f.manager.groups.has(f.cid),
      true,
      `Expected Web Device 1 to join MLS group via Welcome; scopeSyncCalls=${f.getScopeSyncCalls()}, state=${JSON.stringify(f.manager.getE2eeState(f.cid))}`,
    );
    assert.equal(ready, true, `Expected Ready state; got ${JSON.stringify(f.manager.getE2eeState(f.cid))}`);
    assert.equal(f.getExternalJoinCalls(), 0, 'Must join via Welcome, never external join');

    // Verify the joined group can decrypt an application message sent by inviter at epoch 1.
    const ct = f.remoteGroup.create_message(f.remoteP, f.remoteI, new TextEncoder().encode('hello web'));
    const decrypted = f.manager.groups.get(f.cid).process_application_message(f.manager.provider, ct, undefined);
    assert.equal(new TextDecoder().decode(decrypted.content), 'hello web');
    decrypted.free();
  } finally {
    await f.cleanup();
  }
});

test('multi-device invite_accepted: succeeds when channel.data lacked mls_enabled and client.user was unset', async () => {
  const f = await createMultiDeviceInviteFixture({
    hydrateMlsOnChannelData: false,
    populateClientUser: false,
  });
  try {
    f.client.dispatchEvent(f.bellboyInviteAcceptedEvent);

    const ready = await waitFor(
      () => f.manager.groups.has(f.cid) && f.manager.getE2eeState(f.cid)?.state === 'ready',
      2500,
    );
    assert.equal(f.channel.data.mls_enabled, true, 'event.mls_enabled must hydrate channel.data.mls_enabled');
    assert.equal(f.channel.state.membership?.channel_role, 'member');
    assert.equal(f.manager.groups.has(f.cid), true, 'Expected MLS group joined via Welcome');
    assert.equal(ready, true, `Expected Ready state; got ${JSON.stringify(f.manager.getE2eeState(f.cid))}`);
    assert.equal(f.getExternalJoinCalls(), 0);
  } finally {
    await f.cleanup();
  }
});

test('multi-device invite_accepted: auto-watches and joins via Welcome even when cid was not yet in activeChannels', async () => {
  const f = await createMultiDeviceInviteFixture({
    preRegisterChannel: false,
  });
  try {
    assert.equal(f.client.activeChannels[f.cid], undefined);

    f.client.dispatchEvent(f.bellboyInviteAcceptedEvent);

    const ready = await waitFor(
      () => f.manager.groups.has(f.cid) && f.manager.getE2eeState(f.cid)?.state === 'ready',
      2500,
    );
    assert.ok(f.client.activeChannels[f.cid], 'Channel should be registered in activeChannels from event.cid');
    assert.equal(f.manager.groups.has(f.cid), true, 'Expected MLS group joined via Welcome');
    assert.equal(ready, true, `Expected Ready state; got ${JSON.stringify(f.manager.getE2eeState(f.cid))}`);
    assert.equal(f.getExternalJoinCalls(), 0);
  } finally {
    await f.cleanup();
  }
});
