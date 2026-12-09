const test = require('node:test');
const assert = require('node:assert/strict');
const {
  Channel,
  EncryptionManager,
  DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE,
  resolveMaxAttachmentsPerMessage,
  validateAttachmentCount,
} = require('../dist/index.cjs');

function makeChannel(postImpl, options = {}) {
  let active = true;
  const client = {
    baseURL: 'https://api.example.test',
    userID: 'alice',
    user: { id: 'alice', name: 'Alice' },
    options: options.clientOptions || {},
    activeChannels: {},
    state: {
      users: { alice: { id: 'alice', name: 'Alice' } },
      updateUserReference() {},
    },
    wsConnection: { isHealthy: true },
    dispatchEvent() {},
    _callClientListeners() {},
    logger() {},
    post: postImpl,
    get: async () => ({}),
    encryptionManager: options.encryptionManager || null,
  };
  const channel = new Channel(client, 'team', 'cap50', {
    cid: 'team:cap50',
    mls_enabled: Boolean(options.mlsEnabled),
  });
  channel.initialized = true;
  channel._isEffectiveE2ee = () => Boolean(options.mlsEnabled);
  return { channel, client, setHealthy: (v) => { active = v; client.wsConnection.isHealthy = v; } };
}

function installFakeXhr(onSend) {
  const previousXhr = global.XMLHttpRequest;
  class FakeXMLHttpRequest {
    constructor() {
      this.upload = {};
      this.status = 200;
      this.responseText = '';
    }
    open(method, url) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader() {}
    getResponseHeader() {
      return '"etag-1"';
    }
    send(body) {
      if (onSend) {
        onSend(this, body);
        return;
      }
      setImmediate(() => {
        this.status = 200;
        this.onload?.();
      });
    }
    abort() {
      this.onabort?.();
    }
  }
  global.XMLHttpRequest = FakeXMLHttpRequest;
  return () => {
    if (previousXhr === undefined) delete global.XMLHttpRequest;
    else global.XMLHttpRequest = previousXhr;
  };
}

function makeFiles(count, prefix = 'img') {
  return Array.from({ length: count }, (_, i) =>
    new File([new Uint8Array([i & 0xff, 1, 2, 3])], `${prefix}-${i + 1}.jpg`, { type: 'image/jpeg' }),
  );
}

test('attachment limit helpers default to 50 and validate overrides', () => {
  assert.equal(DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE, 50);
  assert.equal(resolveMaxAttachmentsPerMessage(), 50);
  assert.equal(resolveMaxAttachmentsPerMessage(0), 50);
  assert.equal(resolveMaxAttachmentsPerMessage(-5), 50);
  assert.equal(resolveMaxAttachmentsPerMessage(25), 25);

  assert.doesNotThrow(() => validateAttachmentCount(49, 50));
  assert.doesNotThrow(() => validateAttachmentCount(50, 50));
  assert.throws(
    () => validateAttachmentCount(51, 50),
    (err) => err.code === 'max_attachments_exceeded' && err.limit === 50 && err.message.includes('50'),
  );
});

test('standard enqueueAttachmentMessage blocks 51st file pre-upload with zero requests or state mutation', async () => {
  let postCalls = 0;
  const { channel } = makeChannel(async () => {
    postCalls += 1;
    return {};
  });

  await assert.rejects(
    () => channel.enqueueAttachmentMessage({ text: 'too many' }, makeFiles(51)),
    (err) => err.code === 'max_attachments_exceeded' && err.limit === 50,
  );
  assert.equal(postCalls, 0);
  assert.equal(channel.state.messages.length, 0);
});

test('standard enqueueAttachmentMessage sends a single message with 50 files intact', async () => {
  const restoreXhr = installFakeXhr();
  let presignCalls = 0;
  let confirmCalls = 0;
  let postedBody = null;
  const { channel } = makeChannel(async (url, body) => {
    if (url.endsWith('/file/presign')) {
      presignCalls += 1;
      return {
        attachment_id: `att-${presignCalls}`,
        upload_mode: 'single',
        upload_url: `https://storage.example.test/att-${presignCalls}`,
      };
    }
    if (url.endsWith('/file/confirm')) {
      confirmCalls += 1;
      return { file: `https://cdn.example.test/att-${confirmCalls}.jpg` };
    }
    if (url.endsWith('/message')) {
      postedBody = body;
      return {
        message: {
          ...body.message,
          created_at: new Date().toISOString(),
          user: { id: 'alice', name: 'Alice' },
        },
      };
    }
    throw new Error(`Unexpected POST ${url}`);
  });

  try {
    const result = await channel.enqueueAttachmentMessage({ text: 'batch-50' }, makeFiles(50));
    const messageId = result.message.id;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const msg = channel.state.findMessage(messageId);
      if (msg?.status === 'received') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(presignCalls, 50);
    assert.equal(confirmCalls, 50);
    assert.ok(postedBody, 'expected /message POST');
    assert.equal(postedBody.message.text, 'batch-50');
    assert.equal(postedBody.message.attachments.length, 50);
    assert.equal(channel.state.findMessage(messageId)?.status, 'received');
    assert.equal(channel.state.findMessage(messageId)?.attachments?.length, 50);
  } finally {
    restoreXhr();
  }
});

test('E2EE enqueueE2eeAttachmentMessage allows 50 and blocks 51 pre-upload', async () => {
  const enqueuedCalls = [];
  const encryptionManager = {
    initialized: true,
    async enqueueE2eeAttachmentMessage(params) {
      enqueuedCalls.push(params);
      return {};
    },
  };
  const { channel } = makeChannel(async () => ({}), { mlsEnabled: true, encryptionManager });

  await assert.rejects(
    () => channel.enqueueAttachmentMessage({ text: 'e2ee-51' }, makeFiles(51)),
    (err) => err.code === 'max_attachments_exceeded' && err.limit === 50,
  );
  assert.equal(enqueuedCalls.length, 0);
  assert.equal(channel.state.messages.length, 0);

  const res = await channel.enqueueAttachmentMessage({ text: 'e2ee-50' }, makeFiles(50));
  assert.equal(enqueuedCalls.length, 1);
  assert.equal(enqueuedCalls[0].files.length, 50);
  assert.equal(enqueuedCalls[0].messageId, res.message.id);
  assert.equal(res.message.attachments.length, 50);
});

test('sendMessage rejects >50 user attachments or e2ee_attachment_ids before POST, ignoring linkPreview', async () => {
  let posts = 0;
  const { channel } = makeChannel(async () => {
    posts += 1;
    return { message: { id: 'ok', text: 'ok' } };
  });

  const fiftyImagesPlusLink = [
    ...Array.from({ length: 50 }, (_, i) => ({ type: 'image', image_url: `https://cdn.example.test/${i}.jpg` })),
    { type: 'linkPreview', title: 'Example', link_url: 'https://example.test' },
  ];
  await channel.sendMessage({ text: 'https://example.test', attachments: fiftyImagesPlusLink });
  assert.equal(posts, 1);

  const fiftyOneImages = Array.from({ length: 51 }, (_, i) => ({
    type: 'image',
    image_url: `https://cdn.example.test/${i}.jpg`,
  }));
  await assert.rejects(
    () => channel.sendMessage({ text: 'over', attachments: fiftyOneImages }),
    (err) => err.code === 'max_attachments_exceeded' && err.limit === 50,
  );
  assert.equal(posts, 1);

  const fiftyOneE2eeIds = Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  await assert.rejects(
    () => channel.sendMessage({ text: 'over-e2ee', e2ee_attachment_ids: fiftyOneE2eeIds }),
    (err) => err.code === 'max_attachments_exceeded' && err.limit === 50,
  );
  assert.equal(posts, 1);
});

test('mid-batch upload network failure preserves caption, UUID, and uploaded items for retry without re-uploading item 1', async () => {
  let failSecondOnce = true;
  let xhrCalls = 0;
  const restoreXhr = installFakeXhr((xhr) => {
    xhrCalls += 1;
    if (xhrCalls === 2 && failSecondOnce) {
      failSecondOnce = false;
      setImmediate(() => {
        xhr.status = 0;
        xhr.onerror?.();
      });
      return;
    }
    setImmediate(() => {
      xhr.status = 200;
      xhr.onload?.();
    });
  });

  let presignCalls = 0;
  let postedMessage = null;
  const { channel, setHealthy } = makeChannel(async (url, body) => {
    if (url.endsWith('/file/presign')) {
      presignCalls += 1;
      return {
        attachment_id: `retry-att-${presignCalls}`,
        upload_mode: 'single',
        upload_url: `https://storage.example.test/retry-${presignCalls}`,
      };
    }
    if (url.endsWith('/file/confirm')) {
      return { file: `https://cdn.example.test/${body.attachment_id}.jpg` };
    }
    if (url.endsWith('/message')) {
      postedMessage = body.message;
      return { message: { ...body.message, created_at: new Date().toISOString(), user: { id: 'alice' } } };
    }
    throw new Error(`Unexpected POST ${url}`);
  });

  try {
    const queued = await channel.enqueueAttachmentMessage({ text: 'keep-caption' }, makeFiles(3));
    const messageId = queued.message.id;

    // Wait for mid-batch failure on file 2
    const deadline1 = Date.now() + 3000;
    while (Date.now() < deadline1) {
      if (channel.state.findMessage(messageId)?.status === 'failed_offline') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const failedMsg = channel.state.findMessage(messageId);
    assert.equal(failedMsg.status, 'failed_offline');
    assert.equal(failedMsg.text, 'keep-caption');
    assert.equal(failedMsg.attachments.length, 3);
    assert.equal(postedMessage, null, 'must never post partial message on mid-batch failure');
    assert.equal(presignCalls, 2);

    // Retry same message UUID: file 1 must NOT be re-uploaded
    setHealthy(true);
    await channel.retryMessage(messageId);
    assert.ok(postedMessage);
    assert.equal(postedMessage.id, messageId);
    assert.equal(postedMessage.text, 'keep-caption');
    assert.equal(postedMessage.attachments.length, 3);
    // File 1 succeeded before failure; File 2 reused its cached presign session; File 3 presigned once -> 3 presigns, 4 PUT attempts
    assert.equal(presignCalls, 3);
    assert.equal(xhrCalls, 4);
    assert.equal(channel.state.findMessage(messageId)?.status, 'received');
  } finally {
    restoreXhr();
  }
});

test('own-device E2EE message.new does not clobber IndexedDB manifest with local blob placeholders before completePendingE2eeAttachmentUpload', async () => {
  const savedMessages = [];
  const revokedUrls = [];
  const origRevoke = URL.revokeObjectURL;
  URL.revokeObjectURL = (u) => revokedUrls.push(u);

  const encryptionManager = {
    initialized: true,
    deviceId: 'dev-1',
    storage: {
      async saveMessage(msg) {
        savedMessages.push(msg);
      },
    },
    async enqueueE2eeAttachmentMessage() {
      return {};
    },
  };
  const { channel } = makeChannel(async () => ({}), { mlsEnabled: true, encryptionManager });
  channel.state.isUpToDate = true;

  try {
    const queued = await channel.enqueueAttachmentMessage({ text: 'e2ee-race' }, makeFiles(2));
    const messageId = queued.message.id;
    channel.updatePendingE2eeAttachmentUpload(messageId, { fileIndex: 0, phase: 'completing', percentage: 99 });
    channel.updatePendingE2eeAttachmentUpload(messageId, { fileIndex: 1, phase: 'completing', percentage: 99 });

    // Simulate WS own-device echo arriving BEFORE completePendingE2eeAttachmentUpload
    await channel._handleChannelEvent({
      type: 'message.new',
      cid: channel.cid,
      user: { id: 'alice', name: 'Alice' },
      message: {
        id: messageId,
        cid: channel.cid,
        user: { id: 'alice', name: 'Alice' },
        content_type: 'mls',
        mls_ciphertext: 'ZmFrZQ==',
        device_id: 'dev-1',
        msg_seq: 439,
        created_at: new Date().toISOString(),
      },
    });

    assert.equal(savedMessages.length, 0, 'WS own-device echo must never save local blob placeholders to IndexedDB');
    assert.equal(channel.state.findMessage(messageId)?.msg_seq, 439);
    assert.equal(revokedUrls.length, 0, 'local blob URLs must stay alive until confirmed manifest arrives');

    // Now simulate authoritative settled manifest returned from manager._dispatchPreparedApplicationSend
    const settledManifests = [
      { schema_version: 1, attachment_id: 'att-1', assets: [{ kind: 'original', asset_id: 'a1' }] },
      { schema_version: 1, attachment_id: 'att-2', assets: [{ kind: 'original', asset_id: 'a2' }] },
    ];
    channel.completePendingE2eeAttachmentUpload(messageId, {
      message: {
        id: messageId,
        cid: channel.cid,
        content_type: 'standard',
        text: 'e2ee-race',
        user: { id: 'alice', name: 'Alice' },
        attachments: settledManifests,
      },
    });

    const settled = channel.state.findMessage(messageId);
    assert.equal(settled.status, 'received');
    assert.equal(settled.msg_seq, 439);
    assert.deepEqual(settled.attachments, settledManifests);
    assert.equal(settled.attachments[0].upload_status, undefined);
  } finally {
    URL.revokeObjectURL = origRevoke;
  }
});

test('Web E2EE queryE2eeAttachmentMessages paginates across pages so files & voice behind 50+ images appear', async () => {
  const mgr = Object.create(EncryptionManager.prototype);

  const page1Projections = Array.from({ length: 100 }, (_, i) => ({
    attachment_id: `img-${i}`,
    message_id: 'msg-images',
    cid: 'team:proj:ch1',
    created_by_user_id: 'alice',
    created_at: new Date(1765000500000 - i * 1000).toISOString(),
    updated_at: new Date(1765000500000 - i * 1000).toISOString(),
    assets: [{ asset_id: `a-img-${i}`, kind: 'original', cipher_size: 1024 }],
  }));
  const page2Projections = [
    {
      attachment_id: 'pdf-1',
      message_id: 'msg-mixed',
      cid: 'team:proj:ch1',
      created_by_user_id: 'alice',
      created_at: new Date(1765000100000).toISOString(),
      updated_at: new Date(1765000100000).toISOString(),
      assets: [{ asset_id: 'a-pdf-1', kind: 'original', cipher_size: 2048 }],
    },
    {
      attachment_id: 'voice-1',
      message_id: 'msg-voice',
      cid: 'team:proj:ch1',
      created_by_user_id: 'bob',
      created_at: new Date(1765000050000).toISOString(),
      updated_at: new Date(1765000050000).toISOString(),
      assets: [{ asset_id: 'a-voice-1', kind: 'original', cipher_size: 4096 }],
    },
  ];

  const queryCalls = [];
  mgr.e2eeClient = {
    queryE2eeAttachments: async (type, id, opts) => {
      queryCalls.push(opts);
      if (!opts.cursor) {
        return {
          attachments: page1Projections,
          next_cursor: { created_at: '2026-12-09T09:00:00Z', attachment_id: 'img-99' },
          has_more: true,
        };
      }
      return {
        attachments: page2Projections,
        next_cursor: null,
        has_more: false,
      };
    },
  };

  const imgManifests = page1Projections.map((p) => ({
    version: 1,
    attachment_id: p.attachment_id,
    assets: [{ kind: 'original', asset_id: p.assets[0].asset_id, display: { name: `${p.attachment_id}.jpg`, mime_type: 'image/jpeg', size: 1000 } }],
  }));
  const pdfManifest = {
    version: 1,
    attachment_id: 'pdf-1',
    assets: [{ kind: 'original', asset_id: 'a-pdf-1', display: { name: 'qa_doc_01.pdf', mime_type: 'application/pdf', size: 75 } }],
  };
  const voiceManifest = {
    version: 1,
    attachment_id: 'voice-1',
    assets: [{ kind: 'original', asset_id: 'a-voice-1', display: { name: 'CH1-AUDIO.wav', mime_type: 'audio/wav', size: 4000 } }],
  };

  mgr.storage = {
    loadMessages: async (ids) => {
      const m = new Map();
      if (ids.includes('msg-images')) m.set('msg-images', { id: 'msg-images', attachments: imgManifests });
      if (ids.includes('msg-mixed')) m.set('msg-mixed', { id: 'msg-mixed', attachments: [pdfManifest] });
      // Intentionally omit msg-voice from IndexedDB to prove live in-memory fallback works too!
      return m;
    },
    getMessages: async () => [],
  };
  mgr._getActiveChannel = () => ({
    state: {
      latestMessages: [
        { id: 'msg-voice', attachments: [voiceManifest] },
      ],
    },
  });

  const result = await mgr.queryE2eeAttachmentMessages('team', 'proj:ch1', {
    limit: 100,
    fetchAllPages: true,
    maxPages: 10,
  });

  assert.equal(queryCalls.length, 2, 'must paginate across both pages');
  assert.equal(result.attachments.length, 102);
  const filesAndVoice = result.attachments.filter(
    (a) => a.attachment_type === 'file' || a.attachment_type === 'voiceRecording',
  );
  assert.equal(filesAndVoice.length, 2, 'must surface both PDF file and WAV voice recording behind 100 images');
  assert.equal(filesAndVoice[0].file_name, 'qa_doc_01.pdf');
  assert.equal(filesAndVoice[0].attachment_type, 'file');
  assert.equal(filesAndVoice[1].file_name, 'CH1-AUDIO.wav');
  assert.equal(filesAndVoice[1].attachment_type, 'voiceRecording');
});
