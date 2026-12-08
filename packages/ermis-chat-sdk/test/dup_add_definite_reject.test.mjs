import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {indexedDB, IDBKeyRange} from 'fake-indexeddb';
import init, * as wasm from '../src/encryption/wasm/openmls_wasm.js';

const require = createRequire(import.meta.url);
const {EncryptionManager, IndexedDBEncryptionStorage, sha256Hex} = require('../dist/index.cjs');
globalThis.indexedDB = indexedDB;
globalThis.IDBKeyRange = IDBKeyRange;
const wasmBytes = fs.readFileSync(new URL('../src/encryption/wasm/openmls_wasm_bg.wasm', import.meta.url));
await init({module_or_path: wasmBytes});

let seq = 0;
async function makeFixture() {
  const user = 'dup-add-' + (++seq);
  const cid = 'team:' + user;
  const storage = new IndexedDBEncryptionStorage(user);
  const m = new EncryptionManager();
  Object.assign(m, {
    userId: user,
    deviceId: 'device-1',
    storage,
    _injectedWasm: wasm,
    _wasmArtifactSha256: sha256Hex(wasmBytes),
  });
  await m._initWasm();
  await m._initIdentity();

  const peerProv = new wasm.Provider();
  const peerId = new wasm.Identity(peerProv, 'bob');
  const bobKp = peerId.key_package(peerProv);
  const group = wasm.Group.create_with_cid(m.provider, m.identity, cid);
  group.add_members(m.provider, m.identity, [bobKp]);
  group.merge_pending_commit(m.provider);
  group.save_state(m.provider);
  m.groups.set(cid, group);
  m._groupGenerations.set(cid, {
    cid,
    group_generation: 0,
    group_id: null,
    current_epoch: 1,
    status: 'active',
    updated_at: Date.now(),
  });
  await m._writeMlsMutation(cid, null);

  const dupKp = peerId.key_package(peerProv);
  const dupKpBytes = Array.from(dupKp.to_bytes());
  let addCalls = 0;
  let removeCalls = 0;
  let addResponseError = Object.assign(new Error('Request failed with status code 400'), {
    response: {
      status: 400,
      data: {
        message: 'member_already_exists_or_invited: target members already exist or have a pending invite in this channel',
      },
    },
  });

  const channel = {
    cid,
    state: {
      membership: {user_id: user, created_at: '2026-12-07T00:00:00Z', channel_role: 'owner'},
      members: {
        [user]: {user_id: user, channel_role: 'owner'},
        bob: {user_id: 'bob', channel_role: 'member'},
      },
    },
    addMembersE2ee: async () => {
      addCalls += 1;
      throw addResponseError;
    },
    removeMembersE2ee: async () => {
      removeCalls += 1;
      return {};
    },
  };

  m.client = {baseURL: 'http://fixture', activeChannels: {[cid]: channel}, dispatchEvent() {}};
  m.e2eeClient = {
    getKeyPackagesByUserIds: async () => ({
      members: [{user_id: 'bob', key_packages: [{device_id: 'bob-dev', key_package: new Uint8Array(dupKpBytes)}]}],
    }),
  };
  m.initialized = true;
  m._collectPendingGhosts = async (_, extra = []) => extra;
  m._cleanupEvictedGhosts = async () => {};
  m.safeArchiveCurrentEpoch = async () => {};

  return {
    m,
    storage,
    cid,
    channel,
    setAddError: (err) => { addResponseError = err; },
    counts: () => ({addCalls, removeCalls}),
    close: async () => {
      await storage.close();
      peerId.free();
      peerProv.free();
    },
  };
}

test('BUG-WEB-DUP-ADD-PENDING-01: definite HTTP 400 member_already_exists_or_invited rolls back pending commit so evictMember succeeds', async () => {
  const f = await makeFixture();
  await assert.rejects(
    f.m.addMembers('team', f.cid.slice(5), f.cid, ['bob']),
    (err) => err?.response?.status === 400,
  );
  assert.equal(f.m.groups.get(f.cid).has_pending_commit(), false);
  assert.equal(f.m.getEpoch(f.cid), 1);
  assert.deepEqual(await f.storage.listPendingMlsMutations(), []);

  // Subsequent evictMember must succeed cleanly without mls_mutation_outcome_pending.
  await f.m.evictMember('team', f.cid.slice(5), f.cid, 'bob', false);
  assert.equal(f.m.getEpoch(f.cid), 2);
  assert.equal(f.counts().removeCalls, 1);
  assert.deepEqual(await f.storage.listPendingMlsMutations(), []);
  await f.close();
});

test('BUG-WEB-DUP-ADD-PENDING-01: arbitrary HTTP 500 or 409 still preserves pending commit for safe resume', async () => {
  const f = await makeFixture();
  f.setAddError(Object.assign(new Error('Request failed with status code 409'), {
    response: {status: 409, data: {message: 'epoch_stale'}},
  }));
  await assert.rejects(
    f.m.addMembers('team', f.cid.slice(5), f.cid, ['bob']),
    (err) => err?.response?.status === 409,
  );
  assert.equal(f.m.groups.get(f.cid).has_pending_commit(), true);
  assert.equal((await f.storage.listPendingMlsMutations()).length, 1);

  // If resume later receives definite 400 member_already_exists_or_invited, it rolls back cleanly.
  f.setAddError(Object.assign(new Error('Request failed with status code 400'), {
    response: {status: 400, data: {message: 'member_already_exists_or_invited: already present'}},
  }));
  f.m._syncChannelFromCursor = async () => {};
  await f.m._resumePendingMlsMutations();
  assert.equal(f.m.groups.get(f.cid).has_pending_commit(), false);
  assert.deepEqual(await f.storage.listPendingMlsMutations(), []);
  await f.close();
});
