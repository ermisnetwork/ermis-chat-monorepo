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
const wasmSha = sha256Hex(wasmBinary);

let seq = 0;

function makeEventId(seed) {
  return `00000000-0000-4000-8000-${String(seed).padStart(12, '0')}`;
}

function makeAcceptanceContext(eventId, cid, epoch, payload, acceptedAtSec = Math.floor(Date.now() / 1000), groupGeneration = 0) {
  return {
    version: 1,
    event_id: eventId,
    cid,
    group_generation: groupGeneration,
    epoch,
    accepted_at: acceptedAtSec,
    payload_sha256: sha256Hex(payload),
    provenance: 'bellboy_transition_v1',
  };
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 15));
  }
  return predicate();
}

async function createSessionManager({ userId, deviceId, storage, client }) {
  const manager = new EncryptionManager();
  Object.assign(manager, {
    userId,
    deviceId,
    storage,
    _injectedWasm: wasm,
    _wasmArtifactSha256: wasmSha,
    client,
  });
  await manager._initWasm();
  await manager._initIdentity();
  manager.initialized = true;
  manager.safeArchiveCurrentEpoch = async () => {};
  manager.safeArchiveCurrentEpochForCid = async () => {};
  manager.ensureKeyPackagesFromServer = async () => {};
  manager._armValidationAckRetry = () => {};
  manager._ensureWelcomeHistorySubscription = () => {};
  manager._drainWelcomeHistoryWork = async () => {};
  manager._markKnownChannelPendingRecoveryUnlock = async () => {};
  client.encryptionManager = manager;
  return manager;
}

function createExternalJoinServerAdapter(peerState, cid, {
  allowActiveRecovery = true,
  isStale = false,
  onExternalJoin,
} = {}) {
  const receipts = new Map();
  let getGroupInfoCalls = 0;
  let externalJoinCalls = 0;
  return {
    counts: () => ({ getGroupInfoCalls, externalJoinCalls }),
    getGroupInfo: async () => {
      getGroupInfoCalls += 1;
      const gi = peerState.group.export_group_info(peerState.provider, peerState.identity, true);
      return {
        group_info: new Uint8Array(gi),
        epoch: Number(peerState.group.epoch()),
        hash: sha256Hex(gi),
        is_stale: isStale,
        group_generation: 0,
        group_id: null,
        external_join_prerequisite: allowActiveRecovery ? { reason: 'active_member_recovery' } : null,
      };
    },
    getExternalJoinReceipt: async (_type, _id, operationId) => {
      const saved = receipts.get(operationId);
      if (saved) return structuredClone(saved);
      return {
        version: 1,
        operation_id: operationId,
        cid,
        state: 'outcome_unknown',
        delivery_pending: false,
        group_generation: null,
        epoch: null,
        group_id: null,
        commit_sha256: null,
        event_id: null,
        acceptance_context: null,
      };
    },
    externalJoin: async (_type, _id, body) => {
      externalJoinCalls += 1;
      peerState.group.process_message(peerState.provider, new Uint8Array(body.commit));
      const eventId = makeEventId(900_000 + (++seq));
      const acceptedAt = Math.floor(Date.now() / 1000);
      const context = makeAcceptanceContext(eventId, cid, body.epoch, body.commit, acceptedAt, body.group_generation || 0);
      const receipt = {
        version: 1,
        operation_id: body.operation_id,
        cid,
        state: 'accepted',
        delivery_pending: false,
        group_generation: body.group_generation || 0,
        epoch: body.epoch,
        group_id: body.group_id ?? null,
        commit_sha256: sha256Hex(body.commit),
        group_info_sha256: sha256Hex(body.group_info),
        event_id: eventId,
        acceptance_context: context,
      };
      receipts.set(body.operation_id, receipt);
      onExternalJoin?.(body, receipt);
      return { epoch: body.epoch, event_id: eventId };
    },
  };
}

function advancePeerGroupEpochs(peerState, count) {
  const commits = [];
  for (let i = 0; i < count; i++) {
    const bundle = peerState.group.commit_self_update_with_removals(peerState.provider, peerState.identity, []);
    peerState.group.merge_pending_commit(peerState.provider);
    commits.push({
      epoch: Number(peerState.group.epoch()),
      commit: new Uint8Array(bundle.commit),
    });
  }
  return commits;
}

async function verifyBidirectionalMessaging(manager, cid, peerState, label) {
  // 1. Peer -> Web decrypt via real atomic application receive path
  const fromPeerPlain = `peer-to-web-${label}-${++seq}`;
  const fromPeerCipher = peerState.group.create_message(
    peerState.provider,
    peerState.identity,
    new TextEncoder().encode(JSON.stringify({ text: fromPeerPlain })),
  );
  const rx = await manager.decryptApplicationMessages(cid, [{
    id: `rx-${seq}`,
    cid,
    content_type: 'mls',
    mls_epoch: Number(peerState.group.epoch()),
    group_generation: 0,
    created_at: new Date().toISOString(),
    user: { id: peerState.userId },
    mls_ciphertext: new Uint8Array(fromPeerCipher),
  }]);
  assert.equal(rx.buffered.length, 0, `${label}: post-recovery incoming message must not stay buffered`);
  assert.equal(rx.decrypted.length, 1, `${label}: post-recovery incoming message must decrypt immediately`);
  assert.equal(rx.decrypted[0].text, fromPeerPlain);

  // 2. Web -> Peer encrypt & send via real prepare/send path
  const fromWebPlain = `web-to-peer-${label}-${++seq}`;
  let sentPayload = null;
  const origSend = manager.e2eeClient.sendMessage;
  manager.e2eeClient.sendMessage = async (_t, _id, body) => {
    sentPayload = body.message;
    return { message: { id: body.message.id, created_at: new Date().toISOString() } };
  };
  try {
    const colon = cid.indexOf(':');
    await manager.sendMessage(cid.slice(0, colon), cid.slice(colon + 1), cid, fromWebPlain, makeEventId(800_000 + seq));
  } finally {
    manager.e2eeClient.sendMessage = origSend;
  }
  assert.ok(sentPayload?.mls_ciphertext, `${label}: post-recovery send must emit encrypted ciphertext`);
  assert.equal(sentPayload.mls_epoch, manager.getEpoch(cid));
  const peerDecrypted = peerState.group.process_application_message(
    peerState.provider,
    new Uint8Array(sentPayload.mls_ciphertext),
    undefined,
  );
  const parsed = JSON.parse(new TextDecoder().decode(peerDecrypted.content));
  peerDecrypted.free();
  assert.equal(parsed.text, fromWebPlain, `${label}: peer must decrypt Web post-recovery message`);
}

// ============================================================================
// T1: W-RC1 — deferredFreshJoinCids + scope_sync mls_group_missing &
//     _scopeSyncBlocked deadlock + post-join sync/readiness convergence
// ============================================================================

test('T1a (W-RC1): deferredFreshJoinCids + scope_sync mls_group_missing recovers via External Join, clears _scopeSyncBlocked, and reaches Ready', async () => {
  const n = ++seq;
  const userId = `lcr-t1-user-${n}`;
  const deviceId = `web-t1-${n}`;
  const channelId = `proj:lcr-t1-${n}`;
  const cid = `team:${channelId}`;
  const joinedAt = new Date(Date.now() - 60_000).toISOString();

  const client = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client.userID = userId;
  client.user = { id: userId };
  client.deviceId = deviceId;
  client.wsPromise = Promise.resolve();

  const storage = new IndexedDBEncryptionStorage(userId);
  const manager = await createSessionManager({ userId, deviceId, storage, client });

  // Build peer group at epoch 5 (simulating commits ahead of a fresh login with no matching Welcome)
  const peerP = new wasm.Provider();
  const peerI = new wasm.Identity(peerP, 'owner-t1');
  const peerGroup = wasm.Group.create_with_cid(peerP, peerI, cid);
  const peerState = { userId: 'owner-t1', provider: peerP, identity: peerI, group: peerGroup };
  const commits = advancePeerGroupEpochs(peerState, 5);
  const latestCommit = commits[commits.length - 1];

  const channel = client.channel('team', channelId);
  channel.initialized = true;
  channel.data = { id: channelId, type: 'team', cid, mls_enabled: true, mls_epoch: 5, mls_enabled_at: joinedAt };
  const membership = { user_id: userId, channel_role: 'member', created_at: joinedAt, banned: false, blocked: false };
  channel.state.membership = membership;
  channel.state.members = { [userId]: membership };

  const ejAdapter = createExternalJoinServerAdapter(peerState, cid);
  const commitEventId = makeEventId(1000 + n);
  const commitCreatedAt = new Date(Date.now() - 10_000).toISOString();
  const commitContext = makeAcceptanceContext(commitEventId, cid, latestCommit.epoch, latestCommit.commit);

  // Simulate the exact _rememberScopeSyncBlocked bug surface: if _scopeSyncBlocked
  // records a non-acceptance_metadata_invalid block (e.g. mls_group_missing) during
  // scope_sync, post-sync External Join MUST NOT be skipped by _scopeSyncBlocked,
  // and after joinExternal succeeds, _scopeSyncBlocked must be deleted and the channel
  // must converge to Ready with saved scope_sync cursor.
  const origRemember = manager._rememberScopeSyncBlocked.bind(manager);
  manager._rememberScopeSyncBlocked = (scopeCid, cursor, error) => {
    origRemember(scopeCid, cursor, error);
    if (error?.code === 'mls_group_missing') {
      manager._scopeSyncBlocked.set(scopeCid, {
        cursor: { ...cursor },
        assertCurrent: manager._captureCleanupRevisionGuard(scopeCid),
        group: manager.groups.get(scopeCid),
        marker: manager._groupGenerations.get(scopeCid),
        epoch: manager._localEpoch(scopeCid),
        cycle: manager._scopeSyncBatchObservation,
        retryAt: Date.now() + 30_000,
        code: 'mls_group_missing',
      });
    }
  };

  let scopeSyncCalls = 0;
  manager._discoverMlsRecoveryStates = async () => ({ states: {}, unsupported: false });
  manager.recoverMlsGeneration = async () => ({ status: 'active', generation: 0 });
  manager.e2eeClient = {
    ...ejAdapter,
    scopeSync: async () => {
      scopeSyncCalls += 1;
      if (scopeSyncCalls === 1) {
        return {
          channels: {
            [cid]: {
              events: [{
                type: 'protocol',
                event_id: commitEventId,
                cid,
                created_at: commitCreatedAt,
                data: {
                  type: 'commit',
                  event_id: commitEventId,
                  epoch: latestCommit.epoch,
                  group_generation: 0,
                  commit: latestCommit.commit,
                  acceptance_context: commitContext,
                  user: { id: 'owner-t1' },
                },
              }],
              has_more: false,
              next_cursor: { event_id: commitEventId, created_at: commitCreatedAt },
            },
          },
          removed_channels: { events: [], has_more: false },
        };
      }
      return {
        channels: {
          [cid]: {
            events: [],
            has_more: false,
            next_cursor: { event_id: commitEventId, created_at: new Date().toISOString() },
          },
        },
        removed_channels: { events: [], has_more: false },
      };
    },
  };

  try {
    await manager.sync();

    assert.equal(ejAdapter.counts().externalJoinCalls, 1, 'deferredFreshJoinCids must fall back to External Join on mls_group_missing');
    assert.equal(manager.groups.has(cid), true, 'group must be installed after External Join fallback');
    assert.equal(manager.getEpoch(cid), 6, 'epoch must advance to server epoch + 1');
    assert.equal(manager._scopeSyncBlocked.has(cid), false, '_scopeSyncBlocked must be cleared after joinExternal');
    assert.equal(manager.getE2eeState(cid)?.state, 'ready', 'channel must converge automatically to ready without manual Retry');

    const readyCheck = await manager.ensureChannelReady('team', channelId, cid, { source: 'open' });
    assert.equal(readyCheck.status, 'ready', 'ensureChannelReady(open) must return ready immediately');

    await verifyBidirectionalMessaging(manager, cid, peerState, 'T1a');
  } finally {
    manager.destroy();
    await storage.close();
    peerGroup.free();
    peerI.free();
    peerP.free();
  }
});

test('T1b (W-RC1 safety): acceptance_metadata_invalid in _scopeSyncBlocked still blocks External Join fallback', async () => {
  const n = ++seq;
  const userId = `lcr-t1b-user-${n}`;
  const deviceId = `web-t1b-${n}`;
  const channelId = `proj:lcr-t1b-${n}`;
  const cid = `team:${channelId}`;
  const joinedAt = new Date(Date.now() - 60_000).toISOString();

  const client = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client.userID = userId;
  client.user = { id: userId };
  client.deviceId = deviceId;

  const storage = new IndexedDBEncryptionStorage(userId);
  const manager = await createSessionManager({ userId, deviceId, storage, client });

  const channel = client.channel('team', channelId);
  channel.initialized = true;
  channel.data = { id: channelId, type: 'team', cid, mls_enabled: true, mls_epoch: 5, mls_enabled_at: joinedAt };
  const membership = { user_id: userId, channel_role: 'member', created_at: joinedAt, banned: false, blocked: false };
  channel.state.membership = membership;
  channel.state.members = { [userId]: membership };

  let externalJoinCalls = 0;
  manager.joinExternal = async () => { externalJoinCalls += 1; };
  manager._discoverMlsRecoveryStates = async () => ({ states: {}, unsupported: false });
  manager.recoverMlsGeneration = async () => ({ status: 'active', generation: 0 });
  manager.e2eeClient = {
    getGroupInfo: async () => { throw new Error('must not call getGroupInfo on acceptance_metadata_invalid'); },
    scopeSync: async () => ({
      channels: {
        [cid]: {
          events: [{
            type: 'protocol',
            event_id: makeEventId(1500 + n),
            cid,
            created_at: new Date().toISOString(),
            data: {
              type: 'welcome',
              event_id: makeEventId(1500 + n),
              epoch: 1,
              group_generation: 0,
              welcome: new Uint8Array([1, 2, 3]),
              target_user_ids: [userId],
              target_device_ids: [deviceId],
              acceptance_context: { version: 999 }, // invalid acceptance metadata!
            },
          }],
          has_more: false,
        },
      },
      removed_channels: { events: [], has_more: false },
    }),
  };

  try {
    await manager.sync();
    assert.equal(externalJoinCalls, 0, 'acceptance_metadata_invalid must NOT be bypassed by missingGroupScopeCids');
    assert.equal(manager._scopeSyncBlocked.has(cid), true);
    assert.equal(manager.groups.has(cid), false);
  } finally {
    manager.destroy();
    await storage.close();
  }
});

// ============================================================================
// T2: W-RC1 — Logout -> removed_channels retires stale local group while
//     admitted newer membership exists -> Re-Login without matching Welcome
//     -> clean External Join fallback (and pending invite NEVER external-joins!)
// ============================================================================

test('T2a (W-RC1): Logout -> kick + re-invite + accept (no matching Welcome) -> Re-Login retires stale group, resets cursor, falls back to External Join, and reaches Ready', async () => {
  const n = ++seq;
  const userId = `lcr-t2a-user-${n}`;
  const deviceId = `web-t2a-${n}`;
  const channelId = `proj:lcr-t2a-${n}`;
  const cid = `team:${channelId}`;
  const t1 = '2026-12-14T10:00:00.000Z';
  const tPreRemoval = '2026-12-14T10:01:00.000Z';
  const tKick = '2026-12-14T10:02:00.000Z';
  const tReadd = '2026-12-14T10:05:00.000Z';
  const tPostReaddCommit = '2026-12-14T10:06:00.000Z';

  // Phase 1: Initial session joins at epoch 1 and logs out (IndexedDB retained)
  const storage1 = new IndexedDBEncryptionStorage(userId);
  const client1 = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client1.userID = userId;
  client1.user = { id: userId };
  client1.deviceId = deviceId;
  const mgr1 = await createSessionManager({ userId, deviceId, storage: storage1, client: client1 });

  const peerP = new wasm.Provider();
  const peerI = new wasm.Identity(peerP, 'owner-t2a');
  const peerGroup = wasm.Group.create_with_cid(peerP, peerI, cid);
  const peerState = { userId: 'owner-t2a', provider: peerP, identity: peerI, group: peerGroup };

  const kp1 = mgr1.identity.key_package(mgr1.provider);
  const add1 = peerGroup.add_members(peerP, peerI, [kp1]);
  peerGroup.merge_pending_commit(peerP);
  const tree1 = peerGroup.export_ratchet_tree();
  const localGroup1 = wasm.Group.join_with_welcome(mgr1.provider, add1.welcome, tree1);

  mgr1.groups.set(cid, localGroup1);
  mgr1._groupGenerations.set(cid, {
    cid,
    group_generation: 0,
    group_id: null,
    current_epoch: Number(localGroup1.epoch()),
    status: 'active',
    updated_at: Date.parse(t1),
    welcome_created_at: t1,
  });
  await mgr1._persistProviderStrict();
  await storage1.saveGroupState(cid, mgr1._groupGenerations.get(cid));
  await storage1.saveScopeSyncCursor(cid, { created_at: t1, event_id: makeEventId(2001) });
  await mgr1.storage.saveMessage({ id: 'before-kick', cid, content_type: 'standard', text: 'before-kick-msg', created_at: t1 });

  // Logout (retaining IndexedDB!)
  await client1.disconnectUser();
  await storage1.close();

  // Phase 2: While logged out -> Owner kicks user (epoch 2), advances 4 epochs,
  // re-invites using ANOTHER device's KeyPackage (so this Web device cannot apply Welcome!),
  // user accepts on another device, and group advances to epoch 8.
  peerGroup.commit_member_removals(peerP, peerI, [userId]);
  peerGroup.merge_pending_commit(peerP); // epoch 2
  const preRemovalCommit = advancePeerGroupEpochs(peerState, 1)[0]; // epoch 3
  advancePeerGroupEpochs(peerState, 3); // epoch 6
  const otherDeviceP = new wasm.Provider();
  const otherDeviceI = new wasm.Identity(otherDeviceP, userId);
  const otherKp = otherDeviceI.key_package(otherDeviceP);
  peerGroup.add_members(peerP, peerI, [otherKp]);
  peerGroup.merge_pending_commit(peerP); // epoch 7
  const postReaddCommit = advancePeerGroupEpochs(peerState, 1)[0]; // epoch 8

  // Phase 3: Re-login on Web with retained IndexedDB
  const storage2 = new IndexedDBEncryptionStorage(userId);
  const client2 = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client2.userID = userId;
  client2.user = { id: userId };
  client2.deviceId = deviceId;
  client2.wsPromise = Promise.resolve();
  const mgr2 = await createSessionManager({ userId, deviceId, storage: storage2, client: client2 });

  const channel2 = client2.channel('team', channelId);
  channel2.initialized = true;
  channel2.data = { id: channelId, type: 'team', cid, mls_enabled: true, mls_epoch: 8, mls_enabled_at: t1 };
  const newMembership = { user_id: userId, channel_role: 'member', created_at: tReadd, banned: false, blocked: false };
  channel2.state.membership = newMembership;
  channel2.state.members = { [userId]: newMembership };

  client2.post = async (url) => {
    if (String(url).endsWith(`/channels/team/${channelId}/query`)) {
      return {
        channel: {
          id: channelId,
          type: 'team',
          cid,
          mls_enabled: true,
          mls_epoch: Number(peerGroup.epoch()),
          e2ee: { group_generation: 0, epoch: Number(peerGroup.epoch()) },
        },
        membership: newMembership,
      };
    }
    throw new Error(`Unexpected POST ${url}`);
  };

  const ejAdapter = createExternalJoinServerAdapter(peerState, cid);
  const postCommitEventId = makeEventId(2100 + n);
  const postCommitCtx = makeAcceptanceContext(postCommitEventId, cid, postReaddCommit.epoch, postReaddCommit.commit);
  const tombstoneEventId = makeEventId(2200 + n);

  let tombstoneDelivered = false;
  mgr2._discoverMlsRecoveryStates = async () => ({ states: {}, unsupported: false });
  mgr2.recoverMlsGeneration = async () => ({ status: 'active', generation: 0 });
  mgr2.e2eeClient = {
    ...ejAdapter,
    scopeSync: async (cursors) => {
      const removedEvents = !tombstoneDelivered
        ? [{
            event_id: tombstoneEventId,
            cid,
            channel_type: 'team',
            channel_id: channelId,
            group_generation: 0,
            removed_at: tKick,
            removed_by: 'owner-t2a',
            removal_type: 'kicked',
            self_remove: false,
          }]
        : [];
      tombstoneDelivered = true;

      // Before external join, server only has commits after re-add (no matching Welcome for this device)
      const requestedAt = cursors[cid]?.created_at ? Date.parse(cursors[cid].created_at) : 0;
      const events = requestedAt < Date.parse(tPostReaddCommit)
        ? [{
            type: 'protocol',
            event_id: postCommitEventId,
            cid,
            created_at: tPostReaddCommit,
            data: {
              type: 'commit',
              event_id: postCommitEventId,
              epoch: postReaddCommit.epoch,
              group_generation: 0,
              commit: postReaddCommit.commit,
              acceptance_context: postCommitCtx,
              user: { id: 'owner-t2a' },
            },
          }]
        : [];
      return {
        channels: {
          [cid]: {
            events,
            has_more: false,
            next_cursor: { event_id: postCommitEventId, created_at: tPostReaddCommit },
          },
        },
        removed_channels: {
          events: removedEvents,
          has_more: false,
          next_cursor: { removed_at: tKick, event_id: tombstoneEventId },
        },
      };
    },
  };

  try {
    await mgr2.sync();

    assert.equal(ejAdapter.counts().externalJoinCalls, 1, 'retired stale group with admitted newer membership must fall back to External Join when no matching Welcome exists');
    assert.equal(mgr2.groups.has(cid), true, 'must install active rejoined group');
    assert.equal(mgr2.getEpoch(cid), 9, 'epoch must be server epoch 8 + 1 = 9');
    assert.equal(mgr2._groupGenerations.get(cid)?.status, 'active', 'marker must transition back from historical to active');
    assert.equal((await storage2.loadMlsCleanupState(cid)).metadata[`mls_removal:v1:${cid}`], null, 'durable removal fence must be cleared atomically on rejoin');
    assert.equal(mgr2._scopeSyncBlocked.has(cid), false);
    assert.equal(mgr2.getE2eeState(cid)?.state, 'ready', 'rejoined channel must converge automatically to ready');

    await verifyBidirectionalMessaging(mgr2, cid, peerState, 'T2a');
  } finally {
    mgr2.destroy();
    await storage2.close();
    otherDeviceI.free();
    otherDeviceP.free();
    peerGroup.free();
    peerI.free();
    peerP.free();
    void preRemovalCommit;
    void tPreRemoval;
  }
});

test('T2b (W-RC1 + WELC-ADM-* invariant): Logout -> kick + pending re-invite retires stale group WITHOUT running External Join', async () => {
  const n = ++seq;
  const userId = `lcr-t2b-user-${n}`;
  const deviceId = `web-t2b-${n}`;
  const channelId = `proj:lcr-t2b-${n}`;
  const cid = `team:${channelId}`;
  const t1 = '2026-12-14T10:00:00.000Z';
  const tKick = '2026-12-14T10:02:00.000Z';
  const tReinvite = '2026-12-14T10:05:00.000Z';

  const storage = new IndexedDBEncryptionStorage(userId);
  const client = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client.userID = userId;
  client.user = { id: userId };
  client.deviceId = deviceId;
  const mgr = await createSessionManager({ userId, deviceId, storage, client });

  const peerP = new wasm.Provider();
  const peerI = new wasm.Identity(peerP, 'owner-t2b');
  const peerGroup = wasm.Group.create_with_cid(peerP, peerI, cid);
  const kp1 = mgr.identity.key_package(mgr.provider);
  const add1 = peerGroup.add_members(peerP, peerI, [kp1]);
  peerGroup.merge_pending_commit(peerP);
  const tree1 = peerGroup.export_ratchet_tree();
  const g1 = wasm.Group.join_with_welcome(mgr.provider, add1.welcome, tree1);

  mgr.groups.set(cid, g1);
  mgr._groupGenerations.set(cid, {
    cid, group_generation: 0, group_id: null, current_epoch: 1,
    status: 'active', updated_at: Date.parse(t1), welcome_created_at: t1,
  });
  await mgr._persistProviderStrict();
  await storage.saveGroupState(cid, mgr._groupGenerations.get(cid));

  const channel = client.channel('team', channelId);
  channel.initialized = true;
  channel.data = { id: channelId, type: 'team', cid, mls_enabled: true, mls_epoch: 3 };
  const pendingMembership = { user_id: userId, channel_role: 'pending', created_at: tReinvite, banned: false, blocked: false };
  channel.state.membership = pendingMembership;
  channel.state.members = { [userId]: pendingMembership };

  let externalJoinCalls = 0;
  mgr.joinExternal = async () => { externalJoinCalls += 1; throw new Error('pending invite must never external-join'); };
  mgr._discoverMlsRecoveryStates = async () => ({ states: {}, unsupported: false });
  mgr.recoverMlsGeneration = async () => ({ status: 'active', generation: 0 });
  const tombstoneEventId = makeEventId(2500 + n);
  mgr.e2eeClient = {
    getGroupInfo: async () => { throw new Error('pending invite must never call getGroupInfo'); },
    scopeSync: async (cursors) => ({
      channels: cursors[cid] ? { [cid]: { events: [], has_more: false } } : {},
      removed_channels: {
        events: [{
          event_id: tombstoneEventId, cid, channel_type: 'team', channel_id: channelId,
          group_generation: 0, removed_at: tKick, removed_by: 'owner-t2b', removal_type: 'kicked',
        }],
        has_more: false,
        next_cursor: { removed_at: tKick, event_id: tombstoneEventId },
      },
    }),
  };

  try {
    await mgr.sync();
    assert.equal(mgr.groups.has(cid), false, 'stale group must be retired');
    assert.equal(externalJoinCalls, 0, 'pending invite must NEVER trigger External Join');
  } finally {
    mgr.destroy();
    await storage.close();
    peerGroup.free();
    peerI.free();
    peerP.free();
  }
});

// ============================================================================
// T3: W-RC1 — Logout -> Retained local group lagging +20 epochs with
//     history_gap / unbridgeable Commit -> Re-Login -> automatic recovery
// ============================================================================

test('T3a (W-RC1): Logout -> retained group lagging +20 epochs with history_gap recovers automatically via retained External Join, preserves history plaintext, and reaches Ready', async () => {
  const n = ++seq;
  const userId = `lcr-t3a-user-${n}`;
  const deviceId = `web-t3a-${n}`;
  const channelId = `proj:lcr-t3a-${n}`;
  const cid = `team:${channelId}`;
  const t1 = '2026-12-14T10:00:00.000Z';

  // Phase 1: Initial login joins epoch 1, reaches Ready (writes bootstrap milestone!), stores plaintext, logs out
  const storage1 = new IndexedDBEncryptionStorage(userId);
  const client1 = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client1.userID = userId;
  client1.user = { id: userId };
  client1.deviceId = deviceId;
  const mgr1 = await createSessionManager({ userId, deviceId, storage: storage1, client: client1 });

  const peerP = new wasm.Provider();
  const peerI = new wasm.Identity(peerP, 'owner-t3a');
  const peerGroup = wasm.Group.create_with_cid(peerP, peerI, cid);
  const peerState = { userId: 'owner-t3a', provider: peerP, identity: peerI, group: peerGroup };

  const kp1 = mgr1.identity.key_package(mgr1.provider);
  const add1 = peerGroup.add_members(peerP, peerI, [kp1]);
  peerGroup.merge_pending_commit(peerP);
  const tree1 = peerGroup.export_ratchet_tree();
  const localGroup1 = wasm.Group.join_with_welcome(mgr1.provider, add1.welcome, tree1);

  const ch1 = client1.channel('team', channelId);
  ch1.initialized = true;
  ch1.data = { id: channelId, type: 'team', cid, mls_enabled: true, mls_epoch: 1, mls_enabled_at: t1 };
  const membership = { user_id: userId, channel_role: 'member', created_at: t1, banned: false, blocked: false };
  ch1.state.membership = membership;
  ch1.state.members = { [userId]: membership };

  mgr1.groups.set(cid, localGroup1);
  mgr1._groupGenerations.set(cid, {
    cid, group_generation: 0, group_id: null, current_epoch: 1,
    status: 'active', updated_at: Date.parse(t1), welcome_created_at: t1,
  });
  await mgr1._persistProviderStrict();
  await storage1.saveGroupState(cid, mgr1._groupGenerations.get(cid));
  await storage1.saveScopeSyncCursor(cid, { created_at: t1, event_id: makeEventId(3001) });
  await mgr1._checkpointBootstrap(cid); // Simulate real prior Ready session milestone!
  await storage1.saveMessage({
    id: 'pre-logout-plaintext',
    cid,
    content_type: 'standard',
    text: 'retained-pre-logout-history',
    created_at: t1,
  });

  // Logout (retaining IndexedDB!)
  await client1.disconnectUser();
  await storage1.close();

  // Phase 2: While logged out, peers advance +20 epochs (1 -> 21) and intermediate commits are pruned (history_gap)
  const commits = advancePeerGroupEpochs(peerState, 20);
  const epoch21Commit = commits[commits.length - 1];
  assert.equal(epoch21Commit.epoch, 21);

  // Phase 3: Re-login on Web with retained IndexedDB
  const storage2 = new IndexedDBEncryptionStorage(userId);
  const client2 = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client2.userID = userId;
  client2.user = { id: userId };
  client2.deviceId = deviceId;
  client2.wsPromise = Promise.resolve();
  const mgr2 = await createSessionManager({ userId, deviceId, storage: storage2, client: client2 });

  const ch2 = client2.channel('team', channelId);
  ch2.initialized = true;
  ch2.data = {
    id: channelId,
    type: 'team',
    cid,
    mls_enabled: true,
    mls_epoch: 21,
    e2ee: { group_generation: 0, epoch: 21 },
    mls_enabled_at: t1,
  };
  ch2.state.membership = membership;
  ch2.state.members = { [userId]: membership };

  const ejAdapter = createExternalJoinServerAdapter(peerState, cid);
  const commit21EventId = makeEventId(3100 + n);
  const commit21Time = '2026-12-14T10:30:00.000Z';
  const commit21Ctx = makeAcceptanceContext(commit21EventId, cid, 21, epoch21Commit.commit);

  mgr2._discoverMlsRecoveryStates = async (cids) => {
    const states = {};
    if (cids.includes(cid)) {
      states[cid] = {
        result: 'state',
        generation: { group_generation: 0, group_id: null, current_epoch: 21 },
      };
    }
    return { states, unsupported: false };
  };
  mgr2.recoverMlsGeneration = async () => ({ status: 'active', generation: 0 });
  mgr2.e2eeClient = {
    ...ejAdapter,
    scopeSync: async (cursors) => {
      // Only commit 21 is returned (commits 2..20 missing -> mls_protocol_epoch_gap / history_gap!)
      const reqAt = cursors[cid]?.created_at ? Date.parse(cursors[cid].created_at) : 0;
      const includeCommit21 = reqAt < Date.parse(commit21Time);
      return {
        channels: {
          [cid]: {
            events: includeCommit21
              ? [{
                  type: 'protocol',
                  event_id: commit21EventId,
                  cid,
                  created_at: commit21Time,
                  data: {
                    type: 'commit',
                    event_id: commit21EventId,
                    epoch: 21,
                    group_generation: 0,
                    commit: epoch21Commit.commit,
                    acceptance_context: commit21Ctx,
                    user: { id: 'owner-t3a' },
                  },
                }]
              : [],
            has_more: false,
            next_cursor: { event_id: commit21EventId, created_at: commit21Time },
          },
        },
        removed_channels: { events: [], has_more: false },
      };
    },
  };

  try {
    await mgr2.sync();

    assert.equal(ejAdapter.counts().externalJoinCalls, 1, 'unbridgeable +20 epoch lag must auto-recover via retained External Join');
    assert.equal(mgr2.groups.has(cid), true);
    assert.equal(mgr2.getEpoch(cid), 22, 'retained External Join must advance group to epoch 21 + 1 = 22');
    assert.equal(mgr2.getE2eeState(cid)?.state, 'ready', 'recovered retained group must converge automatically to ready');
    assert.equal((await storage2.loadMessage('pre-logout-plaintext'))?.text, 'retained-pre-logout-history', 'retained plaintext history must be preserved');

    await verifyBidirectionalMessaging(mgr2, cid, peerState, 'T3a');
  } finally {
    mgr2.destroy();
    await storage2.close();
    peerGroup.free();
    peerI.free();
    peerP.free();
  }
});

test('T3b (W-RC1): Logout -> retained group lagging +20 epochs with deliverable commits replays cleanly (0 External Join) and reaches Ready', async () => {
  const n = ++seq;
  const userId = `lcr-t3b-user-${n}`;
  const deviceId = `web-t3b-${n}`;
  const channelId = `proj:lcr-t3b-${n}`;
  const cid = `team:${channelId}`;
  const t1 = '2026-12-14T10:00:00.000Z';

  const storage1 = new IndexedDBEncryptionStorage(userId);
  const client1 = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client1.userID = userId;
  client1.user = { id: userId };
  client1.deviceId = deviceId;
  const mgr1 = await createSessionManager({ userId, deviceId, storage: storage1, client: client1 });

  const peerP = new wasm.Provider();
  const peerI = new wasm.Identity(peerP, 'owner-t3b');
  const peerGroup = wasm.Group.create_with_cid(peerP, peerI, cid);
  const peerState = { userId: 'owner-t3b', provider: peerP, identity: peerI, group: peerGroup };

  const kp1 = mgr1.identity.key_package(mgr1.provider);
  const add1 = peerGroup.add_members(peerP, peerI, [kp1]);
  peerGroup.merge_pending_commit(peerP);
  const tree1 = peerGroup.export_ratchet_tree();
  const localGroup1 = wasm.Group.join_with_welcome(mgr1.provider, add1.welcome, tree1);

  mgr1.groups.set(cid, localGroup1);
  mgr1._groupGenerations.set(cid, {
    cid, group_generation: 0, group_id: null, current_epoch: 1,
    status: 'active', updated_at: Date.parse(t1), welcome_created_at: t1,
  });
  await mgr1._persistProviderStrict();
  await storage1.saveGroupState(cid, mgr1._groupGenerations.get(cid));
  // Simulate saved cursor ahead of earlier commits (commits 16..21 appear on forward page -> mls_protocol_epoch_gap -> _replayLaggingEpochs rewind)
  await storage1.saveScopeSyncCursor(cid, { created_at: '2026-12-14T10:15:00.000Z', event_id: makeEventId(3501) });
  await client1.disconnectUser();
  await storage1.close();

  const commits = advancePeerGroupEpochs(peerState, 20); // epochs 2..21
  const commitEvents = commits.map((c, idx) => {
    const evId = makeEventId(3600 + n * 100 + idx);
    const createdAt = new Date(Date.parse(t1) + (idx + 1) * 60_000).toISOString();
    return {
      type: 'protocol',
      event_id: evId,
      cid,
      created_at: createdAt,
      data: {
        type: 'commit',
        event_id: evId,
        epoch: c.epoch,
        group_generation: 0,
        commit: c.commit,
        acceptance_context: makeAcceptanceContext(evId, cid, c.epoch, c.commit),
        user: { id: 'owner-t3b' },
      },
    };
  });

  const storage2 = new IndexedDBEncryptionStorage(userId);
  const client2 = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client2.userID = userId;
  client2.user = { id: userId };
  client2.deviceId = deviceId;
  client2.wsPromise = Promise.resolve();
  const mgr2 = await createSessionManager({ userId, deviceId, storage: storage2, client: client2 });

  const ch2 = client2.channel('team', channelId);
  ch2.initialized = true;
  ch2.data = { id: channelId, type: 'team', cid, mls_enabled: true, mls_epoch: 21, e2ee: { group_generation: 0, epoch: 21 }, mls_enabled_at: t1 };
  const membership = { user_id: userId, channel_role: 'member', created_at: t1, banned: false, blocked: false };
  ch2.state.membership = membership;
  ch2.state.members = { [userId]: membership };

  const ejAdapter = createExternalJoinServerAdapter(peerState, cid);
  mgr2._discoverMlsRecoveryStates = async () => ({
    states: { [cid]: { result: 'state', generation: { group_generation: 0, group_id: null, current_epoch: 21 } } },
    unsupported: false,
  });
  mgr2.recoverMlsGeneration = async () => ({ status: 'active', generation: 0 });
  mgr2.e2eeClient = {
    ...ejAdapter,
    scopeSync: async (cursors) => {
      const reqAt = cursors[cid]?.created_at ? Date.parse(cursors[cid].created_at) : 0;
      const filtered = commitEvents.filter((ev) => Date.parse(ev.created_at) > reqAt);
      const last = filtered[filtered.length - 1] || commitEvents[commitEvents.length - 1];
      return {
        channels: {
          [cid]: {
            events: filtered,
            has_more: false,
            next_cursor: { event_id: last.event_id, created_at: last.created_at },
          },
        },
        removed_channels: { events: [], has_more: false },
      };
    },
  };

  try {
    await mgr2.sync();

    assert.equal(ejAdapter.counts().externalJoinCalls, 0, 'deliverable +20 commits must replay with 0 External Join');
    assert.equal(mgr2.getEpoch(cid), 21, 'replay must catch up to epoch 21');
    assert.equal(mgr2.getE2eeState(cid)?.state, 'ready', 'after _replayLaggingEpochs catches up, sync() must finalize to ready (not blocked)');

    await verifyBidirectionalMessaging(mgr2, cid, peerState, 'T3b');
  } finally {
    mgr2.destroy();
    await storage2.close();
    peerGroup.free();
    peerI.free();
    peerP.free();
  }
});

// ============================================================================
// T4: W-RC2 — 20x Reject -> Re-Invite storm (Invitee + Owner) & Logout hygiene
// ============================================================================

test('T4a (W-RC2): 20x Reject -> Re-Invite storm preserves 0 early group, 0 KP burn, 0 spurious channel HTTP/400s, ghost eviction without self_remove, and textbook Welcome on final Accept', async () => {
  const n = ++seq;
  const ownerId = `lcr-owner-${n}`;
  const bobId = `lcr-bob-${n}`;
  const channelId = `proj:lcr-storm-${n}`;
  const cid = `team:${channelId}`;

  // Setup Owner
  const ownerClient = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  ownerClient.userID = ownerId;
  ownerClient.user = { id: ownerId };
  ownerClient.deviceId = `owner-dev-${n}`;
  ownerClient.wsPromise = Promise.resolve();
  const ownerStorage = new IndexedDBEncryptionStorage(ownerId);
  const ownerMgr = await createSessionManager({ userId: ownerId, deviceId: `owner-dev-${n}`, storage: ownerStorage, client: ownerClient });

  const ownerChannel = ownerClient.channel('team', channelId);
  ownerChannel.initialized = true;
  ownerChannel.data = {
    id: channelId, type: 'team', cid, mls_enabled: true,
    created_by: { id: ownerId },
    members: [{ user_id: ownerId, channel_role: 'owner' }],
  };
  ownerChannel.state.membership = { user_id: ownerId, channel_role: 'owner', created_at: '2026-12-14T09:00:00.000Z' };
  ownerChannel.state.members = { [ownerId]: ownerChannel.state.membership };
  ownerChannel.watch = async () => ({ channel: ownerChannel.data });

  const ownerGroup = wasm.Group.create_with_cid(ownerMgr.provider, ownerMgr.identity, cid);
  ownerMgr.groups.set(cid, ownerGroup);
  ownerMgr._groupGenerations.set(cid, {
    cid, group_generation: 0, group_id: null, current_epoch: 0, status: 'active', updated_at: Date.now(),
  });
  await ownerMgr._persistProviderStrict();
  await ownerStorage.saveGroupState(cid, ownerMgr._groupGenerations.get(cid));

  // Setup Bob (Invitee)
  const bobClient = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  bobClient.userID = bobId;
  bobClient.user = { id: bobId };
  bobClient.deviceId = `bob-dev-${n}`;
  bobClient.wsPromise = Promise.resolve();
  bobClient.state.updateUsers([{ id: bobId, name: 'Bob' }, { id: ownerId, name: 'Owner' }]);
  const bobStorage = new IndexedDBEncryptionStorage(bobId);
  const bobMgr = await createSessionManager({ userId: bobId, deviceId: `bob-dev-${n}`, storage: bobStorage, client: bobClient });

  // Pre-generate 25 KeyPackages for Bob (persisted in Bob's provider)
  const kpPool = [];
  for (let i = 0; i < 25; i++) {
    const kp = bobMgr.identity.key_package(bobMgr.provider);
    const ref = new Uint8Array(kp.hash_ref(bobMgr.provider));
    const bytes = new Uint8Array(kp.to_bytes());
    kp.free();
    kpPool.push({ bytes, ref });
  }
  await bobMgr._persistProviderStrict();
  const initialIdentityBytes = await bobStorage.loadIdentity(bobId, bobMgr.deviceId);
  const bobProviderBeforeStorm = sha256Hex(bobMgr.provider.to_bytes());

  const bobOwnsKeyPackageRef = (ref) => {
    const p = wasm.Provider.from_bytes(bobMgr.provider.to_bytes());
    const id = wasm.Identity.from_bytes(p, initialIdentityBytes);
    const owns = id.owns_key_package_ref(p, ref);
    id.free();
    p.free();
    return owns;
  };

  let latestWelcomeBundle = null;
  let bobServerRole = null;
  let bobInvitedAt = null;
  let bobExternalJoinCalls = 0;
  const spuriousBobChannelPosts = [];
  let inRejectWindow = false;

  bobMgr.joinExternal = async () => {
    bobExternalJoinCalls += 1;
    throw new Error('final accept must join via textbook Welcome with 0 external join');
  };

  ownerChannel.addMembersE2ee = async (_members, body) => {
    latestWelcomeBundle = body;
    return { channel: ownerChannel.data };
  };

  let kpIdx = 0;
  ownerMgr.e2eeClient = {
    getKeyPackagesByUserIds: async () => {
      const next = kpPool[kpIdx++];
      return {
        members: [{
          user_id: bobId,
          key_packages: [{ device_id: bobMgr.deviceId, key_package: next.bytes }],
        }],
      };
    },
  };

  bobClient.post = async (url) => {
    if (url.endsWith(`/invites/team/${channelId}/reject`)) {
      bobServerRole = 'rejected';
      inRejectWindow = true;
      return {};
    }
    if (url.endsWith(`/invites/team/${channelId}/accept`)) {
      bobServerRole = 'member';
      inRejectWindow = false;
      return {};
    }
    if (inRejectWindow && url.includes(`/channels/team/${channelId}`)) {
      spuriousBobChannelPosts.push(url);
      throw { response: { status: 400, data: { message: 'not a channel member' } } };
    }
    if (url.endsWith(`/channels/team/${channelId}/query`)) {
      const m = { user_id: bobId, channel_role: bobServerRole, created_at: bobInvitedAt, banned: false, blocked: false, user: { id: bobId } };
      return {
        channel: {
          id: channelId, type: 'team', cid, mls_enabled: true,
          mls_epoch: ownerMgr.getEpoch(cid),
          e2ee: { group_generation: 0, epoch: ownerMgr.getEpoch(cid) },
          members: [m],
        },
        membership: bobServerRole === 'rejected' ? null : m,
        messages: [],
        pinned_messages: [],
        watchers: [],
        read: [],
      };
    }
    throw new Error(`Unexpected Bob POST ${url}`);
  };

  try {
    const CYCLES = 20;
    const baseMs = Date.parse('2026-12-14T11:00:00.000Z');
    for (let cycle = 1; cycle <= CYCLES; cycle++) {
      inRejectWindow = false;
      bobServerRole = 'pending';
      bobInvitedAt = new Date(baseMs + cycle * 10_000).toISOString();
      const rejectAt = new Date(baseMs + cycle * 10_000 + 2_000).toISOString();

      // 1. Owner adds Bob (bundling previous cycle's ghost removal cleanly!)
      await ownerMgr.addMembers('team', channelId, cid, [bobId]);
      assert.equal(ownerMgr.getEpoch(cid), cycle, `Owner epoch should advance cleanly to ${cycle}`);
      ownerChannel.state.members[bobId] = { user_id: bobId, channel_role: 'pending', created_at: bobInvitedAt };
      ownerChannel.data.members = [
        { user_id: ownerId, channel_role: 'owner' },
        { user_id: bobId, channel_role: 'pending', created_at: bobInvitedAt },
      ];

      // 2. Bob receives pending channel + WS Welcome -> MUST defer (0 group, 0 KP burn)
      const bobCh = bobClient.channel('team', channelId);
      bobCh.initialized = true;
      bobCh.data = { id: channelId, type: 'team', cid, mls_enabled: true, mls_enabled_at: bobInvitedAt, members: [] };
      const pendingM = { user_id: bobId, channel_role: 'pending', created_at: bobInvitedAt, banned: false, blocked: false };
      bobCh.state.membership = pendingM;
      bobCh.state.members = { [bobId]: pendingM };
      bobCh.state.unreadCount = 1;

      const welcomeEvId = makeEventId(40_000 + n * 100 + cycle);
      const welcomeCtx = makeAcceptanceContext(welcomeEvId, cid, cycle, latestWelcomeBundle.welcome, Math.floor(Date.parse(bobInvitedAt) / 1000));
      await bobCh._handleChannelEvent({
        type: 'protocol',
        cid,
        channel_type: 'team',
        channel_id: channelId,
        event_id: welcomeEvId,
        created_at: bobInvitedAt,
        protocol_data: {
          type: 'welcome',
          event_id: welcomeEvId,
          epoch: cycle,
          group_generation: 0,
          welcome: new Uint8Array(latestWelcomeBundle.welcome),
          ratchet_tree: new Uint8Array(latestWelcomeBundle.ratchet_tree),
          target_user_ids: [bobId],
          target_device_ids: [bobMgr.deviceId],
          acceptance_context: welcomeCtx,
          user: { id: ownerId },
        },
      });
      assert.equal(bobMgr.groups.has(cid), false, `cycle ${cycle}: pending invite must leave 0 MLS group state`);
      assert.equal(bobOwnsKeyPackageRef(kpPool[cycle - 1].ref), true, `cycle ${cycle}: pending invite must burn 0 KP`);

      // 3. Bob rejects invite AND stale/racing UI calls markRead() & WS notification.invite_rejected arrives
      await bobCh.rejectInvite();
      assert.equal(bobClient.activeChannels[cid], undefined, `cycle ${cycle}: rejectInvite must immediately remove channel from activeChannels`);
      await bobCh.markRead(); // MUST be a 0-HTTP no-op!
      assert.equal(spuriousBobChannelPosts.length, 0, `cycle ${cycle}: markRead after rejectInvite must fire 0 HTTP calls`);

      bobClient.dispatchEvent({
        type: 'notification.invite_rejected',
        cid,
        mls_enabled: true,
        member: { user_id: bobId, channel_role: 'rejected', created_at: bobInvitedAt },
        created_at: rejectAt,
      });
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(bobClient.activeChannels[cid], undefined, `cycle ${cycle}: rejected channel must stay removed from activeChannels`);
      assert.equal(bobMgr.groups.has(cid), false);

      // 4. Owner handles Bob's reject: odd cycles via realtime WS (even without mls_enabled flag),
      //    even cycles via offline scope_sync (without self_remove flag!)
      if (cycle % 2 === 1) {
        await ownerChannel._handleChannelEvent({
          type: 'notification.invite_rejected',
          cid,
          // intentionally omit event.mls_enabled on half of realtime events to verify fallback to _isEffectiveE2ee()
          ...(cycle % 4 === 1 ? { mls_enabled: true } : {}),
          member: { user_id: bobId, channel_role: 'rejected', created_at: bobInvitedAt },
          created_at: rejectAt,
        });
      } else {
        await ownerMgr._processChannelEvents(cid, [{
          type: 'invite_rejected',
          event_id: makeEventId(45_000 + n * 100 + cycle),
          cid,
          created_at: rejectAt,
          data: {
            // intentionally NO self_remove flag (Bellboy contract!)
            mls_enabled: cycle % 4 === 0 ? true : undefined,
            member: { user_id: bobId, channel_role: 'rejected' },
          },
        }], { created_at: bobInvitedAt, event_id: makeEventId(44_000 + cycle) });
      }
      assert.equal(ownerMgr._pendingEvictions.get(cid)?.has(bobId), true, `cycle ${cycle}: Owner must queue Bob for pending ghost eviction`);
      assert.equal(ownerChannel.state.members[bobId], undefined, `cycle ${cycle}: Owner state.members must remove rejected Bob`);
      assert.equal(ownerChannel.data.members.some((m) => m.user_id === bobId), false, `cycle ${cycle}: Owner data.members must remove rejected Bob`);
    }

    assert.equal(spuriousBobChannelPosts.length, 0, '0 spurious HTTP 400 requests across all 20 reject cycles');
    assert.equal(sha256Hex(bobMgr.provider.to_bytes()), bobProviderBeforeStorm, 'Bob provider must remain byte-identical across 20 rejected invites');

    // Cycle 21: Final Re-Invite -> Accept -> Textbook Welcome join (external_join_delta == 0)!
    inRejectWindow = false;
    bobServerRole = 'pending';
    bobInvitedAt = new Date(baseMs + 21 * 10_000).toISOString();
    await ownerMgr.addMembers('team', channelId, cid, [bobId]);
    const finalEpoch = ownerMgr.getEpoch(cid);
    assert.equal(finalEpoch, 21);

    const finalWelcomeEvId = makeEventId(49_999 + n);
    const finalWelcomeCtx = makeAcceptanceContext(finalWelcomeEvId, cid, finalEpoch, latestWelcomeBundle.welcome, Math.floor(Date.parse(bobInvitedAt) / 1000));
    const finalWelcomeEvent = {
      type: 'protocol',
      event_id: finalWelcomeEvId,
      cid,
      created_at: bobInvitedAt,
      data: {
        type: 'welcome',
        event_id: finalWelcomeEvId,
        epoch: finalEpoch,
        group_generation: 0,
        welcome: new Uint8Array(latestWelcomeBundle.welcome),
        ratchet_tree: new Uint8Array(latestWelcomeBundle.ratchet_tree),
        target_user_ids: [bobId],
        target_device_ids: [bobMgr.deviceId],
        acceptance_context: finalWelcomeCtx,
        user: { id: ownerId },
      },
    };

    bobMgr.e2eeClient = {
      scopeSync: async (cursors) => {
        const req = cursors[cid];
        const sendWelcome = !req || Date.parse(req.created_at) <= Date.parse(bobInvitedAt);
        return {
          channels: {
            [cid]: {
              events: sendWelcome ? [finalWelcomeEvent] : [],
              has_more: false,
              next_cursor: { event_id: finalWelcomeEvId, created_at: bobInvitedAt },
            },
          },
          removed_channels: { events: [], has_more: false },
        };
      },
      getGroupInfo: async () => { throw new Error('must not call getGroupInfo on textbook Welcome accept'); },
    };

    const bobFinalCh = bobClient.channel('team', channelId);
    bobFinalCh.initialized = true;
    bobFinalCh.data = { id: channelId, type: 'team', cid, mls_enabled: true, mls_enabled_at: bobInvitedAt, members: [] };
    const finalPending = { user_id: bobId, channel_role: 'pending', created_at: bobInvitedAt, banned: false, blocked: false };
    bobFinalCh.state.membership = finalPending;
    bobFinalCh.state.members = { [bobId]: finalPending };

    await bobFinalCh.acceptInvite('accept');
    bobClient.dispatchEvent({
      type: 'notification.invite_accepted',
      cid,
      mls_enabled: true,
      member: { user_id: bobId, channel_role: 'member', created_at: bobInvitedAt, updated_at: new Date().toISOString(), banned: false, blocked: false },
      created_at: new Date().toISOString(),
    });

    const joined = await waitFor(() => bobMgr.groups.has(cid) && bobMgr.getEpoch(cid) === finalEpoch && !bobMgr._providerCheckpointInFlight);
    assert.equal(joined, true, 'final Accept after 20 rejects must join via textbook Welcome');
    await bobMgr._providerMutationQueue;
    assert.equal(bobExternalJoinCalls, 0, 'external_join_delta must be 0 on final Accept');

    const ownerState = { userId: ownerId, provider: ownerMgr.provider, identity: ownerMgr.identity, group: ownerMgr.groups.get(cid) };
    await verifyBidirectionalMessaging(bobMgr, cid, ownerState, 'T4a-final-accept');
  } finally {
    ownerMgr.destroy();
    bobMgr.destroy();
    await ownerStorage.close();
    await bobStorage.close();
  }
});

test('T4b (W-RC2): disconnectUser() + destroy() clear all stale MLS/client maps and reject in-flight query re-injection after rejectInvite', async () => {
  const n = ++seq;
  const userId = `lcr-t4b-user-${n}`;
  const deviceId = `web-t4b-${n}`;
  const channelId = `proj:lcr-t4b-${n}`;
  const cid = `team:${channelId}`;

  const client = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client.userID = userId;
  client.user = { id: userId };
  client.deviceId = deviceId;
  client.wsPromise = Promise.resolve();
  const storage = new IndexedDBEncryptionStorage(userId);
  const manager = await createSessionManager({ userId, deviceId, storage, client });

  // 1. Verify an in-flight query() resolving AFTER rejectInvite() does NOT re-inject the dead channel into activeChannels!
  let releaseQuery;
  const queryGate = new Promise((r) => { releaseQuery = r; });
  client.post = async (url) => {
    if (url.endsWith(`/invites/team/${channelId}/reject`)) return {};
    if (url.endsWith(`/channels/team/${channelId}/query`)) {
      await queryGate;
      return {
        channel: { id: channelId, type: 'team', cid, mls_enabled: true, members: [] },
        membership: { user_id: userId, channel_role: 'pending' },
        messages: [],
        pinned_messages: [],
        watchers: [],
        read: [],
      };
    }
    throw new Error(`Unexpected POST ${url}`);
  };

  const ch = client.channel('team', channelId);
  ch.state.membership = { user_id: userId, channel_role: 'pending', created_at: new Date().toISOString() };
  const inFlightQuery = ch.query({ messages: { limit: 10 } });
  await Promise.resolve();
  await ch.rejectInvite();
  assert.equal(client.activeChannels[cid], undefined);
  releaseQuery();
  await inFlightQuery;
  assert.equal(client.activeChannels[cid], undefined, 'in-flight query resolving after rejectInvite must NOT re-inject rejected channel into activeChannels');

  // 2. Verify disconnectUser() + manager.destroy() clear all stale MLS/client state maps
  manager._groupGenerations.set(cid, { cid, group_generation: 0, group_id: null, current_epoch: 1, status: 'active', updated_at: 1 });
  manager._mlsCleanupRevisions.set(cid, {});
  manager._scopeSyncBlocked.set(cid, { cursor: { created_at: new Date().toISOString(), event_id: '0' }, assertCurrent: () => {}, group: null, marker: null, cycle: null, retryAt: Date.now() + 30_000, code: 'acceptance_metadata_invalid' });
  manager._externalJoinCandidates.set(cid, { cid });
  manager._lastHistoryMissSyncAt.set(cid, Date.now());
  client._mlsRemovalQueues.set(cid, Promise.resolve());
  client._startupMetadata.set(cid, {});

  await client.disconnectUser();

  assert.equal(manager._groupGenerations.size, 0, 'destroy() must clear _groupGenerations');
  assert.equal(manager._mlsCleanupRevisions.size, 0, 'destroy() must clear _mlsCleanupRevisions');
  assert.equal(manager._scopeSyncBlocked.size, 0, 'destroy() must clear _scopeSyncBlocked');
  assert.equal(manager._externalJoinCandidates.size, 0, 'destroy() must clear _externalJoinCandidates');
  assert.equal(manager._lastHistoryMissSyncAt.size, 0, 'destroy() must clear _lastHistoryMissSyncAt');
  assert.equal(client._mlsRemovalQueues.size, 0, 'disconnectUser() must clear _mlsRemovalQueues');
  assert.equal(client._startupMetadata.size, 0, 'disconnectUser() must clear _startupMetadata');

  await storage.close();
});

// ============================================================================
// T5: Live Stage A3 Regression — Dormant bootstrapped group on re-login +
//     kick/re-invite tombstone, clobbered removedCursor self-heal, and
//     _recoverEpochStaleGroup localEpoch + RetainedGroupRejoin timestamp
// ============================================================================

test('T5a (Live A3 regression): Dormant bootstrapped group on re-login is retired by removed_channels tombstone and joins via textbook Welcome (0 External Join)', async () => {
  const n = ++seq;
  const userId = `lcr-t5a-user-${n}`;
  const deviceId = `web-t5a-${n}`;
  const channelId = `proj:lcr-t5a-${n}`;
  const cid = `team:${channelId}`;
  const t1 = '2026-12-14T18:07:28.000Z';
  const tKick = '2026-12-14T18:47:05.000Z';
  const tReadd = '2026-12-14T18:47:13.000Z';
  const tPostMsg = '2026-12-14T18:47:20.000Z';

  // Session 1: Join at epoch 1, save bootstrap milestone (making it dormant on next login!), upload extra KP, logout
  const storage1 = new IndexedDBEncryptionStorage(userId);
  const client1 = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client1.userID = userId;
  client1.user = { id: userId };
  client1.deviceId = deviceId;
  const mgr1 = await createSessionManager({ userId, deviceId, storage: storage1, client: client1 });

  const peerP = new wasm.Provider();
  const peerI = new wasm.Identity(peerP, 'owner-t5a');
  const peerGroup = wasm.Group.create_with_cid(peerP, peerI, cid);
  const peerState = { userId: 'owner-t5a', provider: peerP, identity: peerI, group: peerGroup };

  const kp1 = mgr1.identity.key_package(mgr1.provider);
  const kp2 = mgr1.identity.key_package(mgr1.provider); // Published KP used later during re-invite while logged out
  const kp2Bytes = new Uint8Array(kp2.to_bytes());
  kp2.free();

  const add1 = peerGroup.add_members(peerP, peerI, [kp1]);
  peerGroup.merge_pending_commit(peerP);
  const tree1 = peerGroup.export_ratchet_tree();
  const g1 = wasm.Group.join_with_welcome(mgr1.provider, add1.welcome, tree1);

  const ch1 = client1.channel('team', channelId);
  ch1.initialized = true;
  ch1.data = { id: channelId, type: 'team', cid, mls_enabled: true, mls_epoch: 1, mls_enabled_at: t1 };
  const m1 = { user_id: userId, channel_role: 'member', created_at: t1, banned: false, blocked: false };
  ch1.state.membership = m1;
  ch1.state.members = { [userId]: m1 };

  mgr1.groups.set(cid, g1);
  mgr1._groupGenerations.set(cid, {
    cid, group_generation: 0, group_id: null, current_epoch: 1,
    status: 'active', updated_at: Date.parse(t1), welcome_created_at: t1,
  });
  await mgr1._persistProviderStrict();
  await storage1.saveGroupState(cid, mgr1._groupGenerations.get(cid));
  await storage1.saveScopeSyncCursor(cid, { created_at: t1, event_id: makeEventId(5001) });
  await mgr1._checkpointBootstrap(cid); // Crucial: marks channel bootstrapped so next login leaves it DORMANT!
  await client1.disconnectUser();
  await storage1.close();

  // While logged out: kick user, advance epochs, re-invite using kp2 (creating a valid Welcome for this Web device!)
  peerGroup.commit_member_removals(peerP, peerI, [userId]);
  peerGroup.merge_pending_commit(peerP); // epoch 2
  advancePeerGroupEpochs(peerState, 3); // epoch 5
  const kp2Deserialized = wasm.KeyPackage.from_bytes(kp2Bytes);
  const readdBundle = peerGroup.add_members(peerP, peerI, [kp2Deserialized]);
  peerGroup.merge_pending_commit(peerP); // epoch 6
  const readdTree = new Uint8Array(peerGroup.export_ratchet_tree().to_bytes());
  const readdWelcome = new Uint8Array(readdBundle.welcome);
  const readdEpoch = Number(peerGroup.epoch());

  // Session 2: Re-login with retained IndexedDB (group starts dormant in completedBootstrap!)
  const storage2 = new IndexedDBEncryptionStorage(userId);
  const client2 = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client2.userID = userId;
  client2.user = { id: userId };
  client2.deviceId = deviceId;
  client2.wsPromise = Promise.resolve();
  const mgr2 = await createSessionManager({ userId, deviceId, storage: storage2, client: client2 });

  const ch2 = client2.channel('team', channelId);
  ch2.initialized = true;
  ch2.data = { id: channelId, type: 'team', cid, mls_enabled: true, mls_enabled_at: t1 };
  const newMembership = { user_id: userId, channel_role: 'member', created_at: tReadd, banned: false, blocked: false };
  ch2.state.membership = newMembership;
  ch2.state.members = { [userId]: newMembership };
  // Simulate login before this channel's stale group was materialized into this.groups
  // (e.g., dormant/unloaded channel when removed_channels arrives first during sync):
  mgr2._restoreGroupsLocally = async () => {};
  client2.post = async (url) => {
    if (String(url).endsWith(`/channels/team/${channelId}/query`)) {
      return {
        channel: { id: channelId, type: 'team', cid, mls_enabled: true, mls_epoch: readdEpoch, e2ee: { group_generation: 0, epoch: readdEpoch } },
        membership: newMembership,
      };
    }
    throw new Error(`Unexpected POST ${url}`);
  };

  let externalJoinCalls = 0;
  mgr2.joinExternal = async () => { externalJoinCalls += 1; throw new Error('must join via textbook Welcome, not External Join'); };
  mgr2._discoverMlsRecoveryStates = async () => ({ states: {}, unsupported: false });
  mgr2.recoverMlsGeneration = async () => ({ status: 'active', generation: 0 });

  const tombstoneEventId = makeEventId(5100 + n);
  const welcomeEventId = makeEventId(5200 + n);
  const welcomeCtx = makeAcceptanceContext(welcomeEventId, cid, readdEpoch, readdWelcome, Math.floor(Date.parse(tReadd) / 1000));
  let tombstoneSent = false;

  mgr2.e2eeClient = {
    getGroupInfo: async () => { throw new Error('must not call getGroupInfo on textbook Welcome'); },
    scopeSync: async (cursors) => {
      const removedEvents = !tombstoneSent
        ? [{
            event_id: tombstoneEventId, cid, channel_type: 'team', channel_id: channelId,
            group_generation: 0, removed_at: tKick, removed_by: 'owner-t5a', removal_type: 'kicked', self_remove: false,
          }]
        : [];
      tombstoneSent = true;
      const reqAt = cursors[cid]?.created_at ? Date.parse(cursors[cid].created_at) : 0;
      const includeWelcome = reqAt <= Date.parse(tReadd);
      return {
        channels: {
          [cid]: {
            events: includeWelcome
              ? [{
                  type: 'protocol',
                  event_id: welcomeEventId,
                  cid,
                  created_at: tReadd,
                  data: {
                    type: 'welcome',
                    event_id: welcomeEventId,
                    epoch: readdEpoch,
                    group_generation: 0,
                    welcome: readdWelcome,
                    ratchet_tree: new Uint8Array(readdTree),
                    target_user_ids: [userId],
                    target_device_ids: [deviceId],
                    acceptance_context: welcomeCtx,
                    user: { id: 'owner-t5a' },
                  },
                }]
              : [],
            has_more: false,
            next_cursor: { event_id: welcomeEventId, created_at: tReadd },
          },
        },
        removed_channels: {
          events: removedEvents,
          has_more: false,
          next_cursor: { removed_at: tKick, event_id: tombstoneEventId },
        },
      };
    },
  };

  try {
    await mgr2.sync();

    assert.equal(externalJoinCalls, 0, 'dormant pre-kick group must be retired so re-login joins via textbook Welcome (0 external joins)');
    assert.equal(mgr2.groups.has(cid), true, 'rejoined group must be installed');
    assert.equal(mgr2.getEpoch(cid), readdEpoch, `local epoch must advance to ${readdEpoch}`);
    assert.equal(mgr2._scopeSyncBlocked.has(cid), false, '_scopeSyncBlocked must be clear');
    assert.equal(mgr2.getE2eeState(cid)?.state, 'ready', 'rejoined channel must converge automatically to ready');

    await verifyBidirectionalMessaging(mgr2, cid, peerState, 'T5a');
  } finally {
    mgr2.destroy();
    await storage2.close();
    peerGroup.free();
    peerI.free();
    peerP.free();
  }
});

test('T5b (Live A3 defense-in-depth): Clobbered removedCursor causing welcome_disposition_required auto-reconciles during sync() via textbook Welcome (0 External Join)', async () => {
  const n = ++seq;
  const userId = `lcr-t5b-user-${n}`;
  const deviceId = `web-t5b-${n}`;
  const channelId = `proj:lcr-t5b-${n}`;
  const cid = `team:${channelId}`;
  const t1 = '2026-12-14T18:07:28.000Z';
  const tKick = '2026-12-14T18:47:05.000Z';
  const tReadd = '2026-12-14T18:47:13.000Z';
  const tPostMsg = '2026-12-14T18:47:20.000Z';

  const storage1 = new IndexedDBEncryptionStorage(userId);
  const client1 = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client1.userID = userId;
  client1.user = { id: userId };
  client1.deviceId = deviceId;
  const mgr1 = await createSessionManager({ userId, deviceId, storage: storage1, client: client1 });

  const peerP = new wasm.Provider();
  const peerI = new wasm.Identity(peerP, 'owner-t5b');
  const peerGroup = wasm.Group.create_with_cid(peerP, peerI, cid);
  const peerState = { userId: 'owner-t5b', provider: peerP, identity: peerI, group: peerGroup };

  const kp1 = mgr1.identity.key_package(mgr1.provider);
  const kp2 = mgr1.identity.key_package(mgr1.provider);
  const kp2Bytes = new Uint8Array(kp2.to_bytes());
  kp2.free();

  const add1 = peerGroup.add_members(peerP, peerI, [kp1]);
  peerGroup.merge_pending_commit(peerP);
  const tree1 = peerGroup.export_ratchet_tree();
  const g1 = wasm.Group.join_with_welcome(mgr1.provider, add1.welcome, tree1);

  const ch1 = client1.channel('team', channelId);
  ch1.initialized = true;
  ch1.data = { id: channelId, type: 'team', cid, mls_enabled: true, mls_epoch: 1, mls_enabled_at: t1 };
  const m1 = { user_id: userId, channel_role: 'member', created_at: t1, banned: false, blocked: false };
  ch1.state.membership = m1;
  ch1.state.members = { [userId]: m1 };

  mgr1.groups.set(cid, g1);
  mgr1._groupGenerations.set(cid, {
    cid, group_generation: 0, group_id: null, current_epoch: 1,
    status: 'active', updated_at: Date.parse(t1), welcome_created_at: t1,
  });
  await mgr1._persistProviderStrict();
  await storage1.saveGroupState(cid, mgr1._groupGenerations.get(cid));
  await storage1.saveScopeSyncCursor(cid, { created_at: t1, event_id: makeEventId(5301) });
  // Simulate an ALREADY-clobbered removedCursor past tKick!
  await storage1.saveRemovedSyncCursor({ removed_at: tReadd, event_id: makeEventId(5399) });
  await mgr1._checkpointBootstrap(cid);
  await client1.disconnectUser();
  await storage1.close();

  peerGroup.commit_member_removals(peerP, peerI, [userId]);
  peerGroup.merge_pending_commit(peerP);
  advancePeerGroupEpochs(peerState, 2);
  const kp2Deserialized = wasm.KeyPackage.from_bytes(kp2Bytes);
  const readdBundle = peerGroup.add_members(peerP, peerI, [kp2Deserialized]);
  peerGroup.merge_pending_commit(peerP);
  const readdTree = new Uint8Array(peerGroup.export_ratchet_tree().to_bytes());
  const readdWelcome = new Uint8Array(readdBundle.welcome);
  const readdEpoch = Number(peerGroup.epoch());

  const storage2 = new IndexedDBEncryptionStorage(userId);
  const client2 = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client2.userID = userId;
  client2.user = { id: userId };
  client2.deviceId = deviceId;
  client2.wsPromise = Promise.resolve();
  const mgr2 = await createSessionManager({ userId, deviceId, storage: storage2, client: client2 });

  const ch2 = client2.channel('team', channelId);
  ch2.initialized = true;
  ch2.data = { id: channelId, type: 'team', cid, mls_enabled: true, mls_enabled_at: t1 };
  const newMembership = { user_id: userId, channel_role: 'member', created_at: tReadd, banned: false, blocked: false };
  ch2.state.membership = newMembership;
  ch2.state.members = { [userId]: newMembership };
  // Simulate login before this channel's stale group was materialized into this.groups
  // (e.g., dormant/unloaded channel when removed_channels arrives first during sync):
  mgr2._restoreGroupsLocally = async () => {};
  client2.post = async (url) => {
    if (String(url).endsWith(`/channels/team/${channelId}/query`)) {
      return {
        channel: { id: channelId, type: 'team', cid, mls_enabled: true, mls_epoch: readdEpoch, e2ee: { group_generation: 0, epoch: readdEpoch } },
        membership: newMembership,
      };
    }
    throw new Error(`Unexpected POST ${url}`);
  };

  let externalJoinCalls = 0;
  mgr2.joinExternal = async () => { externalJoinCalls += 1; throw new Error('must auto-reconcile via textbook Welcome'); };
  mgr2._discoverMlsRecoveryStates = async () => ({ states: {}, unsupported: false });
  mgr2.recoverMlsGeneration = async () => ({ status: 'active', generation: 0 });

  const tombstoneEventId = makeEventId(5400 + n);
  const welcomeEventId = makeEventId(5500 + n);
  const welcomeCtx = makeAcceptanceContext(welcomeEventId, cid, readdEpoch, readdWelcome, Math.floor(Date.parse(tReadd) / 1000));

  mgr2.e2eeClient = {
    getGroupInfo: async () => { throw new Error('must not call getGroupInfo'); },
    scopeSync: async (cursors, _limit, removedCursor) => {
      // Server returns tombstone ONLY when removedCursor is <= tKick (anchored override from reconcileReaddOnInviteAccepted!)
      const removedBeforeKick = !removedCursor || Date.parse(removedCursor.removed_at) < Date.parse(tKick);
      const removedEvents = removedBeforeKick
        ? [{
            event_id: tombstoneEventId, cid, channel_type: 'team', channel_id: channelId,
            group_generation: 0, removed_at: tKick, removed_by: 'owner-t5b', removal_type: 'kicked', self_remove: false,
          }]
        : [];
      const reqAt = cursors[cid]?.created_at ? Date.parse(cursors[cid].created_at) : 0;
      const includeWelcome = reqAt <= Date.parse(tReadd);
      return {
        channels: {
          [cid]: {
            events: includeWelcome
              ? [{
                  type: 'protocol',
                  event_id: welcomeEventId,
                  cid,
                  created_at: tReadd,
                  data: {
                    type: 'welcome',
                    event_id: welcomeEventId,
                    epoch: readdEpoch,
                    group_generation: 0,
                    welcome: readdWelcome,
                    ratchet_tree: new Uint8Array(readdTree),
                    target_user_ids: [userId],
                    target_device_ids: [deviceId],
                    acceptance_context: welcomeCtx,
                    user: { id: 'owner-t5b' },
                  },
                }]
              : [],
            has_more: false,
            next_cursor: { event_id: welcomeEventId, created_at: tReadd },
          },
        },
        removed_channels: {
          events: removedEvents,
          has_more: false,
          next_cursor: { removed_at: tReadd, event_id: tombstoneEventId },
        },
      };
    },
  };

  try {
    await mgr2.sync();

    assert.equal(externalJoinCalls, 0, 'clobbered removedCursor must still self-heal via reconcileReaddOnInviteAccepted + textbook Welcome');
    assert.equal(mgr2.groups.has(cid), true);
    assert.equal(mgr2.getEpoch(cid), readdEpoch);
    assert.equal(mgr2._scopeSyncBlocked.has(cid), false);
    assert.equal(mgr2.getE2eeState(cid)?.state, 'ready');

    await verifyBidirectionalMessaging(mgr2, cid, peerState, 'T5b');
  } finally {
    mgr2.destroy();
    await storage2.close();
    peerGroup.free();
    peerI.free();
    peerP.free();
  }
});

test('T5c (Live A3 regression): _recoverEpochStaleGroup refreshes localEpoch after _rejoinEpochStaleGroup and RetainedGroupRejoin advances welcome_created_at', async () => {
  const n = ++seq;
  const userId = `lcr-t5c-user-${n}`;
  const deviceId = `web-t5c-${n}`;
  const channelId = `proj:lcr-t5c-${n}`;
  const cid = `team:${channelId}`;
  const tOld = '2026-12-14T18:07:28.000Z';

  const storage = new IndexedDBEncryptionStorage(userId);
  const client = new ErmisChat('test-key', 'proj', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client.userID = userId;
  client.user = { id: userId };
  client.deviceId = deviceId;
  client.wsPromise = Promise.resolve();
  const mgr = await createSessionManager({ userId, deviceId, storage, client });

  const peerP = new wasm.Provider();
  const peerI = new wasm.Identity(peerP, 'owner-t5c');
  const peerGroup = wasm.Group.create_with_cid(peerP, peerI, cid);
  const peerState = { userId: 'owner-t5c', provider: peerP, identity: peerI, group: peerGroup };

  const kp1 = mgr.identity.key_package(mgr.provider);
  const add1 = peerGroup.add_members(peerP, peerI, [kp1]);
  peerGroup.merge_pending_commit(peerP);
  const localGroup = wasm.Group.join_with_welcome(mgr.provider, add1.welcome, peerGroup.export_ratchet_tree());

  mgr.groups.set(cid, localGroup);
  mgr._groupGenerations.set(cid, {
    cid, group_generation: 0, group_id: null, current_epoch: 1,
    status: 'active', updated_at: Date.parse(tOld), welcome_created_at: tOld,
  });
  await mgr._persistProviderStrict();
  await storage.saveGroupState(cid, mgr._groupGenerations.get(cid));

  const ch = client.channel('team', channelId);
  ch.initialized = true;
  ch.data = { id: channelId, type: 'team', cid, mls_enabled: true, mls_epoch: 6, mls_enabled_at: tOld };
  ch.state.membership = { user_id: userId, channel_role: 'member', created_at: tOld, banned: false, blocked: false };
  ch.state.members = { [userId]: ch.state.membership };

  // Peer advances 5 epochs to epoch 6
  advancePeerGroupEpochs(peerState, 5);
  const ejAdapter = createExternalJoinServerAdapter(peerState, cid);
  mgr._discoverMlsRecoveryStates = async () => ({ states: {}, unsupported: false });
  mgr.recoverMlsGeneration = async () => ({ status: 'active', generation: 0 });
  mgr.e2eeClient = {
    ...ejAdapter,
    scopeSync: async () => ({
      channels: { [cid]: { events: [], has_more: false } },
      removed_channels: { events: [], has_more: false },
    }),
  };

  // Force syncAfterExternalJoin to fail AFTER retained rejoin merges epoch 7,
  // reproducing the exact Stage A3 catch-path bug where localEpoch stayed stale at 1!
  mgr.syncAfterExternalJoin = async () => {
    throw new Error('transient post-join sync error');
  };

  try {
    const recoveredEpoch = await mgr._recoverEpochStaleGroup('team', channelId, cid, {
      response: { data: { message: 'epoch stale', current_epoch: 6 } },
    });
    assert.equal(recoveredEpoch, 7, '_recoverEpochStaleGroup must refresh localEpoch from group after _rejoinEpochStaleGroup even if syncAfterExternalJoin throws');
    const updatedWelcomeAt = mgr._groupGenerations.get(cid)?.welcome_created_at;
    assert.ok(updatedWelcomeAt && Date.parse(updatedWelcomeAt) > Date.parse(tOld), 'RetainedGroupRejoin.finish must advance welcome_created_at past pre-rejoin timestamp');
  } finally {
    mgr.destroy();
    await storage.close();
    peerGroup.free();
    peerI.free();
    peerP.free();
  }
});
