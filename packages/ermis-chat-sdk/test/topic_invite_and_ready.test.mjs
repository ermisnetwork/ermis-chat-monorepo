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

async function waitFor(predicate, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 15));
  }
  return predicate();
}

async function createManagerFixture(prefix) {
  const n = ++seq;
  const userId = `${prefix}-user-${n}`;
  const deviceId = `${prefix}-dev-${n}`;
  const client = new ErmisChat('test-key', 'project', 'https://fixture.invalid', { browser: false });
  client.userID = userId;
  client.user = { id: userId, name: `User ${n}` };
  client.wsPromise = Promise.resolve();
  client.state.updateUsers([{ id: userId, name: `User ${n}` }]);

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
  manager.safeArchiveCurrentEpoch = async () => {};
  manager.ensureKeyPackagesFromServer = async () => {};
  manager._armValidationAckRetry = () => {};
  client.encryptionManager = manager;
  return { n, userId, deviceId, client, storage, manager };
}

test('topic created via WS channel.topic.created and queried via channel.query() is initialized with active self membership', async () => {
  const { n, userId, client, storage, manager } = await createManagerFixture('topic-init');
  const parentId = `project:parent-topic-${n}`;
  const parentCid = `team:${parentId}`;
  const topicId = `project:child-topic-${n}`;
  const topicCid = `topic:${topicId}`;
  const now = new Date().toISOString();
  try {
    const ownerMember = {
      user_id: userId,
      channel_role: 'owner',
      created_at: now,
      banned: false,
      blocked: false,
      user: { id: userId, name: `User ${n}` },
    };

    const parent = client.channel('team', parentId);
    parent.initialized = true;
    parent.data = {
      id: parentId,
      type: 'team',
      cid: parentCid,
      name: 'Parent Group',
      topics_enabled: true,
      mls_enabled: true,
      e2ee_group_id: parentCid,
      members: [ownerMember],
    };
    parent.state.membership = ownerMember;
    parent.state.members = { [userId]: ownerMember };

    // Simulate Bellboy SendEvent::channel_topic_created payload (cid = parentCid, channel_id = topicId)
    client.dispatchEvent({
      type: 'channel.topic.created',
      cid: parentCid,
      channel_id: topicId,
      channel_type: 'topic',
      parent_cid: parentCid,
      mls_enabled: true,
      channel: {
        id: topicId,
        type: 'topic',
        cid: topicCid,
        name: 'Topic 1',
        parent_cid: parentCid,
        topics_enabled: false,
        mls_enabled: true,
        e2ee_group_id: parentCid,
        gate: false,
        members: [ownerMember],
      },
    });

    const registered = await waitFor(() => Boolean(client.activeChannels[topicCid]), 1000);
    assert.equal(registered, true, 'topic must be registered in activeChannels');

    const topic = client.activeChannels[topicCid];
    assert.equal(topic.initialized, true, 'newly created topic must be initialized immediately after channel.topic.created');
    assert.equal(topic.state.membership?.channel_role, 'owner', 'newly created topic must preserve owner membership');

    // Also verify channel.query() marks an uninitialized channel as initialized
    const queriedId = `project:queried-topic-${n}`;
    const queriedCid = `topic:${queriedId}`;
    const queried = client.channel('topic', queriedId);
    assert.equal(queried.initialized, false);
    let updatedEvents = 0;
    client.on('channel.updated', (ev) => {
      if (ev.cid === queriedCid) updatedEvents += 1;
    });
    client.post = async (url) => {
      if (url.endsWith(`/channels/topic/${queriedId}/query`)) {
        return {
          channel: {
            id: queriedId,
            type: 'topic',
            cid: queriedCid,
            name: 'Queried Topic',
            parent_cid: parentCid,
            mls_enabled: true,
            e2ee_group_id: parentCid,
            gate: false,
            members: [ownerMember],
          },
          membership: { ...ownerMember },
          messages: [],
          pinned_messages: [],
          watchers: [],
          read: [],
        };
      }
      throw new Error(`Unexpected POST ${url}`);
    };

    await queried.query({ messages_seq: { limit: 30 } });
    assert.equal(queried.initialized, true, 'channel.query() must mark the channel as initialized');
    assert.ok(updatedEvents >= 1, 'channel.query() transitioning initialized false -> true must notify UI listeners');
  } finally {
    manager.destroy();
    await storage.close();
  }
});

test('addMembers restores E2EE Ready even when concurrent membership read-set churn hits post-mutation refresh', async () => {
  const { n, userId, client, storage, manager } = await createManagerFixture('add-churn');
  const channelId = `project:add-churn-${n}`;
  const cid = `team:${channelId}`;
  const now = new Date().toISOString();
  const inviteeP = new wasm.Provider();
  const inviteeI = new wasm.Identity(inviteeP, 'invitee-churn');
  const inviteeKp = inviteeI.key_package(inviteeP);
  const inviteeKpBytes = inviteeKp.to_bytes();
  inviteeKp.free();

  try {
    const ownerMember = {
      user_id: userId,
      channel_role: 'owner',
      created_at: now,
      banned: false,
      blocked: false,
      user: { id: userId, name: `User ${n}` },
    };
    const channel = client.channel('team', channelId);
    channel.initialized = true;
    channel.data = {
      id: channelId,
      type: 'team',
      cid,
      name: 'Topic Group',
      topics_enabled: true,
      mls_enabled: true,
      e2ee_group_id: cid,
      members: [ownerMember],
    };
    channel.state.membership = ownerMember;
    channel.state.members = { [userId]: ownerMember };

    // Bootstrap group at epoch 1 and verify initial Ready
    manager.createGroup(cid);
    await manager._persistProviderStrict();
    await manager.refreshE2eeState(cid);
    assert.equal(manager.getE2eeState(cid)?.state, 'ready');

    const observed = [];
    const sub = manager.subscribeE2eeState(cid, (snap) => observed.push(snap.state));

    manager.e2eeClient = {
      getKeyPackagesByUserIds: async () => ({
        members: [
          {
            user_id: 'invitee-churn',
            key_packages: [{ device_id: 'dev-invitee', key_package: inviteeKpBytes }],
          },
        ],
      }),
    };
    channel.addMembersE2ee = async () => ({ channel: channel.data });

    // Inject ONE membership read-set replacement during the post-mutation refreshE2eeState
    // (simulating concurrent channel.query() / user.updated / member.added landing right after settlement).
    const origLoadReadyBase = storage.loadMlsReadyBase.bind(storage);
    let injectedChurn = false;
    storage.loadMlsReadyBase = async (...args) => {
      const res = await origLoadReadyBase(...args);
      if (!injectedChurn && !manager._pendingMlsMutations.has(cid) && manager.getEpoch(cid) === 1) {
        injectedChurn = true;
        const cloned = { ...channel.state.membership };
        channel.state.membership = cloned;
        channel.state.members[userId] = cloned;
      }
      return res;
    };

    const result = await manager.addMembers('team', channelId, cid, ['invitee-churn']);
    assert.equal(result.epoch, 1);

    const readyAgain = await waitFor(() => manager.getE2eeState(cid)?.state === 'ready', 2000);
    assert.equal(injectedChurn, true, 'test must actually exercise post-mutation read-set churn');
    assert.equal(
      readyAgain,
      true,
      `Expected Ready after addMembers read-set churn; got ${JSON.stringify(manager.getE2eeState(cid))}, observed=${JSON.stringify(observed)}`,
    );
    sub.unsubscribe();
  } finally {
    manager.destroy();
    await storage.close();
    inviteeI.free();
    inviteeP.free();
  }
});

test('invite_accepted retries recovery_scope_changed even after Welcome installed the group when final Ready check is interrupted', async () => {
  const { n, userId, deviceId, client, storage, manager } = await createManagerFixture('invite-post-welcome');
  const channelId = `project:invite-post-welcome-${n}`;
  const cid = `team:${channelId}`;
  const invitedAt = new Date(Date.now() - 10_000).toISOString();

  const kp = manager.identity.key_package(manager.provider);
  await manager._persistProviderStrict();

  const remoteP = new wasm.Provider();
  const remoteI = new wasm.Identity(remoteP, 'inviter-user');
  const remoteGroup = wasm.Group.create_with_cid(remoteP, remoteI, cid);
  const bundle = remoteGroup.add_members(remoteP, remoteI, [kp]);
  remoteGroup.merge_pending_commit(remoteP);
  const tree = remoteGroup.export_ratchet_tree();
  const treeBytes = tree.to_bytes();
  tree.free();

  const welcomeEventId = `00000000-0000-4000-8000-${String(n + 900).padStart(12, '0')}`;
  const acceptanceContext = {
    version: 1,
    event_id: welcomeEventId,
    cid,
    group_generation: 0,
    epoch: 1,
    accepted_at: Math.floor(Date.parse(invitedAt) / 1000),
    payload_sha256: sha256Hex(bundle.welcome),
    provenance: 'bellboy_transition_v1',
  };
  const welcomeEvent = {
    type: 'protocol',
    event_id: welcomeEventId,
    cid,
    created_at: invitedAt,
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

  try {
    manager.e2eeClient = {
      scopeSync: async () => ({
        channels: {
          [cid]: {
            events: [welcomeEvent],
            has_more: false,
            next_cursor: { event_id: welcomeEventId, created_at: invitedAt },
          },
        },
        removed_channels: { events: [], has_more: false },
      }),
      getGroupInfo: async () => {
        throw new Error('unexpected getGroupInfo');
      },
    };

    const channel = client.channel('team', channelId);
    channel.initialized = true;
    channel.data = {
      id: channelId,
      type: 'team',
      cid,
      name: 'Topic Invite Group',
      topics_enabled: true,
      mls_enabled: true,
      mls_enabled_at: invitedAt,
      e2ee_group_id: cid,
      members: [],
    };
    const pendingMember = {
      user_id: userId,
      channel_role: 'pending',
      created_at: invitedAt,
      banned: false,
      blocked: false,
      user: { id: userId, name: `User ${n}` },
    };
    channel.state.membership = pendingMember;
    channel.state.members = { [userId]: pendingMember };

    // Simulate watch()/query() replacing membership RIGHT AFTER Welcome installed the group
    // (ownsE2eeGroup(cid) === true) while final Ready proof is reading storage.
    const origLoadReadyBase = storage.loadMlsReadyBase.bind(storage);
    let churnedAfterWelcome = false;
    storage.loadMlsReadyBase = async (...args) => {
      const res = await origLoadReadyBase(...args);
      if (!churnedAfterWelcome && manager.groups.has(cid)) {
        churnedAfterWelcome = true;
        const cloned = { ...channel.state.membership };
        channel.state.membership = cloned;
        channel.state.members[userId] = cloned;
      }
      return res;
    };

    const acceptedMember = {
      ...pendingMember,
      channel_role: 'member',
      updated_at: new Date().toISOString(),
    };
    client.dispatchEvent({
      type: 'notification.invite_accepted',
      cid,
      member: acceptedMember,
      mls_enabled: true,
      created_at: new Date().toISOString(),
    });

    const ready = await waitFor(
      () => manager.groups.has(cid) && manager.getE2eeState(cid)?.state === 'ready',
      2500,
    );
    assert.equal(churnedAfterWelcome, true, 'test must churn membership after Welcome installed the group');
    assert.equal(manager.groups.has(cid), true);
    assert.equal(
      ready,
      true,
      `Expected Ready after post-Welcome membership churn; got ${JSON.stringify(manager.getE2eeState(cid))}`,
    );
  } finally {
    manager.destroy();
    await storage.close();
    remoteGroup.free();
    remoteI.free();
    remoteP.free();
  }
});
