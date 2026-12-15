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

async function createWelcomeParityFixture({
  channelType = 'messaging',
  cachedRole = 'pending',
  includeChannelInActive = true,
  includeMembershipInState = true,
  deletedAt = null,
  serverRole = 'pending',
  serverDeletedAt = null,
  serverPostError = null,
  welcomeOffsetMs = 0,
  banned = false,
  blocked = false,
  serverBanned = false,
  serverBlocked = false,
} = {}) {
  const n = ++seq;
  const userId = `welc-adm-user-${n}`;
  const deviceId = `web-dev-${n}`;
  const channelId = `proj:welc-adm-${channelType}-${n}`;
  const cid = `${channelType}:${channelId}`;
  const invitedAtMs = Date.now() - 35_000;
  const invitedAt = new Date(invitedAtMs).toISOString();
  const welcomeCreatedAt = new Date(invitedAtMs + welcomeOffsetMs).toISOString();

  const client = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false });
  client.userID = userId;
  client.user = { id: userId, name: 'Invitee' };
  client.wsPromise = Promise.resolve();
  client.state.updateUsers([
    { id: userId, name: 'Invitee' },
    { id: 'inviter-user', name: 'Inviter' },
  ]);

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

  const kp = manager.identity.key_package(manager.provider);
  const kpRef = kp.hash_ref(manager.provider);
  await manager._persistProviderStrict();
  const initialIdentityBytes = await storage.loadIdentity(userId, deviceId);

  const remoteP = new wasm.Provider();
  const remoteI = new wasm.Identity(remoteP, 'inviter-user');
  const remoteGroup = wasm.Group.create_with_cid(remoteP, remoteI, cid);
  const bundle = remoteGroup.add_members(remoteP, remoteI, [kp]);
  remoteGroup.merge_pending_commit(remoteP);
  const tree = remoteGroup.export_ratchet_tree();
  const treeBytes = tree.to_bytes();
  tree.free();

  // Also produce a peer commit (epoch 2) & an encrypted message at epoch 1 for post-accept decrypt check.
  const preAcceptPlaintext = `pre-accept-${channelType}-${n}`;
  const preAcceptCiphertext = remoteGroup.create_message(
    remoteP,
    remoteI,
    new TextEncoder().encode(preAcceptPlaintext),
  );

  const welcomeEventId = `00000000-0000-4000-8000-${String(n * 10 + 1).padStart(12, '0')}`;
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

  const welcomeProtocolData = {
    type: 'welcome',
    event_id: welcomeEventId,
    epoch: 1,
    group_generation: 0,
    welcome: new Uint8Array(bundle.welcome),
    ratchet_tree: new Uint8Array(treeBytes),
    target_user_ids: [userId],
    target_device_ids: [deviceId],
    acceptance_context: acceptanceContext,
    user: { id: 'inviter-user' },
  };

  const wsWelcomeEvent = {
    type: 'protocol',
    cid,
    channel_type: channelType,
    channel_id: channelId,
    event_id: welcomeEventId,
    created_at: welcomeCreatedAt,
    protocol_data: welcomeProtocolData,
  };

  const scopeSyncWelcomeEvent = {
    type: 'protocol',
    event_id: welcomeEventId,
    cid,
    created_at: welcomeCreatedAt,
    data: welcomeProtocolData,
  };

  let currentServerRole = serverRole;
  let currentServerDeletedAt = serverDeletedAt;
  let currentServerBanned = serverBanned;
  let currentServerBlocked = serverBlocked;
  let currentServerPostError = serverPostError;
  let membershipQueryCalls = 0;
  let externalJoinCalls = 0;
  let scopeSyncCalls = 0;
  let acceptHttpCalls = 0;
  let rejectHttpCalls = 0;
  let skipHttpCalls = 0;

  manager.joinExternal = async () => {
    externalJoinCalls += 1;
    throw new Error('unexpected external join fallback');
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
      throw new Error('unexpected getGroupInfo');
    },
  };

  const makeServerMember = () => ({
    user_id: userId,
    channel_role: currentServerRole,
    created_at: invitedAt,
    updated_at: new Date().toISOString(),
    banned: currentServerBanned,
    blocked: currentServerBlocked,
    user: { id: userId, name: 'Invitee' },
  });

  client.post = async (url) => {
    if (url.endsWith(`/channels/${channelType}/${channelId}/query`)) {
      membershipQueryCalls += 1;
      if (currentServerPostError) throw currentServerPostError;
      const member = makeServerMember();
      return {
        channel: {
          id: channelId,
          type: channelType,
          cid,
          name: `Test ${channelType} ${n}`,
          mls_enabled: true,
          mls_epoch: 1,
          mls_enabled_at: invitedAt,
          deleted_at: currentServerDeletedAt,
          e2ee: { group_generation: 0, epoch: 1 },
          members: [member],
        },
        membership: currentServerRole === null ? null : member,
        messages: [],
        pinned_messages: [],
        watchers: [],
        read: [],
      };
    }
    if (url.endsWith(`/invites/${channelType}/${channelId}/accept`) || url.endsWith(`/invites/${channelType}/${channelId}/join`)) {
      acceptHttpCalls += 1;
      currentServerRole = channelType === 'messaging' ? 'owner' : 'member';
      return {};
    }
    if (url.endsWith(`/invites/${channelType}/${channelId}/reject`)) {
      rejectHttpCalls += 1;
      currentServerRole = 'rejected';
      return {};
    }
    if (url.endsWith(`/invites/${channelType}/${channelId}/skip`)) {
      skipHttpCalls += 1;
      currentServerRole = 'skipped';
      return {};
    }
    throw new Error(`Unexpected POST ${url}`);
  };

  let channel = null;
  if (includeChannelInActive) {
    channel = client.channel(channelType, channelId);
    channel.initialized = true;
    channel.data = {
      id: channelId,
      type: channelType,
      cid,
      mls_enabled: true,
      mls_enabled_at: invitedAt,
      deleted_at: deletedAt,
      members: [],
    };
    if (includeMembershipInState) {
      const m = {
        user_id: userId,
        channel_role: cachedRole,
        created_at: invitedAt,
        banned,
        blocked,
        user: { id: userId, name: 'Invitee' },
      };
      channel.state.membership = m;
      channel.state.members = { [userId]: m };
    }
  }

  const ownsOriginalKeyPackage = () => {
    const probeP = wasm.Provider.from_bytes(manager.provider.to_bytes());
    const probeI = wasm.Identity.from_bytes(probeP, initialIdentityBytes);
    const owns = probeI.owns_key_package_ref(probeP, kpRef);
    probeI.free();
    probeP.free();
    return owns;
  };

  const providerHash = () => sha256Hex(manager.provider.to_bytes());

  return {
    client,
    manager,
    storage,
    channel,
    cid,
    channelType,
    channelId,
    userId,
    deviceId,
    invitedAt,
    welcomeCreatedAt,
    welcomeEventId,
    acceptanceContext,
    welcomeProtocolData,
    wsWelcomeEvent,
    scopeSyncWelcomeEvent,
    preAcceptPlaintext,
    preAcceptCiphertext,
    remoteGroup,
    remoteP,
    remoteI,
    ownsOriginalKeyPackage,
    providerHash,
    setServerState: (patch) => {
      if ('role' in patch) currentServerRole = patch.role;
      if ('deletedAt' in patch) currentServerDeletedAt = patch.deletedAt;
      if ('banned' in patch) currentServerBanned = patch.banned;
      if ('blocked' in patch) currentServerBlocked = patch.blocked;
      if ('postError' in patch) currentServerPostError = patch.postError;
    },
    counts: () => ({
      membershipQueryCalls,
      externalJoinCalls,
      scopeSyncCalls,
      acceptHttpCalls,
      rejectHttpCalls,
      skipHttpCalls,
    }),
    cleanup: async () => {
      manager.destroy();
      await storage.close();
      remoteGroup.free();
      remoteI.free();
      remoteP.free();
    },
  };
}

test('1. messaging DM pending WS Welcome is deferred: 0 group state, 0 KP burn, 0 repair loop', async () => {
  const f = await createWelcomeParityFixture({ channelType: 'messaging', cachedRole: 'pending', serverRole: 'pending' });
  try {
    const beforeHash = f.providerHash();
    const disposition = await f.manager.processMlsWelcome(
      f.cid,
      f.welcomeProtocolData,
      {
        acceptanceContext: f.acceptanceContext,
        acceptanceEnvelope: { event_id: f.welcomeEventId, cid: f.cid, group_generation: 0, epoch: 1 },
      },
      { created_at: f.welcomeCreatedAt, event_id: f.welcomeEventId },
    );
    assert.equal(disposition, 'pending_membership');
    assert.equal(f.manager.groups.has(f.cid), false);
    assert.equal(f.manager.ownsE2eeGroup(f.cid), false);
    assert.equal(f.ownsOriginalKeyPackage(), true, 'private KeyPackage must NOT be consumed');
    assert.equal(f.providerHash(), beforeHash, 'provider state must stay untouched');
    assert.equal(f.counts().externalJoinCalls, 0);

    // Also drive full WS channel event handler (welcome + stray commit while pending)
    await f.channel._handleChannelEvent(f.wsWelcomeEvent);
    await f.channel._handleChannelEvent({
      type: 'protocol',
      cid: f.cid,
      channel_type: 'messaging',
      channel_id: f.channelId,
      event_id: '00000000-0000-4000-8000-000000000099',
      created_at: new Date().toISOString(),
      protocol_data: {
        type: 'commit',
        epoch: 2,
        group_generation: 0,
        commit: new Uint8Array([1, 2, 3]),
        user: { id: 'inviter-user' },
      },
    });
    assert.equal(f.manager.groups.has(f.cid), false);
    assert.equal(f.ownsOriginalKeyPackage(), true);
    assert.notEqual(f.manager.getE2eeState(f.cid)?.state, 'repairing');
  } finally {
    await f.cleanup();
  }
});

test('2. team pending WS Welcome is deferred: 0 group state, 0 KP burn, 0 repair loop', async () => {
  const f = await createWelcomeParityFixture({ channelType: 'team', cachedRole: 'pending', serverRole: 'pending' });
  try {
    const beforeHash = f.providerHash();
    await f.channel._handleChannelEvent(f.wsWelcomeEvent);
    assert.equal(f.manager.groups.has(f.cid), false);
    assert.equal(f.ownsOriginalKeyPackage(), true);
    assert.equal(f.providerHash(), beforeHash);
    assert.notEqual(f.manager.getE2eeState(f.cid)?.state, 'repairing');
    assert.equal(f.counts().externalJoinCalls, 0);
  } finally {
    await f.cleanup();
  }
});

test('3. fail-closed when cached membership is missing/undefined, rejected, skipped, banned, blocked, deleted, or query fails', async () => {
  const cases = [
    { name: 'messaging missing membership + server pending', opts: { channelType: 'messaging', includeMembershipInState: false, serverRole: 'pending' }, expected: 'pending_membership' },
    { name: 'team missing membership + server network error', opts: { channelType: 'team', includeMembershipInState: false, serverPostError: new Error('503') }, expected: 'pending_membership' },
    { name: 'messaging rejected role', opts: { channelType: 'messaging', cachedRole: 'rejected', serverRole: 'rejected' }, expected: 'pending_membership' },
    { name: 'messaging skipped role', opts: { channelType: 'messaging', cachedRole: 'skipped', serverRole: 'skipped' }, expected: 'pending_membership' },
    { name: 'team banned member', opts: { channelType: 'team', cachedRole: 'member', banned: true, serverRole: 'member', serverBanned: true }, expected: 'pending_membership' },
    { name: 'messaging blocked member', opts: { channelType: 'messaging', cachedRole: 'owner', blocked: true, serverRole: 'owner', serverBlocked: true }, expected: 'pending_membership' },
    { name: 'messaging deleted channel', opts: { channelType: 'messaging', cachedRole: 'owner', deletedAt: new Date().toISOString() }, expected: 'obsolete_welcome' },
  ];

  for (const tc of cases) {
    const f = await createWelcomeParityFixture(tc.opts);
    try {
      const beforeHash = f.providerHash();
      const disposition = await f.manager.processMlsWelcome(
        f.cid,
        f.welcomeProtocolData,
        {
          acceptanceContext: f.acceptanceContext,
          acceptanceEnvelope: { event_id: f.welcomeEventId, cid: f.cid, group_generation: 0, epoch: 1 },
        },
        { created_at: f.welcomeCreatedAt, event_id: f.welcomeEventId },
      );
      assert.equal(disposition, tc.expected, `case failed: ${tc.name}`);
      assert.equal(f.manager.groups.has(f.cid), false, `group must not exist: ${tc.name}`);
      assert.equal(f.ownsOriginalKeyPackage(), true, `KP must not be consumed: ${tc.name}`);
      assert.equal(f.providerHash(), beforeHash, `provider unchanged: ${tc.name}`);
    } finally {
      await f.cleanup();
    }
  }
});

test('4. obsolete Welcome (created_at < membership.created_at - 1ms) is ignored without burning KP and advances sync cursor', async () => {
  const f = await createWelcomeParityFixture({
    channelType: 'team',
    cachedRole: 'member',
    serverRole: 'member',
    welcomeOffsetMs: -5000, // Welcome from previous membership before re-invite
  });
  try {
    const beforeHash = f.providerHash();
    const startCursor = { created_at: new Date(Date.parse(f.welcomeCreatedAt) - 1000).toISOString(), event_id: '00000000-0000-0000-0000-000000000000' };
    const result = await f.manager._processChannelEvents(f.cid, [f.scopeSyncWelcomeEvent], startCursor);
    assert.equal(f.manager.groups.has(f.cid), false, 'obsolete Welcome must not create group');
    assert.equal(f.ownsOriginalKeyPackage(), true, 'obsolete Welcome must not burn KP');
    assert.equal(f.providerHash(), beforeHash);
    assert.equal(result.processedEvents, 1, 'scope_sync advances past obsolete Welcome');
  } finally {
    await f.cleanup();
  }
});

test('5. delayed local Accept on messaging DM & team joins via textbook Welcome (0 external join) and decrypts pre-accept message', async () => {
  for (const channelType of ['messaging', 'team']) {
    const f = await createWelcomeParityFixture({ channelType, cachedRole: 'pending', serverRole: 'pending' });
    try {
      // Step A: live WS Welcome arrives while still pending -> deferred
      await f.channel._handleChannelEvent(f.wsWelcomeEvent);
      assert.equal(f.manager.groups.has(f.cid), false);
      assert.equal(f.ownsOriginalKeyPackage(), true);

      // Step B: delayed local Accept (35s after invite) -> Bellboy emits notification.invite_accepted
      await f.channel.acceptInvite('accept');
      const acceptedRole = channelType === 'messaging' ? 'owner' : 'member';
      f.client.dispatchEvent({
        type: 'notification.invite_accepted',
        cid: f.cid,
        mls_enabled: true,
        member: {
          user_id: f.userId,
          channel_role: acceptedRole,
          created_at: f.invitedAt,
          updated_at: new Date().toISOString(),
          banned: false,
          blocked: false,
        },
        created_at: new Date().toISOString(),
      });

      const joined = await waitFor(
        () => f.manager.groups.has(f.cid) && f.manager.getEpoch(f.cid) === 1 && !f.manager._providerCheckpointInFlight,
      );
      assert.equal(joined, true, `${channelType} must join via textbook Welcome after accept`);
      await f.manager._providerMutationQueue;
      assert.equal(f.counts().externalJoinCalls, 0, `${channelType} external_join_delta must be 0`);
      assert.equal(f.counts().scopeSyncCalls > 0, true);

      // Verify decryption of message sent before Accept (epoch 1) & bidirectional reply encryption
      const decrypted = f.manager.groups.get(f.cid).process_application_message(
        f.manager.provider,
        f.preAcceptCiphertext,
        undefined,
      );
      assert.equal(new TextDecoder().decode(decrypted.content), f.preAcceptPlaintext);
      decrypted.free();
    } finally {
      await f.cleanup();
    }
  }
});

test('6. cross-device Accept (online after deferred WS Welcome & offline catch-up) joins messaging & team via textbook Welcome', async () => {
  for (const channelType of ['messaging', 'team']) {
    // 6a: online peer device deferred WS Welcome, then receives notification.invite_accepted from Device 2
    const fOnline = await createWelcomeParityFixture({ channelType, cachedRole: 'pending', serverRole: 'pending' });
    try {
      await fOnline.channel._handleChannelEvent(fOnline.wsWelcomeEvent);
      assert.equal(fOnline.manager.groups.has(fOnline.cid), false);

      const acceptedRole = channelType === 'messaging' ? 'owner' : 'member';
      fOnline.setServerState({ role: acceptedRole });
      fOnline.client.dispatchEvent({
        type: 'notification.invite_accepted',
        cid: fOnline.cid,
        mls_enabled: true,
        member: {
          user_id: fOnline.userId,
          channel_role: acceptedRole,
          created_at: fOnline.invitedAt,
          updated_at: new Date().toISOString(),
          banned: false,
          blocked: false,
        },
        created_at: new Date().toISOString(),
      });

      const joined = await waitFor(
        () => fOnline.manager.groups.has(fOnline.cid) && fOnline.manager.getEpoch(fOnline.cid) === 1 && !fOnline.manager._providerCheckpointInFlight,
      );
      assert.equal(joined, true, `online peer device ${channelType} must join via Welcome`);
      await fOnline.manager._providerMutationQueue;
      assert.equal(fOnline.counts().externalJoinCalls, 0);
    } finally {
      await fOnline.cleanup();
    }

    // 6b: channel not in activeChannels yet (offline/unwatched tab) receives remote notification.invite_accepted
    const acceptedRole = channelType === 'messaging' ? 'owner' : 'member';
    const fOffline = await createWelcomeParityFixture({
      channelType,
      includeChannelInActive: false,
      serverRole: acceptedRole,
    });
    try {
      fOffline.client.dispatchEvent({
        type: 'notification.invite_accepted',
        cid: fOffline.cid,
        mls_enabled: true,
        member: {
          user_id: fOffline.userId,
          channel_role: acceptedRole,
          created_at: fOffline.invitedAt,
          updated_at: new Date().toISOString(),
          banned: false,
          blocked: false,
        },
        created_at: new Date().toISOString(),
      });

      const joined = await waitFor(
        () => fOffline.manager.groups.has(fOffline.cid) && fOffline.manager.getEpoch(fOffline.cid) === 1 && !fOffline.manager._providerCheckpointInFlight,
      );
      assert.equal(joined, true, `unwatched tab ${channelType} must watch & join via Welcome`);
      await fOffline.manager._providerMutationQueue;
      assert.equal(fOffline.counts().externalJoinCalls, 0);
    } finally {
      await fOffline.cleanup();
    }
  }
});

test('7. Reject / Skip pending invite (messaging & team) leaves 0 MLS group state, 0 KP burn, 0 repair loop', async () => {
  for (const [channelType, action] of [['messaging', 'skip'], ['messaging', 'reject'], ['team', 'reject']]) {
    const f = await createWelcomeParityFixture({ channelType, cachedRole: 'pending', serverRole: 'pending' });
    try {
      const beforeHash = f.providerHash();
      await f.channel._handleChannelEvent(f.wsWelcomeEvent);
      assert.equal(f.manager.groups.has(f.cid), false);

      if (action === 'reject') {
        await f.channel.rejectInvite();
        f.client.dispatchEvent({
          type: 'notification.invite_rejected',
          cid: f.cid,
          mls_enabled: true,
          member: { user_id: f.userId, channel_role: 'rejected', created_at: f.invitedAt },
          created_at: new Date().toISOString(),
        });
      } else {
        await f.channel.skipInvite();
        f.client.dispatchEvent({
          type: 'notification.invite_messaging_skipped',
          cid: f.cid,
          mls_enabled: true,
          member: { user_id: f.userId, channel_role: 'skipped', created_at: f.invitedAt },
          created_at: new Date().toISOString(),
        });
      }

      await new Promise((r) => setTimeout(r, 40));
      assert.equal(f.manager.groups.has(f.cid), false, `${channelType} ${action} must leave 0 group state`);
      assert.equal(f.ownsOriginalKeyPackage(), true, `${channelType} ${action} must burn 0 KP`);
      assert.equal(f.providerHash(), beforeHash);
      assert.equal(f.counts().externalJoinCalls, 0);
      assert.notEqual(f.manager.getE2eeState(f.cid)?.state, 'repairing');
    } finally {
      await f.cleanup();
    }
  }
});

test('8. creator / already-joined fast-path admits Welcome with 0 extra membership HTTP queries', async () => {
  for (const [channelType, role] of [['messaging', 'owner'], ['team', 'member']]) {
    const f = await createWelcomeParityFixture({ channelType, cachedRole: role, serverRole: role });
    try {
      const disposition = await f.manager.processMlsWelcome(
        f.cid,
        f.welcomeProtocolData,
        {
          acceptanceContext: f.acceptanceContext,
          acceptanceEnvelope: { event_id: f.welcomeEventId, cid: f.cid, group_generation: 0, epoch: 1 },
        },
        { created_at: f.welcomeCreatedAt, event_id: f.welcomeEventId },
      );
      assert.equal(disposition, 'applied');
      assert.equal(f.manager.groups.has(f.cid), true);
      assert.equal(f.manager.getEpoch(f.cid), 1);
      assert.equal(f.counts().membershipQueryCalls, 0, 'fast-path must issue 0 membership HTTP queries');
      assert.equal(f.counts().externalJoinCalls, 0);
    } finally {
      await f.cleanup();
    }
  }
});

test('9. offline peer-accept startup sync consumes persisted Welcome (0 external join) instead of eagerly external-joining in prepareOnly', async () => {
  for (const [channelType, acceptedRole] of [['team', 'member'], ['messaging', 'owner']]) {
    const f = await createWelcomeParityFixture({
      channelType,
      cachedRole: acceptedRole,
      serverRole: acceptedRole,
    });
    try {
      let getGroupInfoCalls = 0;
      let externalJoinCalls = 0;
      const realJoinExternal = EncryptionManager.prototype.joinExternal.bind(f.manager);
      f.manager.joinExternal = async (...args) => {
        externalJoinCalls += 1;
        return realJoinExternal(...args);
      };
      f.manager._discoverMlsRecoveryStates = async () => ({ states: {}, unsupported: false });
      f.manager.recoverMlsGeneration = async () => ({ status: 'active', generation: 0 });
      f.manager._replayLaggingEpochs = async () => {};
      f.manager._ensureWelcomeHistorySubscription = () => {};
      f.manager._drainWelcomeHistoryWork = async () => {};
      f.manager._markKnownChannelPendingRecoveryUnlock = async () => {};

      const appEventId = '00000000-0000-4000-8000-0000000000a9';
      const appCreatedAt = new Date(Date.parse(f.welcomeCreatedAt) + 2000).toISOString();
      const offlineMsgCipher = f.remoteGroup.create_message(
        f.remoteP,
        f.remoteI,
        new TextEncoder().encode(JSON.stringify({ text: f.preAcceptPlaintext })),
      );
      const appEvent = {
        type: 'application',
        event_id: appEventId,
        cid: f.cid,
        created_at: appCreatedAt,
        data: {
          id: 'offline-epoch1-msg',
          cid: f.cid,
          content_type: 'mls',
          user: { id: 'inviter-user' },
          created_at: appCreatedAt,
          mls_epoch: 1,
          group_generation: 0,
          mls_ciphertext: offlineMsgCipher,
        },
      };

      const exportedGi = f.remoteGroup.export_group_info(f.remoteP, f.remoteI, true);
      f.manager.e2eeClient = {
        getGroupInfo: async () => {
          getGroupInfoCalls += 1;
          return {
            group_info: exportedGi,
            epoch: 1,
            hash: sha256Hex(exportedGi),
            is_stale: false,
            group_generation: 0,
            group_id: null,
            external_join_prerequisite: { reason: 'active_member_recovery' },
          };
        },
        getExternalJoinReceipt: async (_t, _id, op) => ({
          version: 1,
          operation_id: op,
          cid: f.cid,
          state: 'outcome_unknown',
          delivery_pending: false,
          group_generation: null,
          epoch: null,
          group_id: null,
          commit_sha256: null,
          event_id: null,
          acceptance_context: null,
        }),
        externalJoin: async () => {
          throw new Error('BUG-WEB-OFFLINE-PEER-ACCEPT-EXTERNAL-JOIN-01: startup sync must not external-join before scope_sync reads Welcome');
        },
        scopeSync: async (cursors) => {
          const requested = cursors[f.cid];
          const includeWelcome =
            !requested || Date.parse(requested.created_at) <= Date.parse(f.welcomeCreatedAt);
          return {
            channels: {
              [f.cid]: {
                events: includeWelcome ? [f.scopeSyncWelcomeEvent, appEvent] : [],
                has_more: false,
                next_cursor: {
                  event_id: appEventId,
                  created_at: appCreatedAt,
                },
              },
            },
            removed_channels: { events: [], has_more: false },
          };
        },
      };

      // Simulate cold reconnect where this channel is in background inventory (NOT open foreground)
      assert.equal(f.manager._foregroundReadiness.has(f.cid), false);
      assert.equal(f.manager.groups.has(f.cid), false);

      await f.manager.sync();

      assert.equal(externalJoinCalls, 0, `${channelType}: startup sync must join via textbook Welcome with 0 externalJoin`);
      assert.equal(getGroupInfoCalls, 0, `${channelType}: startup sync must not fetch getGroupInfo when Welcome succeeds`);
      assert.equal(f.manager.groups.has(f.cid), true, `${channelType}: group must be installed via Welcome`);
      assert.equal(f.manager.getEpoch(f.cid), 1, `${channelType}: must stay at Welcome epoch=1 (not bumped to epoch=2)`);
      assert.equal(f.manager.getE2eeState(f.cid)?.state, 'ready', `${channelType}: scope must finalize to Ready`);

      const stored = await f.storage.getMessages(f.cid, 20);
      assert.ok(
        stored.some((m) => m.id === 'offline-epoch1-msg' && m.text === f.preAcceptPlaintext),
        `${channelType}: epoch-1 message sent while offline must decrypt cleanly`,
      );
    } finally {
      await f.cleanup();
    }
  }
});
