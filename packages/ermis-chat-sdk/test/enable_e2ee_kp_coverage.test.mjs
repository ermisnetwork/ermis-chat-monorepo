import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import init, * as wasm from '../src/encryption/wasm/openmls_wasm.js';

const require = createRequire(import.meta.url);
const { EncryptionManager } = require('../dist/index.cjs');

globalThis.indexedDB = indexedDB;
globalThis.IDBKeyRange = IDBKeyRange;

const wasmBinary = fs.readFileSync(
  new URL('../src/encryption/wasm/openmls_wasm_bg.wasm', import.meta.url),
);
await init({ module_or_path: wasmBinary });

function makeKeyPackageBytes(userId) {
  const provider = new wasm.Provider();
  const identity = new wasm.Identity(provider, userId);
  const kp = identity.key_package(provider);
  return Array.from(kp.to_bytes());
}

function makeManagerHarness({ userId = 'user-a', roster, kpResponse }) {
  const mgr = new EncryptionManager();
  let kpCalls = 0;
  let prepareCalls = 0;
  let enableCalls = 0;

  mgr.userId = userId;
  mgr.initialized = true;
  mgr._captureSyncScopeGuard = () => () => {};
  mgr._captureMlsPreparation = () => () => {};
  mgr._prepareBootstrapMutation = async () => {
    prepareCalls += 1;
    throw new Error('should not reach _prepareBootstrapMutation');
  };
  mgr.client = {
    baseURL: 'https://example.invalid',
    post: async () => ({
      channel: {
        mls_enabled: false,
        members: roster,
      },
    }),
  };
  mgr.e2eeClient = {
    getKeyPackagesByCid: async () => {
      kpCalls += 1;
      return kpResponse;
    },
    enableE2ee: async () => {
      enableCalls += 1;
      return {};
    },
  };
  return {
    mgr,
    get counts() {
      return { kpCalls, prepareCalls, enableCalls };
    },
  };
}

test('enableE2ee rejects when a peer lacks KeyPackages even if creator sibling device has one', async () => {
  const selfOtherKp = makeKeyPackageBytes('user-a');
  const h = makeManagerHarness({
    userId: 'user-a',
    roster: [
      { user_id: 'user-a', channel_role: 'owner' },
      { user_id: 'user-b', channel_role: 'owner' },
    ],
    kpResponse: {
      members: [
        { user_id: 'user-a', key_packages: [{ key_package: selfOtherKp, device_id: 'self-dev-2' }] },
      ],
      outcomes: [
        { user_id: 'user-a', outcome: 'ok' },
        { user_id: 'user-b', outcome: 'missing' },
      ],
    },
  });

  await assert.rejects(
    () => h.mgr.enableE2ee('messaging', 'dm-1', 'messaging:dm-1', ['user-a', 'user-b']),
    (err) => {
      assert.equal(err.code, 'missing_key_packages');
      assert.deepEqual(err.missingUserIds, ['user-b']);
      return true;
    },
  );
  assert.deepEqual(h.counts, { kpCalls: 1, prepareCalls: 0, enableCalls: 0 });
});

test('enableE2ee rejects when Bellboy outcomes reports an uncovered non-self member', async () => {
  const peerBKp = makeKeyPackageBytes('user-b');
  const h = makeManagerHarness({
    userId: 'user-a',
    roster: [
      { user_id: 'user-a', channel_role: 'owner' },
      { user_id: 'user-b', channel_role: 'member' },
    ],
    kpResponse: {
      members: [
        { user_id: 'user-b', key_packages: [{ key_package: peerBKp, device_id: 'b-dev-1' }] },
      ],
      outcomes: [
        { user_id: 'user-b', outcome: 'ok' },
        { user_id: 'user-c', outcome: 'missing' },
      ],
    },
  });

  await assert.rejects(
    () => h.mgr.enableE2ee('team', 'team-1', 'team:team-1', ['user-a', 'user-b']),
    (err) => {
      assert.equal(err.code, 'missing_key_packages');
      assert.deepEqual(err.missingUserIds, ['user-c']);
      return true;
    },
  );
  assert.deepEqual(h.counts, { kpCalls: 1, prepareCalls: 0, enableCalls: 0 });
});

test('enableE2ee rejects unaccepted invites before consuming KeyPackages', async () => {
  for (const role of ['pending', 'rejected', 'skipped']) {
    const h = makeManagerHarness({
      userId: 'user-a',
      roster: [
        { user_id: 'user-a', channel_role: 'owner' },
        { user_id: 'user-b', channel_role: role },
      ],
      kpResponse: { members: [] },
    });

    await assert.rejects(
      () => h.mgr.enableE2ee('messaging', 'dm-1', 'messaging:dm-1', ['user-a', 'user-b']),
      (err) => err.code === 'e2ee_enable_members_not_accepted',
    );
    assert.deepEqual(h.counts, { kpCalls: 0, prepareCalls: 0, enableCalls: 0 });
  }
});
