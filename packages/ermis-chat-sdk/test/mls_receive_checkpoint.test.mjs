import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';

import { IndexedDBEncryptionStorage } from '../dist/index.mjs';

test('Web MlsReceiveCheckpointStore: receive-only failure rolls back provider bytes atomically', async () => {
  const userId = `user-cp-rb-${Date.now()}`;
  const deviceId = 'web-dev-1';
  const cid = 'messaging:proj:cp-rollback';
  const storage = new IndexedDBEncryptionStorage(userId);

  const preBatchBytes = new Uint8Array([10, 20, 30, 40]);
  const mutatedBytes = new Uint8Array([99, 98, 97, 96]);
  await storage.saveProviderState(userId, deviceId, preBatchBytes, {
    expected_revision: null,
    next_revision: 'rev-1',
  });

  // Capture pre-batch checkpoint before mutating provider during receive batch.
  const captured = await storage.captureReceiveCheckpoint(userId, deviceId, cid, preBatchBytes, 'rev-1');
  assert.equal(captured, true);

  // Simulate provider state saved during receive batch, then crash/failure before commit.
  await storage.saveProviderState(userId, deviceId, mutatedBytes, {
    expected_revision: 'rev-1',
    next_revision: 'rev-2',
  });
  assert.deepEqual(await storage.loadProviderState(userId, deviceId), mutatedBytes);

  // Pending checkpoint exists and rolls back cleanly when outbound_fence is unchanged.
  const pending = await storage.pendingReceiveCheckpoint(userId, deviceId);
  assert.ok(pending);
  assert.equal(pending.scope_cid, cid);

  const rollback = await storage.rollbackReceiveCheckpointIfSafe(userId, deviceId, cid);
  assert.equal(rollback.rolledBack, true);
  assert.deepEqual(rollback.provider_bytes, preBatchBytes);
  assert.deepEqual(await storage.loadProviderState(userId, deviceId), preBatchBytes);
  assert.equal(await storage.pendingReceiveCheckpoint(userId, deviceId), null);
});

test('Web MlsReceiveCheckpointStore: outbound invalidation increments fence and blocks rollback (0% AEAD nonce reuse)', async () => {
  const userId = `user-cp-fence-${Date.now()}`;
  const deviceId = 'web-dev-2';
  const cid = 'messaging:proj:cp-fence';
  const storage = new IndexedDBEncryptionStorage(userId);

  const preBatchBytes = new Uint8Array([1, 2, 3, 4]);
  const afterOutboundBytes = new Uint8Array([5, 6, 7, 8]);
  await storage.saveProviderState(userId, deviceId, preBatchBytes, {
    expected_revision: null,
    next_revision: 'rev-a',
  });

  const fenceBefore = await storage.currentReceiveOutboundFence(userId, deviceId, cid);
  assert.equal(await storage.captureReceiveCheckpoint(userId, deviceId, cid, preBatchBytes, 'rev-a'), true);

  // Outbound operation invalidates checkpoint & increments monotonic fence BEFORE mutating provider.
  await storage.invalidateReceiveCheckpointForOutbound(userId, deviceId, cid);
  await storage.saveProviderState(userId, deviceId, afterOutboundBytes, {
    expected_revision: 'rev-a',
    next_revision: 'rev-b',
  });

  const fenceAfter = await storage.currentReceiveOutboundFence(userId, deviceId, cid);
  assert.ok(fenceAfter > fenceBefore);

  // Rollback MUST refuse (checkpoint deleted / fence advanced) and preserve afterOutboundBytes.
  const rollback = await storage.rollbackReceiveCheckpointIfSafe(userId, deviceId, cid);
  assert.equal(rollback.rolledBack, false);
  assert.deepEqual(await storage.loadProviderState(userId, deviceId), afterOutboundBytes);
});

test('Web MlsReceiveCheckpointStore: commit clears checkpoint and scope mismatch refuses rollback', async () => {
  const userId = `user-cp-commit-${Date.now()}`;
  const deviceId = 'web-dev-3';
  const cidA = 'messaging:proj:cp-a';
  const cidB = 'messaging:proj:cp-b';
  const storage = new IndexedDBEncryptionStorage(userId);

  const bytes = new Uint8Array([7, 7, 7]);
  await storage.saveProviderState(userId, deviceId, bytes, {
    expected_revision: null,
    next_revision: 'rev-1',
  });

  await storage.captureReceiveCheckpoint(userId, deviceId, cidA, bytes, 'rev-1');

  // Wrong scope cannot roll back cidA's checkpoint.
  const mismatch = await storage.rollbackReceiveCheckpointIfSafe(userId, deviceId, cidB);
  assert.equal(mismatch.rolledBack, false);
  assert.equal(mismatch.reason, 'scope_mismatch');
  assert.ok(await storage.pendingReceiveCheckpoint(userId, deviceId));

  // Commit deletes checkpoint cleanly.
  await storage.commitReceiveCheckpoint(userId, deviceId);
  assert.equal(await storage.pendingReceiveCheckpoint(userId, deviceId), null);
  const afterCommit = await storage.rollbackReceiveCheckpointIfSafe(userId, deviceId, cidA);
  assert.equal(afterCommit.rolledBack, false);
  assert.equal(afterCommit.reason, 'no_checkpoint');
});
