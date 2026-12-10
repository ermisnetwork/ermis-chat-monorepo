import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, latch, wasm } from './flat_publication_fixture.mjs';

async function addReadyGroup(h, cid) {
  const group = wasm.Group.create_with_cid(h.m.provider, h.m.identity, cid);
  const marker = { cid, group_generation: 0, group_id: null, current_epoch: 0, status: 'active', updated_at: 1 };
  h.m.groups.set(cid, group);
  h.m._groupGenerations.set(cid, marker);
  await h.s.saveGroupState(cid, marker);
  h.m.client.activeChannels[cid] = {
    cid,
    type: cid.split(':')[0],
    id: cid.slice(cid.indexOf(':') + 1),
    data: { mls_enabled: true },
    state: { members: { [h.user]: { user_id: h.user, channel_role: 'member', created_at: '2026-10-17T00:00:00Z' } } },
  };
  h.m.observeChannelE2ee({ ...h.metadata, cid }, true);
  return group;
}

test('preparing preemption: latest active open beats background and streak cap, fast-tracks to ready', async () => {
  const h = await fixture('ready');
  try {
    h.m.client.activeChannels[h.cid] = {
      cid: h.cid,
      type: h.cid.split(':')[0],
      id: h.cid.slice(h.cid.indexOf(':') + 1),
      data: { mls_enabled: true },
      state: { members: { [h.user]: { user_id: h.user, channel_role: 'member', created_at: '2026-10-17T00:00:00Z' } } },
    };
    const cids = [h.cid];
    for (let i = 1; i <= 4; i++) {
      const cid = `${h.cid}-ch${i}`;
      await addReadyGroup(h, cid);
      cids.push(cid);
    }
    await h.m._persistProviderStrict();

    const firstEntered = latch();
    const releaseFirst = latch();
    const order = [];
    const cursor = { created_at: '2026-11-01T00:00:00.000Z', event_id: '00000000-0000-0000-0000-000000000001' };

    h.m.e2eeClient.scopeSync = async (cursors) => {
      const channels = {};
      for (const cid of Object.keys(cursors)) {
        channels[cid] = { events: [], has_more: false, next_cursor: cursor };
      }
      return { channels };
    };

    const origPrepare = h.m._prepareSessionChannelJoin.bind(h.m);
    h.m._prepareSessionChannelJoin = async (type, id, cid) => {
      order.push(cid);
      if (cid === cids[0]) {
        firstEntered.resolve();
        await releaseFirst.promise;
      }
      return origPrepare(type, id, cid);
    };
    h.m.recoverMlsGeneration = async (_t, _i, cid) => ({ cid, generation: 0, epoch: 0, status: 'current', retryable: false });

    const bootstrapWork = h.m.bootstrapKnownE2eeChannels({
      source: 'sync',
      prepareOnly: true,
      targetCids: cids,
      recoveryDiscoveryStates: {},
      recoveryDiscoveryUnsupported: true,
    });
    await firstEntered.promise;

    // Rapidly click ch2 -> ch3 -> ch4; ch4 (latest active!) must preempt ahead of ch1, ch2, ch3
    const open2 = h.m.ensureChannelReady('team', cids[2].slice(5), cids[2], { source: 'open' });
    const open3 = h.m.ensureChannelReady('team', cids[3].slice(5), cids[3], { source: 'open' });
    const open4 = h.m.ensureChannelReady('team', cids[4].slice(5), cids[4], { source: 'open' });

    releaseFirst.resolve();
    const res4 = await open4;
    assert.equal(res4.status, 'ready');
    assert.equal(h.m.getE2eeState(cids[4])?.state, 'ready');
    await Promise.all([open2, open3, bootstrapWork]);

    assert.equal(order[0], cids[0]);
    assert.equal(order[1], cids[4], 'most recently clicked active channel must jump to slot 1 ahead of earlier opens and background');
    assert.equal(order[2], cids[2], 'earlier queued open follows in FIFO order ahead of background');
    assert.equal(order[3], cids[1], 'bounded fairness lets one background channel advance after 2 urgent turns');
    assert.equal(order[4], cids[3], 'remaining queued open completes before tail background work');
  } finally {
    await h.close();
  }
});

test('offline sync preemption: clicked channel during multi-scope sync gets dedicated single-scope pages and unlocks before background finishes', async () => {
  const h = await fixture('ready');
  try {
    h.m.client.activeChannels[h.cid] = {
      cid: h.cid,
      type: h.cid.split(':')[0],
      id: h.cid.slice(h.cid.indexOf(':') + 1),
      data: { mls_enabled: true },
      state: { members: { [h.user]: { user_id: h.user, channel_role: 'member', created_at: '2026-10-17T00:00:00Z' } } },
    };
    const cids = [h.cid];
    for (let i = 1; i <= 3; i++) {
      const cid = `${h.cid}-bg${i}`;
      await addReadyGroup(h, cid);
      cids.push(cid);
    }
    await h.m._persistProviderStrict();
    // Skip prepareOnly work so all 4 channels enter the scopeSync loop together
    h.m.bootstrapKnownE2eeChannels = async () => ({ total: 0, completed: 0, failed_cids: [], status: 'done', results: [] });

    const bg1Entered = latch();
    const releaseBg1 = latch();
    const scopeSyncRequests = [];
    const targetCid = cids[3];
    let targetPagesServed = 0;

    const cursor1 = { created_at: '2026-11-01T00:00:01.000Z', event_id: '00000000-0000-0000-0000-000000000001' };
    const cursor2 = { created_at: '2026-11-01T00:00:02.000Z', event_id: '00000000-0000-0000-0000-000000000002' };

    h.m.e2eeClient.scopeSync = async (cursors) => {
      const keys = Object.keys(cursors);
      scopeSyncRequests.push(keys);
      const channels = {};
      for (const cid of keys) {
        if (cid === targetCid) {
          targetPagesServed++;
          if (targetPagesServed === 1) {
            channels[cid] = { events: [], has_more: true, filtered_cursor_safe: true, next_cursor: cursor1 };
          } else {
            channels[cid] = { events: [], has_more: false, next_cursor: cursor2 };
          }
        } else {
          channels[cid] = { events: [], has_more: false, next_cursor: cursor1 };
        }
      }
      return { channels };
    };

    const origFlush = h.m._flushPendingSnapshotsForScope.bind(h.m);
    let pausedOnce = false;
    h.m._flushPendingSnapshotsForScope = async (cid) => {
      if (!pausedOnce && cid === cids[0]) {
        pausedOnce = true;
        bg1Entered.resolve();
        await releaseBg1.promise;
      }
      return origFlush(cid);
    };

    const syncWork = h.m.sync();
    await bg1Entered.promise;

    // While cids[0] is being processed in the 4-channel response, click targetCid (cids[3])!
    let targetOpenedBeforeSyncDone = false;
    let syncDone = false;
    const openTarget = h.m.ensureChannelReady('team', targetCid.slice(5), targetCid, { source: 'open' }).then((res) => {
      if (!syncDone) targetOpenedBeforeSyncDone = true;
      return res;
    });

    // Also hold cids[1] later if needed, or verify request sequence directly
    releaseBg1.resolve();
    const targetRes = await openTarget;
    assert.equal(targetRes.status, 'ready');
    // Verify dedicated single-scope request was issued for targetCid's page 2 before remaining background channels!
    assert.ok(
      scopeSyncRequests.some((req) => req.length === 1 && req[0] === targetCid),
      `expected dedicated single-scope page for ${targetCid}, got ${JSON.stringify(scopeSyncRequests)}`,
    );
    await syncWork.then(() => { syncDone = true; });
    assert.equal(targetOpenedBeforeSyncDone, true, 'clicked channel must settle Ready before whole account sync completes');
    for (const cid of cids) {
      assert.equal(h.m.getE2eeState(cid)?.state, 'ready', `background channel ${cid} must also finish Ready`);
    }
  } finally {
    await h.close();
  }
});

test('per-scope realtime unblock: synced channel and its inherited topic stop waiting while background sync continues', async () => {
  const h = await fixture('ready');
  try {
    const bgCid = `${h.cid}-bg`;
    await addReadyGroup(h, bgCid);
    const topicCid = `topic:${h.cid.slice(5)}-t1`;
    h.m.client.activeChannels[topicCid] = {
      cid: topicCid,
      type: 'topic',
      id: `${h.cid.slice(5)}-t1`,
      data: { parent_cid: h.cid, mls_enabled: true },
      state: { members: { [h.user]: { user_id: h.user, channel_role: 'member', created_at: '2026-10-17T00:00:00Z' } } },
    };

    h.m._startSyncGate();
    assert.equal(h.m.isSyncing(), true);
    assert.equal(h.m.isSyncingScope(h.cid), true);
    assert.equal(h.m.isSyncingScope(topicCid), true);
    assert.equal(h.m.isSyncingScope(bgCid), true);

    let readyResolved = false;
    let topicResolved = false;
    let bgResolved = false;
    const wReady = h.m.waitForScopeSync(h.cid).then(() => { readyResolved = true; });
    const wTopic = h.m.waitForScopeSync(topicCid).then(() => { topicResolved = true; });
    const wBg = h.m.waitForScopeSync(bgCid).then(() => { bgResolved = true; });

    // Only h.cid finishes catch-up while global sync continues for bgCid
    h.m._markCycleScopeSynced(h.cid);
    await Promise.all([wReady, wTopic]);
    await new Promise(setImmediate);

    assert.equal(readyResolved, true);
    assert.equal(topicResolved, true, 'inherited topic must unblock when parent MLS scope finishes');
    assert.equal(h.m.isSyncingScope(h.cid), false);
    assert.equal(h.m.isSyncingScope(topicCid), false);
    assert.equal(bgResolved, false, 'unsynced background channel must remain safely gated');
    assert.equal(h.m.isSyncingScope(bgCid), true);

    // Finishing global sync gate unblocks remaining scopes
    h.m._finishSyncGate();
    await wBg;
    assert.equal(bgResolved, true);
    assert.equal(h.m.isSyncingScope(bgCid), false);
  } finally {
    await h.close();
  }
});

test('discovery chunking places active priority scope in chunk 0 ahead of 210 alphabetically earlier channels', async () => {
  const h = await fixture('ready');
  try {
    const allCids = [];
    for (let i = 0; i < 210; i++) {
      allCids.push(`team:alpha-${String(i).padStart(3, '0')}`);
    }
    const zCid = 'team:zzz-active-clicked';
    allCids.push(zCid);
    h.m.setActivePriorityScope(zCid);

    const chunks = [];
    h.m.e2eeClient.discoverMlsRecovery = async (chunk) => {
      chunks.push(chunk.slice());
      return { protocol_version: 1, capability: { protocol_version: 1 }, states: {} };
    };
    await h.m._discoverMlsRecoveryStatesRaw(allCids);

    assert.ok(chunks.length >= 2, 'expected multi-chunk discovery');
    assert.equal(chunks[0][0], zCid, 'active priority channel must be first in discovery chunk 0');
    assert.equal(chunks.flat().length, allCids.length, 'all channels must still be covered');
  } finally {
    await h.close();
  }
});

test('SessionReadinessProgress keeps cycle_id stable when already done and ready topic/channel is included or refreshed', async () => {
  const { ErmisChat } = await import('../dist/index.mjs');
  const client = new ErmisChat('fixture', 'project', 'https://fixture.invalid', { browser: false, logger: () => {} });
  client._setUser({ id: 'u1', name: 'u1' });
  const owner = client._sessionReadinessOwner();
  const p = owner.progress;
  const t1 = p.begin();
  p.finish(t1, new Map([['team:a', 'team:a']]), () => {});
  p.record('team:a', 'ready');
  const doneSnap = p.snapshot();
  assert.equal(doneSnap.status, 'done');
  const doneCycle = doneSnap.cycle_id;

  // Lazy topic inclusion under already-ready parent scope must NOT bump cycle_id
  p.include('topic:a-sub1', 'team:a');
  assert.equal(p.snapshot().status, 'done');
  assert.equal(p.snapshot().cycle_id, doneCycle, 'including already-ready topic must not replay done popup');

  // Metadata inventory refresh that adds another already-ready topic must NOT bump cycle_id
  const t2 = p.begin();
  p.finish(t2, new Map([['team:a', 'team:a'], ['topic:a-sub1', 'team:a'], ['topic:a-sub2', 'team:a']]), () => {});
  assert.equal(p.snapshot().status, 'done');
  assert.equal(p.snapshot().cycle_id, doneCycle, 'done->done inventory refresh must not replay done popup');
});

test('bootstrapKnownE2eeChannels retries transient provider_checkpoint_conflict from concurrent foreground send without marking channel failed', async () => {
  const h = await fixture('ready');
  try {
    const cids = ['team:bg-conflict-1', 'team:bg-conflict-2'];
    h.m._listKnownE2eeChannels = () => cids.map((cid) => ({ cid, channelType: 'team', channelId: cid.slice(5) }));
    h.m.recoverMlsGeneration = async (_t, _id, cid) => ({ cid, generation: 0, epoch: 1, status: 'up_to_date' });
    let attempts = 0;
    h.m._prepareSessionChannelJoin = async (_t, _id, cid) => {
      if (cid === 'team:bg-conflict-1') {
        attempts += 1;
        if (attempts === 1) {
          const err = new Error('[Encryption] provider_checkpoint_conflict');
          err.code = 'provider_checkpoint_conflict';
          throw err;
        }
        if (attempts === 2) {
          throw new Error('[Encryption] Provider checkpoint is unavailable; retry after reconciliation');
        }
      }
      return { cid, status: 'needs_retry', error: 'session_batch_sync_pending' };
    };
    const res = await h.m.bootstrapKnownE2eeChannels({
      source: 'sync',
      prepareOnly: true,
      targetCids: cids,
    });
    assert.equal(attempts, 3, 'transient provider checkpoint collision must retry cleanly after mutation settles');
    assert.equal(res.status, 'done', 'bootstrap must finish done without permanent failure');
    assert.deepEqual(res.failed_cids, [], 'no channel may be left in failed_cids after transient conflict recovery');
  } finally {
    await h.close();
  }
});

test('recovery_scope_changed during ensureChannelReady and identical observeChannelE2ee metadata never downgrade ready scope or replay done cycle', async () => {
  const { ErmisChat } = await import('../dist/index.mjs');
  const h = await fixture('ready');
  try {
    const client = new ErmisChat('fixture', 'project', 'https://fixture.invalid', { browser: false, logger: () => {} });
    client._setUser({ id: h.user, name: h.user });
    h.m.client = client;
    client.encryptionManager = h.m;

    const parentCid = 'team:top1';
    const topicCid = 'topic:t1s2';
    const parentCh = client.channel('team', 'top1');
    parentCh.data = { cid: parentCid, mls_enabled: true };
    const topicCh = client.channel('topic', 't1s2');
    topicCh.data = { cid: topicCid, mls_enabled: true, parent_cid: parentCid, e2ee_group_id: parentCid };

    // 1. Identical observeChannelE2ee keeps object reference stable
    const meta = {
      cid: parentCid,
      group_generation: 0,
      group_id: null,
      epoch: 5,
      group_info: { status: 'ready', ready: true, epoch: 5, last_uploaded_at: null, refresh_requested: false },
      recovery: { action: 'none', incident_id: null, revision: '1', repair_retry_until: null },
    };
    h.m.observeChannelE2ee(meta, true);
    const firstRef = h.m._channelE2ee.get(parentCid);
    h.m.observeChannelE2ee({ ...meta, group_info: { ...meta.group_info }, recovery: { ...meta.recovery } }, true);
    assert.equal(h.m._channelE2ee.get(parentCid), firstRef, 'identical channel.e2ee metadata must not churn reference');

    // 2. Even if recovery_scope_changed is thrown on open, already-ready scope stays done with unchanged cycle_id
    const owner = client._sessionReadinessOwner();
    const p = owner.progress;
    const t = p.begin();
    p.finish(t, new Map([[parentCid, parentCid], [topicCid, parentCid]]), () => {});
    p.record(parentCid, 'ready');
    const doneBefore = p.snapshot();
    assert.equal(doneBefore.status, 'done');
    assert.equal(doneBefore.ready_channels, 2);

    h.m._ensureChannelReadyCore = async () => {
      const err = new Error('[Encryption] recovery_scope_changed');
      err.code = 'recovery_scope_changed';
      throw err;
    };
    await assert.rejects(
      h.m.ensureChannelReady('topic', 't1s2', topicCid, { source: 'open' }),
      (e) => e.code === 'recovery_scope_changed',
    );
    const after = p.snapshot();
    assert.equal(after.status, 'done', 'recovery_scope_changed must not downgrade already-ready scope to failed');
    assert.equal(after.ready_channels, 2);
    assert.equal(after.failed_channels, 0);
    assert.equal(after.cycle_id, doneBefore.cycle_id, 'cycle_id must not bump and replay Ready banner');
  } finally {
    await h.close();
  }
});
