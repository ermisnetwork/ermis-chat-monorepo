import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import init, * as wasm from '../src/encryption/wasm/openmls_wasm.js';

const { EncryptionManager, IndexedDBEncryptionStorage, ErmisChat, sha256Hex } =
  createRequire(import.meta.url)('../dist/index.cjs');

globalThis.indexedDB = indexedDB;
globalThis.IDBKeyRange = IDBKeyRange;
const wasmBinary = fs.readFileSync(new URL('../src/encryption/wasm/openmls_wasm_bg.wasm', import.meta.url));
await init({ module_or_path: wasmBinary });

const wasmSha = sha256Hex(wasmBinary);
let seq = 0;

async function makeOfflineKickedSiblingFixture({ includeTombstone }) {
  const suffix = ++seq;
  const targetUser = `target-${suffix}`;
  const ownerUser = `owner-${suffix}`;
  const channelId = `readd-${suffix}`;
  const cid = `team:${channelId}`;
  const device = 'web-target';

  const targetStorage = new IndexedDBEncryptionStorage(targetUser);
  const targetMgr = new EncryptionManager();
  Object.assign(targetMgr, {
    userId: targetUser,
    deviceId: device,
    storage: targetStorage,
    _injectedWasm: wasm,
    _wasmArtifactSha256: wasmSha,
  });
  await targetMgr._initWasm();
  await targetMgr._initIdentity();
  targetMgr.initialized = true;
  targetMgr.safeArchiveCurrentEpochForCid = async () => {};
  targetMgr.ensureKeyPackagesFromServer = async () => {};
  targetMgr._armValidationAckRetry = () => {};

  const ownerP = new wasm.Provider();
  const ownerI = new wasm.Identity(ownerP, ownerUser);
  const ownerGroup = wasm.Group.create_with_cid(ownerP, ownerI, cid);

  // Initial Cycle-1 group on target (local epoch 1)
  const kp1 = targetMgr.identity.key_package(targetMgr.provider);
  const add1 = ownerGroup.add_members(ownerP, ownerI, [kp1]);
  ownerGroup.merge_pending_commit(ownerP);
  const tree1 = ownerGroup.export_ratchet_tree();
  const targetGroup1 = wasm.Group.join_from_welcome_bytes
    ? wasm.Group.join_from_welcome_bytes(targetMgr.provider, add1.welcome, tree1)
    : wasm.Group.create_with_cid(targetMgr.provider, targetMgr.identity, cid);
  tree1.free();

  // Owner kicks target (epoch 2), then re-invites target with fresh KeyPackage (epoch 3)
  ownerGroup.commit_member_removals(ownerP, ownerI, [targetUser]);
  ownerGroup.merge_pending_commit(ownerP);

  const kp2 = targetMgr.identity.key_package(targetMgr.provider);
  const add2 = ownerGroup.add_members(ownerP, ownerI, [kp2]);
  ownerGroup.merge_pending_commit(ownerP);
  const tree2 = ownerGroup.export_ratchet_tree();
  const tree2Bytes = tree2.to_bytes();
  tree2.free();

  // Install stale Cycle-1 active group (epoch 1) on targetMgr
  targetMgr.groups.set(cid, targetGroup1);
  targetMgr._groupGenerations.set(cid, {
    cid,
    group_generation: 0,
    group_id: null,
    current_epoch: Number(targetGroup1.epoch()),
    status: 'active',
    updated_at: 1,
    welcome_created_at: '2026-12-10T10:00:00.000000Z',
  });
  await targetMgr._writeMlsMutation(cid, null);
  await targetStorage.saveScopeSyncCursor(cid, {
    created_at: '2026-12-10T10:01:00.000000Z',
    event_id: '00000000-0000-4000-8000-000000000001',
  });
  await targetMgr._saveEncryptionSyncCheckpoint();

  const client = new ErmisChat('local-key', 'local-project', 'http://example.test', {
    browser: false,
    logger: () => {},
  });
  client.userID = targetUser;
  client.user = { id: targetUser };
  client.deviceId = device;
  client.encryptionManager = targetMgr;
  targetMgr.client = client;

  const channel = client.channel('team', channelId);
  client.activeChannels[cid] = channel;
  channel.data = { cid, mls_enabled: true, member_count: 2 };
  const oldMembership = { user_id: targetUser, channel_role: 'member', created_at: '2026-12-10T10:00:00.000000Z' };
  channel.state.membership = oldMembership;
  channel.state.members = { [targetUser]: oldMembership };

  let externalJoinCalls = 0;
  let welcomeJoins = 0;
  const origProcessWelcome = targetMgr.processMlsWelcome.bind(targetMgr);
  targetMgr.processMlsWelcome = async (...args) => {
    const out = await origProcessWelcome(...args);
    if (out === 'applied') welcomeJoins++;
    return out;
  };

  client.post = async (url) => {
    if (String(url).includes('/query')) {
      return {
        membership: channel.state.membership,
        channel: { cid, mls_enabled: true, e2ee: { group_generation: 0, epoch: 3 } },
      };
    }
    return {};
  };

  const welcomeEventId = `00000000-0000-4000-8000-${String(100000000000 + suffix)}`;
  const acceptanceContext = {
    version: 1,
    event_id: welcomeEventId,
    cid,
    group_generation: 0,
    epoch: 3,
    accepted_at: Math.floor(Date.now() / 1000),
    payload_sha256: sha256Hex(add2.welcome),
    provenance: 'bellboy_transition_v1',
  };

  targetMgr.e2eeClient = {
    scopeSync: async () => ({
      channels: {
        [cid]: {
          events: [
            {
              type: 'protocol',
              cid,
              event_id: welcomeEventId,
              created_at: '2026-12-10T10:03:00.000000Z',
              data: {
                type: 'welcome',
                event_id: welcomeEventId,
                epoch: 3,
                group_generation: 0,
                welcome: add2.welcome,
                ratchet_tree: tree2Bytes,
                target_user_ids: [targetUser],
                target_device_ids: [device],
                acceptance_context: acceptanceContext,
                user: { id: ownerUser },
              },
            },
          ],
          has_more: false,
          next_cursor: {
            created_at: '2026-12-10T10:03:00.000000Z',
            event_id: welcomeEventId,
          },
        },
      },
      removed_channels: {
        events: includeTombstone
          ? [
              {
                event_id: `00000000-0000-4000-8000-${String(200000000000 + suffix)}`,
                cid,
                channel_type: 'team',
                channel_id: channelId,
                removed_at: '2026-12-10T10:02:00.000000Z',
                removed_by: ownerUser,
                removal_type: 'kicked',
                self_remove: false,
              },
            ]
          : [],
        has_more: false,
      },
    }),
    getGroupInfo: async () => {
      externalJoinCalls++;
      throw new Error('getGroupInfo should not be called when textbook Welcome succeeds');
    },
    externalJoin: async () => {
      externalJoinCalls++;
      throw new Error('externalJoin should not be called when textbook Welcome succeeds');
    },
  };

  return {
    cid,
    channelId,
    targetUser,
    client,
    channel,
    targetMgr,
    ownerP,
    ownerI,
    ownerGroup,
    getCounts: () => ({ welcomeJoins, externalJoinCalls }),
    close: async () => {
      await targetStorage.close();
      ownerGroup.free();
      ownerI.free();
      ownerP.free();
    },
  };
}

test('SH-WEB-READD-RECONCILE-01: offline-kicked sibling reconciles tombstone and joins new epoch via Welcome on notification.invite_accepted', async () => {
  const h = await makeOfflineKickedSiblingFixture({ includeTombstone: true });
  const initialEpoch = h.targetMgr.getEpoch(h.cid);
  assert.ok(initialEpoch < 3);

  await h.channel._handleChannelEvent({
    type: 'notification.invite_accepted',
    cid: h.cid,
    mls_enabled: true,
    member: {
      user_id: h.targetUser,
      channel_role: 'member',
      created_at: '2026-12-10T10:03:00.000000Z',
      updated_at: '2026-12-10T10:03:10.000000Z',
    },
  });

  for (let i = 0; i < 60 && (h.targetMgr.getEpoch(h.cid) !== 3 || h.targetMgr._channelReadyLocks.has(h.cid)); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  await h.targetMgr.flushPendingLkgBackup?.();
  await h.targetMgr._providerMutationTail?.catch?.(() => undefined);

  assert.equal(h.targetMgr.groups.has(h.cid), true);
  assert.equal(h.targetMgr.getEpoch(h.cid), 3, 'Must converge to epoch 3 via textbook Welcome');
  assert.ok(h.getCounts().welcomeJoins >= 1, 'Must join via textbook Welcome');
  assert.equal(h.getCounts().externalJoinCalls, 0, 'Must never fall back to external join');
  assert.equal(h.targetMgr._groupGenerations.get(h.cid)?.status, 'active');

  // Verify newly joined group decrypts an epoch-3 message from Owner immediately!
  const ct = h.ownerGroup.create_message(h.ownerP, h.ownerI, new TextEncoder().encode('post-kick-rejoin-ok'));
  const res = h.targetMgr.groups.get(h.cid).process_application_message(h.targetMgr.provider, ct, undefined);
  assert.equal(new TextDecoder().decode(res.content), 'post-kick-rejoin-ok');
  res.free();
  await h.close();
});

test('SH-WEB-READD-RECONCILE-02: without canonical tombstone, reconcileReaddOnInviteAccepted preserves active group and still throws mls_readd_reconciliation_required', async () => {
  const h = await makeOfflineKickedSiblingFixture({ includeTombstone: false });
  const staleGroup = h.targetMgr.groups.get(h.cid);
  const initialEpoch = h.targetMgr.getEpoch(h.cid);
  h.channel.state.membership = {
    user_id: h.targetUser,
    channel_role: 'member',
    created_at: '2026-12-10T10:03:00.000000Z',
  };
  h.channel.state.members[h.targetUser] = h.channel.state.membership;

  await assert.rejects(
    h.targetMgr.reconcileReaddOnInviteAccepted('team', h.channelId, h.cid),
    (err) => ['mls_readd_reconciliation_required', 'welcome_disposition_required'].includes(err?.code),
  );
  assert.equal(h.targetMgr.groups.get(h.cid), staleGroup, 'Active group must not be deleted without canonical tombstone');
  assert.equal(h.targetMgr.getEpoch(h.cid), initialEpoch);
  assert.equal(h.getCounts().externalJoinCalls, 0);
  await h.close();
});

test('BUG-WEB-REMOVED-CURSOR-CLOBBER-01: reconcileReaddOnInviteAccepted overrides clobbered removedSyncCursor and _removeChannelLocally retires stale MLS group on obsolete removal', async () => {
  const h = await makeOfflineKickedSiblingFixture({ includeTombstone: true });
  // Simulate Standard sync having already advanced shared `sync:removed_channels` past the kick tombstone!
  await h.targetMgr.storage.saveRemovedSyncCursor({
    removed_at: '2026-12-10T10:02:59.000000Z',
    event_id: '00000000-0000-4000-8000-999999999999',
  });
  const observedRemovedCursors = [];
  const origScopeSync = h.targetMgr.e2eeClient.scopeSync;
  h.targetMgr.e2eeClient.scopeSync = async (cursors, limit, removedCursor) => {
    observedRemovedCursors.push(removedCursor);
    // Mimic real Bellboy: only return the 10:02:00Z tombstone when removedCursor <= 10:02:00Z!
    const resp = await origScopeSync(cursors, limit, removedCursor);
    if (removedCursor?.removed_at && removedCursor.removed_at >= '2026-12-10T10:02:00.000000Z') {
      return { ...resp, removed_channels: { events: [], has_more: false } };
    }
    return resp;
  };

  h.channel.state.membership = {
    user_id: h.targetUser,
    channel_role: 'member',
    created_at: '2026-12-10T10:03:00.000000Z',
  };
  h.channel.state.members[h.targetUser] = h.channel.state.membership;

  await h.targetMgr.reconcileReaddOnInviteAccepted('team', h.channelId, h.cid);
  assert.ok(observedRemovedCursors.length >= 1);
  assert.ok(
    observedRemovedCursors[0]?.removed_at && observedRemovedCursors[0].removed_at < '2026-12-10T10:02:00.000000Z',
    'reconcileReaddOnInviteAccepted must anchor removed_cursor at stale welcome_created_at, ignoring clobbered shared cursor',
  );
  assert.equal(h.targetMgr.getEpoch(h.cid), 3, 'Must converge to epoch 3 via textbook Welcome');
  assert.ok(h.getCounts().welcomeJoins >= 1);
  assert.equal(h.getCounts().externalJoinCalls, 0);
  await h.close();

  // Part 2: Verify Standard sync _removeChannelLocally retires stale MLS group while keeping activeChannels[cid] intact
  const h2 = await makeOfflineKickedSiblingFixture({ includeTombstone: true });
  h2.channel.state.membership = {
    user_id: h2.targetUser,
    channel_role: 'pending',
    created_at: '2026-12-10T10:03:00.000000Z',
  };
  h2.channel.state.members[h2.targetUser] = h2.channel.state.membership;
  await h2.client._removeChannelLocally(h2.cid, {
    event_id: '00000000-0000-4000-8000-300000000001',
    channel_id: h2.channelId,
    channel_type: 'team',
    removal_type: 'kicked',
    removed_at: '2026-12-10T10:02:00.000000Z',
  });
  assert.equal(Boolean(h2.client.activeChannels[h2.cid]), true, 'Newer pending membership MUST stay in activeChannels');
  assert.equal(h2.targetMgr.groups.has(h2.cid), false, 'Stale pre-kick MLS group MUST be retired before Standard sync advances removed cursor');
  assert.equal(h2.targetMgr._groupGenerations.get(h2.cid)?.status, 'historical');
  await h2.close();
});
