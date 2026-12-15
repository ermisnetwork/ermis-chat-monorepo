import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Channel } = require('../dist/index.cjs');

function makeChannelHarness({ type, id, mlsEnabled = false, parentCid, gate, ownsGroup = false, activeChannels = {} }) {
  const ensureReadyCalls = [];
  const client = {
    userID: 'user-b',
    user: { id: 'user-b' },
    activeChannels,
    state: { users: {} },
    logger: () => {},
    dispatchEvent: () => {},
    encryptionManager: {
      initialized: true,
      userId: 'user-b',
      deviceId: 'web-dev-1',
      isSyncing: () => false,
      waitForSync: async () => {},
      isScopeRepairing: () => false,
      ownsE2eeGroup: () => ownsGroup,
      captureHostSyncScope: () => () => {},
      ensureChannelReady: async (t, cidId, cid, opts) => {
        ensureReadyCalls.push({ type: t, id: cidId, cid, source: opts?.source });
        return { ready: true };
      },
      processMlsWelcome: async () => 'pending_external_join',
    },
  };
  const ch = new Channel(client, type, id, {
    cid: `${type}:${id}`,
    mls_enabled: mlsEnabled,
    ...(parentCid ? { parent_cid: parentCid } : {}),
    ...(gate !== undefined ? { gate } : {}),
  });
  activeChannels[ch.cid] = ch;
  return { ch, client, ensureReadyCalls };
}

test('live channel.updated (false -> true) triggers ensureChannelReady on DM and Team when group missing', async () => {
  for (const type of ['messaging', 'team']) {
    const h = makeChannelHarness({ type, id: `proj:${type}-1`, mlsEnabled: false, ownsGroup: false });
    await h.ch._handleChannelEvent({
      type: 'channel.updated',
      cid: h.ch.cid,
      channel: { cid: h.ch.cid, mls_enabled: true, mls_enabled_at: '2026-12-15T07:00:00Z' },
    });
    assert.equal(h.ch.data.mls_enabled, true);
    assert.deepEqual(h.ensureReadyCalls, [
      { type, id: `proj:${type}-1`, cid: h.ch.cid, source: 'channel_e2ee_enabled' },
    ]);

    // Subsequent channel.updated on already-enabled channel must NOT re-trigger ensureChannelReady.
    await h.ch._handleChannelEvent({
      type: 'channel.updated',
      cid: h.ch.cid,
      channel: { cid: h.ch.cid, name: 'Renamed', mls_enabled: true },
    });
    assert.equal(h.ensureReadyCalls.length, 1);
  }
});

test('live channel.updated (false -> true) skips ensureChannelReady when local MLS group is already owned', async () => {
  const h = makeChannelHarness({ type: 'messaging', id: 'proj:dm-owned', mlsEnabled: false, ownsGroup: true });
  await h.ch._handleChannelEvent({
    type: 'channel.updated',
    cid: h.ch.cid,
    channel: { cid: h.ch.cid, mls_enabled: true },
  });
  assert.equal(h.ensureReadyCalls.length, 0);
});

test('parent team live E2EE upgrade fans out channel.updated to open non-gated child topics only', async () => {
  const activeChannels = {};
  const parent = makeChannelHarness({
    type: 'team',
    id: 'proj:team-parent',
    mlsEnabled: false,
    ownsGroup: true,
    activeChannels,
  });
  const childTopic = makeChannelHarness({
    type: 'topic',
    id: 'proj:topic-open',
    mlsEnabled: false,
    parentCid: parent.ch.cid,
    gate: false,
    activeChannels,
  });
  const gatedTopic = makeChannelHarness({
    type: 'topic',
    id: 'proj:topic-gated',
    mlsEnabled: false,
    parentCid: parent.ch.cid,
    gate: true,
    activeChannels,
  });
  const unrelatedTopic = makeChannelHarness({
    type: 'topic',
    id: 'proj:topic-other',
    mlsEnabled: false,
    parentCid: 'team:proj:other-team',
    gate: false,
    activeChannels,
  });

  const childEvents = [];
  const gatedEvents = [];
  const unrelatedEvents = [];
  childTopic.ch.on('channel.updated', (ev) => childEvents.push(ev));
  gatedTopic.ch.on('channel.updated', (ev) => gatedEvents.push(ev));
  unrelatedTopic.ch.on('channel.updated', (ev) => unrelatedEvents.push(ev));

  await parent.ch._handleChannelEvent({
    type: 'channel.updated',
    cid: parent.ch.cid,
    channel: { cid: parent.ch.cid, mls_enabled: true, mls_enabled_at: '2026-12-15T07:00:00Z' },
  });

  assert.equal(childEvents.length, 1, 'Open non-gated child topic must receive fan-out channel.updated');
  assert.equal(childEvents[0].cid, childTopic.ch.cid);
  assert.equal(gatedEvents.length, 0, 'Gated topic must NOT receive parent fan-out');
  assert.equal(unrelatedEvents.length, 0, 'Unrelated topic must NOT receive parent fan-out');
});

test('realtime Welcome returning pending_external_join triggers ensureChannelReady on DM and Team', async () => {
  for (const type of ['messaging', 'team']) {
    const h = makeChannelHarness({ type, id: `proj:${type}-pej`, mlsEnabled: true, ownsGroup: false });
    await h.ch._handleChannelEvent({
      type: 'protocol',
      cid: h.ch.cid,
      created_at: '2026-12-15T07:00:00Z',
      protocol_data: {
        type_field: 'welcome',
        epoch: 1,
        welcome: new Uint8Array([1, 2, 3]),
        ratchet_tree: new Uint8Array([4, 5, 6]),
        target_user_ids: ['user-b'],
      },
    });
    assert.deepEqual(h.ensureReadyCalls, [
      { type, id: `proj:${type}-pej`, cid: h.ch.cid, source: 'welcome_pending_external_join' },
    ]);
  }
});
