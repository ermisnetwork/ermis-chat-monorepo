const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { webcrypto, randomUUID, createHash } = require('node:crypto');
require('fake-indexeddb/auto');
globalThis.crypto ??= webcrypto;

const { EncryptionManager, IndexedDBEncryptionStorage } = require('../dist/encryption/index.cjs');
const { ErmisChat } = require('../dist/index.cjs');

let sequence = 0;
let wasmPromise;

async function loadWasm() {
  return (wasmPromise ??= (async () => {
    const mod = await import(pathToFileURL(path.resolve(__dirname, '../src/encryption/wasm/openmls_wasm.js')));
    await mod.default({
      module_or_path: fs.readFileSync(path.resolve(__dirname, '../src/encryption/wasm/openmls_wasm_bg.wasm')),
    });
    return mod;
  })());
}

function unknown503() {
  return { response: { status: 503, data: { reason: 'message_delivery_unknown' } } };
}

async function createFixture(options = {}) {
  const w = await loadWasm();
  const user = `outbox-self-heal-${++sequence}`;
  const device = 'device-qa';
  const cid = `team:selfheal-${sequence}`;
  const topicCid = `topic:selfheal-topic-${sequence}`;
  const wasmSha = createHash('sha256')
    .update(fs.readFileSync(path.resolve(__dirname, '../src/encryption/wasm/openmls_wasm_bg.wasm')))
    .digest('hex');

  const m = new EncryptionManager();
  const storage = new IndexedDBEncryptionStorage(user, options.logger || (() => {}));
  Object.assign(m, {
    storage,
    userId: user,
    deviceId: device,
    _injectedWasm: w,
    _wasmArtifactSha256: wasmSha,
  });
  await m._initWasm();
  await m._initIdentity();
  m.initialized = true;
  const chatClient = new ErmisChat('fixture', 'project', 'http://fixture.invalid', {
    browser: false,
    logger: options.logger || (() => {}),
  });
  chatClient._setUser({ id: user });
  chatClient.deviceId = device;
  chatClient.encryptionManager = m;
  chatClient.wsConnection = { isHealthy: true };
  m.client = chatClient;
  m._resolveChannelE2eeGroupId = (routeCid) => (routeCid === topicCid ? cid : routeCid);
  m._buildFullMessageWithQuoted = async (msg) => msg;

  const group = w.Group.create_with_cid(m.provider, m.identity, cid);
  m.groups.set(cid, group);
  m._groupGenerations.set(cid, {
    cid,
    group_generation: 0,
    group_id: null,
    current_epoch: 0,
    status: 'active',
    updated_at: 1,
  });
  await m._writeMlsMutation(cid, null);

  m.e2eeClient = {
    getMlsGenerationState: async () => ({
      group_generation: 0,
      group_id: null,
      current_epoch: m.getEpoch(cid),
    }),
    sendMessage: async (_t, _id, body) => ({
      message: {
        id: body.message.id,
        msg_seq: 1,
        last_event_seq: 1,
        created_at: '2026-12-10T10:00:00Z',
      },
    }),
    updateMessage: async (_t, _id, mid) => ({
      message: { id: mid, created_at: '2026-12-10T10:00:00Z' },
    }),
  };

  return {
    w,
    m,
    chatClient,
    user,
    device,
    cid,
    topicCid,
    send: (text, id = randomUUID(), routeCid = cid) => {
      const [type, chanId] = routeCid.split(':');
      return m.sendMessage(type, chanId, routeCid, text, id);
    },
    close: async () => {
      m.destroy();
      await storage.close();
    },
  };
}

test('SH-WEB-04a: repeated 503 message_delivery_unknown preserves 3 read-only reconciles then self-heals via bounded idempotent POST /message and unblocks next send', async () => {
  const f = await createFixture();
  const stuckId = randomUUID();
  const nextId = randomUUID();
  const requests = [];
  try {
    f.m.e2eeClient.sendMessage = async (_t, _id, body, options) => {
      requests.push({
        id: body.message.id,
        reconcileOnly: options?.reconcileOnly,
        ciphertext: new Uint8Array(body.message.mls_ciphertext),
      });
      if (body.message.id === stuckId && options?.reconcileOnly !== false) {
        throw unknown503();
      }
      if (body.message.id === stuckId && requests.length === 1) {
        throw unknown503();
      }
      return {
        message: {
          id: body.message.id,
          msg_seq: requests.length,
          last_event_seq: requests.length,
          created_at: '2026-12-10T10:00:01Z',
        },
      };
    };

    // Initial POST /message -> ambiguous 503 (application_http_started = true, count = undefined)
    await assert.rejects(f.send('stuck msg', stuckId));
    let held = await f.m.storage.loadPendingE2eeSend(stuckId);
    assert.equal(held.application_http_started, true);
    assert.equal(held.reconcile_unknown_count, undefined);
    assert.equal(requests[0].reconcileOnly, false);

    // Reconcile attempts #1, #2, #3 MUST stay reconcileOnly=true
    for (let attempt = 1; attempt <= 3; attempt++) {
      await assert.rejects(f.send('stuck msg', stuckId));
      held = await f.m.storage.loadPendingE2eeSend(stuckId);
      assert.equal(requests[attempt].reconcileOnly, true);
      assert.equal(held.reconcile_unknown_count, attempt);
      assert.equal(held.reconcile_fallback_attempted, undefined);
      assert.equal(held.status, 'failed_retryable');
    }

    // Attempt #4: self-heal fallback uses reconcileOnly=false with EXACT same ciphertext & UUID
    const settled = await f.send('stuck msg', stuckId);
    assert.equal(settled.message.id, stuckId);
    assert.equal(requests[4].reconcileOnly, false);
    assert.deepEqual(requests[4].ciphertext, requests[0].ciphertext);
    held = await f.m.storage.loadPendingE2eeSend(stuckId);
    assert.equal(held.status, 'sent');
    assert.equal(held.reconcile_unknown_count, undefined);
    assert.equal(held.reconcile_fallback_attempted, undefined);

    // Subsequent message in same group immediately encrypts and succeeds
    const nextRes = await f.send('fresh after heal', nextId);
    assert.equal(nextRes.message.id, nextId);
    assert.equal(requests[5].id, nextId);
    assert.equal(requests[5].reconcileOnly, false);
  } finally {
    await f.close();
  }
});

test('SH-WEB-04b: age threshold (>= 2 unknown reconciles and >= 120s elapsed) triggers fallback immediately', async () => {
  const f = await createFixture();
  const id = randomUUID();
  const modes = [];
  try {
    f.m.e2eeClient.sendMessage = async (_t, _id, body, options) => {
      modes.push(options?.reconcileOnly);
      if (modes.length === 1 || options?.reconcileOnly === true) {
        throw unknown503();
      }
      return {
        message: { id: body.message.id, msg_seq: 11, last_event_seq: 11, created_at: '2026-12-10T10:02:00Z' },
      };
    };

    await assert.rejects(f.send('aged stuck', id));
    await assert.rejects(f.send('aged stuck', id));
    await assert.rejects(f.send('aged stuck', id));
    const rec = await f.m.storage.loadPendingE2eeSend(id);
    assert.equal(rec.reconcile_unknown_count, 2);

    // Simulate > 120s elapsed since first 503 reconcile response
    await f.m.storage.savePendingE2eeSendOutcome(rec, {
      ...rec,
      reconcile_unknown_first_at: Date.now() - 125_000,
    });

    const healed = await f.send('aged stuck', id);
    assert.equal(healed.message.id, id);
    assert.deepEqual(modes, [false, true, true, false]);
  } finally {
    await f.close();
  }
});

test('SH-WEB-04c: fallback hitting 400 epoch_stale runs _recoverEpochStaleGroup, re-seals same UUID, and delivers HTTP 200', async () => {
  const f = await createFixture();
  const id = randomUUID();
  let recoveryCalls = 0;
  let fallbackCalls = 0;
  const seenCiphertexts = [];
  try {
    f.m._recoverEpochStaleGroup = async () => {
      recoveryCalls++;
    };
    f.m.e2eeClient.sendMessage = async (_t, _id, body, options) => {
      seenCiphertexts.push(new Uint8Array(body.message.mls_ciphertext));
      if (seenCiphertexts.length === 1) {
        throw unknown503();
      }
      if (options?.reconcileOnly === true) {
        throw unknown503();
      }
      fallbackCalls++;
      if (fallbackCalls === 1) {
        throw { response: { status: 400, data: { message: 'epoch_stale: current epoch differs' } } };
      }
      return {
        message: { id: body.message.id, msg_seq: 20, last_event_seq: 20, created_at: '2026-12-10T10:03:00Z' },
      };
    };

    await assert.rejects(f.send('epoch rotated while stuck', id));
    const rec = await f.m.storage.loadPendingE2eeSend(id);
    await f.m.storage.savePendingE2eeSendOutcome(rec, {
      ...rec,
      reconcile_unknown_count: 3,
      reconcile_unknown_first_at: Date.now() - 5_000,
    });

    const res = await f.send('epoch rotated while stuck', id);
    assert.equal(res.message.id, id);
    assert.equal(recoveryCalls, 1);
    assert.equal(fallbackCalls, 2);
    // Second fallback call sent fresh re-sealed ciphertext for the exact same UUID
    assert.notDeepEqual(seenCiphertexts[seenCiphertexts.length - 1], seenCiphertexts[0]);
    const finalRec = await f.m.storage.loadPendingE2eeSend(id);
    assert.equal(finalRec.status, 'sent');
    assert.equal(finalRec.reconcile_unknown_count, undefined);
  } finally {
    await f.close();
  }
});

test('SH-WEB-04d: deterministic 4xx rejection and post-fallback exhausted 503 terminate stuck predecessor and unblock child topic send on the same attempt', async () => {
  const f = await createFixture();
  const deadPredId = randomUUID();
  const exhaustedPredId = randomUUID();
  const topicMsg1 = randomUUID();
  const topicMsg2 = randomUUID();
  const failedUiIds = [];
  try {
    const groupChannel = f.chatClient.channel('team', f.cid.slice(5));
    groupChannel.failPendingE2eeAttachmentUpload = (msgId) => failedUiIds.push(msgId);
    f.chatClient.activeChannels[f.cid] = groupChannel;

    // 1) Stuck predecessor gets deterministic 404 on fallback -> failed_terminal -> child topic send succeeds immediately
    f.m.e2eeClient.sendMessage = async (_t, _id, body, options) => {
      if (body.message.id === deadPredId) {
        if (options?.reconcileOnly === false && (await f.m.storage.loadPendingE2eeSend(deadPredId))?.reconcile_fallback_attempted) {
          throw { response: { status: 404, data: { message: 'channel not found' } } };
        }
        throw unknown503();
      }
      return {
        message: { id: body.message.id, msg_seq: 30, last_event_seq: 30, created_at: '2026-12-10T10:04:00Z' },
      };
    };

    await assert.rejects(f.send('dead predecessor', deadPredId));
    const pred1 = await f.m.storage.loadPendingE2eeSend(deadPredId);
    await f.m.storage.savePendingE2eeSendOutcome(pred1, {
      ...pred1,
      reconcile_unknown_count: 3,
      reconcile_unknown_first_at: Date.now() - 10_000,
    });

    const topicRes1 = await f.send('topic msg after 404 predecessor', topicMsg1, f.topicCid);
    assert.equal(topicRes1.message.id, topicMsg1);
    assert.equal((await f.m.storage.loadPendingE2eeSend(deadPredId)).status, 'failed_terminal');
    assert.ok(failedUiIds.includes(deadPredId));

    // 2) Predecessor whose fallback already failed hits 5th 503 message_delivery_unknown -> failed_terminal -> next topic send succeeds immediately
    f.m.e2eeClient.sendMessage = async (_t, _id, body) => {
      if (body.message.id === exhaustedPredId) {
        throw unknown503();
      }
      return {
        message: { id: body.message.id, msg_seq: 31, last_event_seq: 31, created_at: '2026-12-10T10:04:01Z' },
      };
    };

    await assert.rejects(f.send('exhausted predecessor', exhaustedPredId));
    const pred2 = await f.m.storage.loadPendingE2eeSend(exhaustedPredId);
    await f.m.storage.savePendingE2eeSendOutcome(pred2, {
      ...pred2,
      reconcile_unknown_count: 4,
      reconcile_unknown_first_at: Date.now() - 20_000,
      reconcile_fallback_attempted: true,
    });

    const topicRes2 = await f.send('topic msg after exhausted predecessor', topicMsg2, f.topicCid);
    assert.equal(topicRes2.message.id, topicMsg2);
    const term2 = await f.m.storage.loadPendingE2eeSend(exhaustedPredId);
    assert.equal(term2.status, 'failed_terminal');
    assert.equal(term2.last_error, 'reconcile_delivery_unknown_exhausted');
    assert.ok(failedUiIds.includes(exhaustedPredId));
  } finally {
    await f.close();
  }
});

test('SH-WEB-04e: offline guard does not consume reconcile_fallback_attempted while offline', async () => {
  const f = await createFixture();
  const id = randomUUID();
  let calls = 0;
  try {
    f.m.e2eeClient.sendMessage = async (_t, _id, body, options) => {
      calls++;
      if (calls === 1) throw unknown503();
      assert.equal(options?.reconcileOnly, false);
      return {
        message: { id: body.message.id, msg_seq: 40, last_event_seq: 40, created_at: '2026-12-10T10:05:00Z' },
      };
    };

    await assert.rejects(f.send('offline guarded', id));
    const rec = await f.m.storage.loadPendingE2eeSend(id);
    await f.m.storage.savePendingE2eeSendOutcome(rec, {
      ...rec,
      reconcile_unknown_count: 3,
      reconcile_unknown_first_at: Date.now() - 5_000,
    });

    // Go offline before fallback runs
    f.chatClient.wsConnection.isHealthy = false;
    await assert.rejects(f.send('offline guarded', id), (err) => err?.code === 'ERR_NETWORK' && err?.isOffline === true);
    assert.equal(calls, 1, 'no HTTP attempt while offline');
    assert.equal((await f.m.storage.loadPendingE2eeSend(id)).reconcile_fallback_attempted, undefined);

    // Come back online -> fallback executes once and delivers
    f.chatClient.wsConnection.isHealthy = true;
    const res = await f.send('offline guarded', id);
    assert.equal(res.message.id, id);
    assert.equal(calls, 2);
  } finally {
    await f.close();
  }
});

test('SH-WEB-04f: reload restores pending/failed sealed text record into channel UI presentation', async () => {
  const f = await createFixture();
  const id = randomUUID();
  try {
    f.m.e2eeClient.sendMessage = async () => {
      throw unknown503();
    };
    await assert.rejects(f.send('visible after reload', id));
    const rec = await f.m.storage.loadPendingE2eeSend(id);
    assert.equal(rec.status, 'failed_retryable');
    // Simulate legacy sealed text record without unsealed_intent_version or files
    await f.m.storage.savePendingE2eeSend({
      ...rec,
      unsealed_intent_version: undefined,
      files: undefined,
      manifest: undefined,
    });

    const ch = f.chatClient.channel('team', f.cid.slice(5));
    assert.equal(ch.state.messages.find((m) => m.id === id), undefined);
    await f.m._restorePendingE2eeAttachmentPresentations();
    const restored = ch.state.messages.find((m) => m.id === id);
    assert.ok(restored, 'sealed text record must be restored into channel timeline');
    assert.equal(restored.text, 'visible after reload');
    assert.equal(restored.status, 'error');
  } finally {
    await f.close();
  }
});

test('SH-WEB-04g: queued reconcile schedules bounded self-heal timer, cancel/destroy clears timers, and 404 preserves failed_terminal without CAS conflict', async () => {
  const f = await createFixture();
  const id = randomUUID();
  const terminalId = randomUUID();
  const destroyTimerId = randomUUID();
  try {
    let terminalCalls = 0;
    f.m.e2eeClient.sendMessage = async (_t, _id, body) => {
      if (body.message.id === id || body.message.id === destroyTimerId) throw unknown503();
      terminalCalls++;
      if (terminalCalls === 1) throw unknown503();
      throw { response: { status: 404, data: { message: 'gone' } } };
    };

    // 1) 503 on queued reconcile schedules bounded retry timer; cancelPendingE2eeSend clears it
    await assert.rejects(f.send('timer test', id));
    const rec = await f.m.storage.loadPendingE2eeSend(id);
    await f.m._processQueuedE2eeAttachmentMessage(rec, {});
    assert.equal(f.m._pendingSendReconcileTimers.has(id), true, 'bounded backoff timer scheduled');
    assert.equal((await f.m.storage.loadPendingE2eeSend(id)).reconcile_unknown_count, 1);
    await f.m.cancelPendingE2eeSend(id);
    assert.equal(f.m._pendingSendReconcileTimers.has(id), false, 'cancelPendingE2eeSend clears timer');

    // 2) 404 on queued reconcile transitions to failed_terminal without CAS conflict crash
    await assert.rejects(f.send('terminal test', terminalId));
    const termRec = await f.m.storage.loadPendingE2eeSend(terminalId);
    assert.ok(termRec.mls_ciphertext, 'terminal test record was sealed');
    let callbackError = null;
    await f.m._processQueuedE2eeAttachmentMessage(termRec, {
      onError: (err) => {
        callbackError = err;
      },
    });
    assert.ok(callbackError);
    assert.equal((await f.m.storage.loadPendingE2eeSend(terminalId)).status, 'failed_terminal');
    assert.equal(f.m._pendingSendReconcileTimers.has(terminalId), false);

    // 3) destroy() clears all pending reconcile timers cleanly
    await assert.rejects(f.send('destroy timer test', destroyTimerId));
    const destroyRec = await f.m.storage.loadPendingE2eeSend(destroyTimerId);
    await f.m._processQueuedE2eeAttachmentMessage(destroyRec, {});
    assert.equal(f.m._pendingSendReconcileTimers.has(destroyTimerId), true);
    f.m.destroy();
    assert.equal(f.m._pendingSendReconcileTimers.size, 0);
  } finally {
    await f.close();
  }
});

test('SH-WEB-05a: ChannelState self-heals non-Date string created_at in addMessagesSorted, updateMessageById, removeQuotedMessageReferences, setters, and lastMessage()', async () => {
  const f = await createFixture();
  try {
    const ch = f.chatClient.channel('team', f.cid.slice(5));
    const corruptedId = randomUUID();
    const sendingId = randomUUID();
    const quotedId = randomUUID();

    // Inject raw message with ISO string created_at directly into messageSets (reproducing live W2 corruption)
    ch.state.messageSets[0].messages.push({
      id: corruptedId,
      text: 'hydrated from cache',
      status: 'received',
      created_at: '2026-12-10T08:05:53.152Z',
      updated_at: '2026-12-10T08:05:54.000Z',
      quoted_message_id: quotedId,
    });
    ch.state.messageSets[0].messages.push({
      id: sendingId,
      text: 'sending now',
      status: 'sending',
      created_at: '2026-12-10T08:05:50.000Z',
    });

    // Adding a confirmed message with timestampChanged=true must NOT throw created_at.getTime is not a function
    const confirmedId = randomUUID();
    ch.state.addMessageSorted(
      {
        id: confirmedId,
        text: 'new confirmed msg',
        status: 'received',
        created_at: '2026-12-10T08:06:00.000Z',
      },
      true,
      true,
      'current',
    );

    const healedCorrupted = ch.state.findMessage(corruptedId);
    const healedSending = ch.state.findMessage(sendingId);
    assert.ok(healedCorrupted.created_at instanceof Date, 'corrupted created_at normalized to Date');
    assert.ok(healedSending.created_at instanceof Date, 'sending created_at normalized to Date');
    assert.ok(
      healedSending.created_at.getTime() > healedCorrupted.created_at.getTime(),
      'sending message pushed after max non-sending timestamp',
    );

    // updateMessageById returning string created_at must normalize to Date
    ch.state.updateMessageById(confirmedId, (m) => ({
      ...m,
      created_at: '2026-12-10T08:06:05.000Z',
    }));
    assert.ok(ch.state.findMessage(confirmedId).created_at instanceof Date);

    // removeQuotedMessageReferences with string created_at must not throw toISOString()
    ch.state.messageSets[0].messages[0].created_at = '2026-12-10T08:05:53.152Z';
    assert.doesNotThrow(() =>
      ch.state.removeQuotedMessageReferences({
        id: quotedId,
        text: 'deleted quote',
        created_at: '2026-12-10T08:00:00.000Z',
      }),
    );

    // Setter + lastMessage() safety
    ch.state.messages = [
      { id: 'm1', text: 'a', created_at: '2026-12-10T08:01:00.000Z', status: 'received' },
      { id: 'm2', text: 'b', created_at: '2026-12-10T08:02:00.000Z', status: 'received' },
    ];
    assert.ok(ch.state.messages.every((m) => m.created_at instanceof Date));
    assert.equal(ch.lastMessage().id, 'm2');
  } finally {
    await f.close();
  }
});

test('SH-WEB-05b: Channel._hydrateTopicPreviewsFromLocalCache preserves Date created_at on topic.state.messageSets', async () => {
  const f = await createFixture();
  try {
    const parent = f.chatClient.channel('team', f.cid.slice(5));
    const topic = f.chatClient.channel('topic', f.topicCid.slice(6));
    const msgId = randomUUID();
    topic.data = { cid: f.topicCid, parent_cid: f.cid, mls_enabled: true };
    topic.state.addMessageSorted({
      id: msgId,
      cid: f.topicCid,
      content_type: 'mls',
      mls_ciphertext: 'AQID',
      text: '',
      created_at: '2026-12-10T08:05:53.152Z',
      status: 'received',
    });

    // Save decrypted StoredMessage (ISO string created_at) into IndexedDB
    await f.m.storage.saveMessage({
      id: msgId,
      cid: f.topicCid,
      content_type: 'standard',
      type: 'regular',
      text: 'Decrypted topic preview',
      user_id: f.user,
      created_at: '2026-12-10T08:05:53.152Z',
      updated_at: '2026-12-10T08:05:55.000Z',
      status: 'received',
    });

    parent.state.topics = [topic];
    const loadedEvent = new Promise((resolve) => {
      const sub = f.chatClient.on('e2ee.local_messages_loaded', (ev) => {
        if (ev.cid === f.topicCid) {
          sub.unsubscribe();
          resolve(ev);
        }
      });
    });

    parent._hydrateTopicPreviewsFromLocalCache();
    await loadedEvent;

    const hydratedMsg = topic.state.findMessage(msgId);
    assert.equal(hydratedMsg.content_type, 'standard');
    assert.equal(hydratedMsg.text, 'Decrypted topic preview');
    assert.ok(hydratedMsg.created_at instanceof Date, 'topic hydrated created_at must remain a Date instance');
    assert.ok(hydratedMsg.updated_at instanceof Date, 'topic hydrated updated_at must remain a Date instance');

    // Sending/adding a confirmed message immediately after topic hydration must succeed cleanly
    assert.doesNotThrow(() =>
      topic.state.addMessageSorted(
        {
          id: randomUUID(),
          cid: f.topicCid,
          text: 'reply after hydration',
          status: 'received',
          created_at: '2026-12-10T08:06:00.000Z',
        },
        true,
        true,
        'current',
      ),
    );
  } finally {
    await f.close();
  }
});

test('SH-WEB-OFFLINE-GATE-01a: navigator.onLine=false does not block E2EE send when wsConnection.isHealthy=true', async () => {
  const f = await createFixture();
  const originalNavigator = globalThis.navigator;
  const requests = [];
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: false },
    });
    f.chatClient.wsConnection = { isHealthy: true };
    f.m.e2eeClient.sendMessage = async (_t, _id, body, options) => {
      requests.push({ id: body.message.id, reconcileOnly: Boolean(options?.reconcileOnly) });
      return {
        message: {
          id: body.message.id,
          msg_seq: requests.length,
          last_event_seq: requests.length,
          created_at: '2026-12-11T10:05:00.000Z',
        },
      };
    };

    const msgId = randomUUID();
    const res = await f.send('check link https://github.com/Sub2s/skypc-issues/issues/226', msgId);
    assert.equal(res.message.id, msgId);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].reconcileOnly, false);
    const persisted = await f.m.storage.loadPendingE2eeSend(msgId);
    assert.equal(persisted.status, 'sent');
  } finally {
    if (originalNavigator === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator });
    await f.close();
  }
});

test('SH-WEB-OFFLINE-GATE-01b: real offline (ws unhealthy or absent with navigator.onLine=false) still defers without HTTP and logs diagnostic reason', async () => {
  const logs = [];
  const f = await createFixture({ logger: (_level, message) => logs.push(String(message)) });
  const originalNavigator = globalThis.navigator;
  let sendCalls = 0;
  try {
    f.m.e2eeClient.sendMessage = async () => {
      sendCalls += 1;
      throw new Error('must not reach HTTP while offline');
    };

    // Case 1: wsConnection.isHealthy === false
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: false },
    });
    f.chatClient.wsConnection = { isHealthy: false };
    const id1 = randomUUID();
    await assert.rejects(
      f.send('offline ws down', id1),
      (err) => err?.code === 'ERR_NETWORK' && err?.isOffline === true && err?.offlinePrecheck === true,
    );
    assert.equal(sendCalls, 0);
    const held1 = await f.m.storage.loadPendingE2eeSend(id1);
    assert.equal(held1.application_http_started, false);
    assert.equal(held1.status, 'failed_retryable');
    assert.ok(
      logs.some((line) => line.includes('pending_send_deferred reason=offline_precheck mode=not_started ws_healthy=false nav_online=false')),
      `expected diagnostic marker, got: ${logs.join(' | ')}`,
    );

    // Case 2: wsConnection absent + navigator.onLine === false
    f.chatClient.wsConnection = null;
    assert.equal(f.m._isNetworkOfflineForSend(), true);
  } finally {
    if (originalNavigator === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator });
    await f.close();
  }
});

test('SH-WEB-STORAGE-EPOCH-STALE-CLEAR: authoritative true->false clear persists after 400 epoch_stale while stale false caller still cannot clear true', async () => {
  const f = await createFixture();
  const id = randomUUID();
  try {
    const initial = await f.m._prepareApplicationSend({
      message_id: id,
      cid: f.cid,
      e2ee_group_id: f.cid,
      channel_type: 'team',
      channel_id: f.cid.slice(5),
      operation_kind: 'send',
      payload: { text: 'epoch stale clear test' },
      status: 'sending',
      created_at: 1,
      updated_at: 1,
    });
    assert.equal(initial.application_http_started, false);

    // Winner marks true
    const marked = { ...initial, application_http_started: true };
    assert.equal(await f.m.storage.savePendingE2eeSendOutcome(initial, marked), true);
    assert.equal((await f.m.storage.loadPendingE2eeSend(id)).application_http_started, true);

    // Stale caller still holding initial (false) must NOT clear true
    assert.equal(await f.m.storage.savePendingE2eeSendOutcome(initial, { ...initial, last_error: 'stale' }), true);
    assert.equal((await f.m.storage.loadPendingE2eeSend(id)).application_http_started, true);

    // Authoritative winner holding marked (true) clearing to false (after 400 epoch_stale) MUST persist false
    const current = await f.m.storage.loadPendingE2eeSend(id);
    assert.equal(current.application_http_started, true);
    assert.equal(
      await f.m.storage.savePendingE2eeSendOutcome(current, { ...current, application_http_started: false }),
      true,
    );
    assert.equal((await f.m.storage.loadPendingE2eeSend(id)).application_http_started, false);
  } finally {
    await f.close();
  }
});

test('SH-WEB-OUTBOX-NOT-STARTED-SELF-HEAL: transient pre-HTTP failure on mode=not_started auto-heals in background and unblocks subsequent sends', async () => {
  const f = await createFixture();
  const originalBackoff = EncryptionManager._PENDING_RECONCILE_BACKOFF_MS;
  const id = randomUUID();
  const nextId = randomUUID();
  let sendAttempts = 0;
  let healComplete;
  const healed = new Promise((resolve) => { healComplete = resolve; });
  try {
    EncryptionManager._PENDING_RECONCILE_BACKOFF_MS = [25, 50, 100];
    const ch = f.chatClient.channel('team', f.cid.slice(5));
    ch.data = { cid: f.cid, type: 'team', id: f.cid.slice(5), mls_enabled: true };
    ch.initialized = true;
    f.chatClient.activeChannels[f.cid] = ch;
    const origComplete = ch.completePendingE2eeAttachmentUpload.bind(ch);
    ch.completePendingE2eeAttachmentUpload = (mid, response) => {
      origComplete(mid, response);
      if (mid === id) healComplete(response);
    };

    // First attempt: simulate authoritative 400 epoch_stale whose recovery temporarily fails,
    // leaving durable record at application_http_started=false & status='failed_retryable'.
    let recoveryCalls = 0;
    f.m._recoverEpochStaleGroup = async () => {
      recoveryCalls += 1;
      if (recoveryCalls === 1) {
        throw Object.assign(new Error('Transient sync hiccup'), { code: 'ERR_NETWORK' });
      }
    };
    f.m.e2eeClient.sendMessage = async (_t, _id, body) => {
      sendAttempts += 1;
      if (body.message.id === id && sendAttempts === 1) {
        throw { response: { status: 400, data: { message: 'epoch_stale: current epoch differs' } } };
      }
      return {
        message: {
          id: body.message.id,
          msg_seq: sendAttempts,
          last_event_seq: sendAttempts,
          created_at: '2026-12-11T10:06:00.000Z',
        },
      };
    };

    await assert.rejects(f.send('transient epoch_stale failure', id));
    const afterFirstFail = await f.m.storage.loadPendingE2eeSend(id);
    assert.equal(afterFirstFail.application_http_started, false, '400 epoch_stale must clear application_http_started back to false');
    assert.equal(afterFirstFail.status, 'failed_retryable');

    // Background not_started self-heal timer must fire automatically without F5 or manual Retry.
    await Promise.race([
      healed,
      new Promise((_, reject) => setTimeout(() => reject(new Error('not_started self-heal did not trigger in time')), 2000)),
    ]);
    assert.equal(await f.m.storage.loadPendingE2eeSend(id), null, 'healed record should be cleaned up after sent');

    // Subsequent message immediately sends cleanly
    const nextRes = await f.send('message after auto-heal', nextId);
    assert.equal(nextRes.message.id, nextId);
  } finally {
    EncryptionManager._PENDING_RECONCILE_BACKOFF_MS = originalBackoff;
    await f.close();
  }
});
