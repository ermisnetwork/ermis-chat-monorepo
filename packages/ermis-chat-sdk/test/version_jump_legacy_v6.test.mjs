import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';

import { IndexedDBEncryptionStorage } from '../dist/index.mjs';

async function seedLegacyV6State(dbName, userId, deviceId, cid, identityBytes, providerBytes) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['meta', 'identity', 'groups'], 'readwrite');
    tx.objectStore('identity').put(identityBytes, `${userId}:${deviceId}`);
    tx.objectStore('meta').put(providerBytes, `provider:${userId}:${deviceId}`);
    // Legacy v6 had NO provider_revision key and stored boolean `true` in groups store.
    tx.objectStore('meta').delete(`provider_revision:${userId}:${deviceId}`);
    tx.objectStore('groups').put(true, cid);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

test('RISK-VJ-WEB-01: reserveApplicationIntent normalizes legacy v6 boolean group marker and missing provider_revision', async () => {
  const userId = `vj-web-u-${Date.now()}`;
  const deviceId = 'web-legacy-v6';
  const cid = 'messaging:proj:legacy-v6-room';
  const storage = new IndexedDBEncryptionStorage(userId);
  const identityBytes = new Uint8Array([1, 2, 3, 4]);
  const providerBytes = new Uint8Array([5, 6, 7, 8]);

  // Ensure DB schema exists first, then inject raw legacy v6 tuple.
  await storage.saveIdentity(userId, deviceId, identityBytes);
  await seedLegacyV6State(storage.dbName, userId, deviceId, cid, identityBytes, providerBytes);

  const intent = {
    unsealed_intent_version: 1,
    message_id: `msg-vj-${Date.now()}`,
    cid,
    e2ee_group_id: cid,
    channel_type: 'messaging',
    channel_id: 'proj:legacy-v6-room',
    operation_kind: 'send',
    payload: { text: 'first-send-after-v6-upgrade' },
    checkpoint_user_id: userId,
    checkpoint_device_id: deviceId,
    signing_identity_sha256: 'abc123',
    group_generation: 0,
    status: 'pending',
    created_at: Date.now(),
    updated_at: Date.now(),
  };

  const reserved = await storage.reserveApplicationIntent(
    intent,
    {
      provider_bytes: null,
      revision: null,
      identity_bytes: identityBytes,
      intent_only: true,
      group_generation: 0,
    },
    () => {},
  );
  assert.equal(reserved.message_id, intent.message_id);

  // Verify marker was normalized in-place and provider_revision was lazily initialized.
  const normalizedMarker = await storage.loadGroupState(cid);
  assert.equal(typeof normalizedMarker, 'object');
  assert.equal(normalizedMarker.cid, cid);
  assert.equal(normalizedMarker.group_generation, 0);
  assert.equal(normalizedMarker.status, 'active');

  const cp = await storage.loadProviderCheckpoint(userId, deviceId);
  assert.equal(typeof cp.revision, 'string');
  assert.ok(cp.revision.length > 0);
});

test('RISK-VJ-WEB-01: legacy v6 boolean marker still rejects mismatched non-zero generation', async () => {
  const userId = `vj-web-gen-${Date.now()}`;
  const deviceId = 'web-legacy-v6-gen';
  const cid = 'messaging:proj:legacy-v6-gen';
  const storage = new IndexedDBEncryptionStorage(userId);
  const identityBytes = new Uint8Array([11, 22, 33]);
  const providerBytes = new Uint8Array([44, 55, 66]);

  await storage.saveIdentity(userId, deviceId, identityBytes);
  await seedLegacyV6State(storage.dbName, userId, deviceId, cid, identityBytes, providerBytes);

  const intent = {
    unsealed_intent_version: 1,
    message_id: `msg-vj-badgen-${Date.now()}`,
    cid,
    e2ee_group_id: cid,
    channel_type: 'messaging',
    channel_id: 'proj:legacy-v6-gen',
    operation_kind: 'send',
    payload: { text: 'wrong-gen' },
    checkpoint_user_id: userId,
    checkpoint_device_id: deviceId,
    signing_identity_sha256: 'abc123',
    group_generation: 2,
    status: 'pending',
    created_at: Date.now(),
    updated_at: Date.now(),
  };

  await assert.rejects(
    () =>
      storage.reserveApplicationIntent(
        intent,
        {
          provider_bytes: null,
          revision: null,
          identity_bytes: identityBytes,
          intent_only: true,
          group_generation: 2,
        },
        () => {},
      ),
    (err) => err?.code === 'old_group_generation',
  );
});

test('VJ-WEB-01 & VJ-WEB-03: legacy IDB v5 upgrades cleanly to current schema preserving messages without msg_seq', async () => {
  const userId = `vj-web-v5-${Date.now()}`;
  const storage = new IndexedDBEncryptionStorage(userId);
  const dbName = storage.dbName;
  const cid = 'messaging:proj:legacy-v5-history';

  // Create a genuine legacy IDB v5 store (predating v7 cid_msg_seq index and newer object stores).
  await new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, 5);
    req.onupgradeneeded = (ev) => {
      const db = ev.target.result;
      db.createObjectStore('meta');
      db.createObjectStore('identity');
      db.createObjectStore('groups');
      const msgs = db.createObjectStore('messages', { keyPath: 'id' });
      msgs.createIndex('cid', 'cid', { unique: false });
      msgs.createIndex('cid_created', ['cid', 'created_at'], { unique: false });
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['messages', 'groups'], 'readwrite');
      tx.objectStore('groups').put(true, cid);
      tx.objectStore('messages').put({
        id: 'legacy-unseq-1',
        cid,
        text: 'hello-from-v5',
        created_at: '2026-01-01T00:00:01.000Z',
        // Intentionally NO msg_seq field (pre-v7 legacy format).
      });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });

  // Now open via current IndexedDBEncryptionStorage -> must upgrade v5 -> current cleanly!
  const loaded = await storage.getMessages(cid, 50);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, 'legacy-unseq-1');
  assert.equal(loaded[0].text, 'hello-from-v5');

  // New sequenced message coexists cleanly alongside legacy unsequenced row.
  await storage.saveMessage({
    id: 'new-seq-2',
    cid,
    text: 'hello-from-v10',
    created_at: '2026-01-01T00:00:02.000Z',
    msg_seq: 2,
  });
  const after = await storage.getMessages(cid, 50);
  assert.equal(after.length, 2);
  const bySeq = await storage.getMessagesBySeqRange(cid, 2, 1, 0);
  assert.equal(bySeq.length, 1);
  assert.equal(bySeq[0].id, 'new-seq-2');
});
