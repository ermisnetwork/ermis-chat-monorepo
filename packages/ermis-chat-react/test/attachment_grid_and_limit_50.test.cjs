global.Image = class FixtureImage {
  set src(_value) {}
};

const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const {
  AttachmentList,
  MAX_MEDIA_GRID_TILES,
  evaluateAttachmentSelection,
  partitionMessageAttachments,
  buildMediaGridModel,
  shouldRefreshChannelInfoAttachmentsForEvent,
} = require('../dist/index.cjs');

function makeStandardImages(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `img-${i + 1}`,
    type: 'image',
    image_url: `https://cdn.example.test/img-${i + 1}.jpg`,
    file_name: `img-${i + 1}.jpg`,
  }));
}

function makeE2eeManifest(index, kind = 'image') {
  const isVideo = kind === 'video';
  const isFile = kind === 'file';
  const mimeType = isFile ? 'application/pdf' : isVideo ? 'video/mp4' : 'image/jpeg';
  const name = isFile ? `doc-${index}.pdf` : isVideo ? `clip-${index}.mp4` : `photo-${index}.jpg`;
  return {
    version: 1,
    attachment_id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    assets: [
      {
        kind: 'original',
        asset_id: `orig-${index}`,
        cipher_sha256: 'a'.repeat(64),
        cipher_size: 1024,
        plaintext_size: 1000,
        content_key_b64: 'b'.repeat(44),
        nonce_prefix_b64: 'c'.repeat(16),
        display: { name, mime_type: mimeType, attachment_type: kind, size: 1000 },
      },
      ...(isFile
        ? []
        : [
            {
              kind: 'preview',
              asset_id: `prev-${index}`,
              cipher_sha256: 'd'.repeat(64),
              cipher_size: 256,
              plaintext_size: 200,
              content_key_b64: 'e'.repeat(44),
              nonce_prefix_b64: 'f'.repeat(16),
              display: { name: `thumb-${name}`, mime_type: 'image/jpeg', size: 200 },
            },
          ]),
    ],
  };
}

test('evaluateAttachmentSelection enforces cumulative 50 cap across multi-pick/drop/paste without truncation', () => {
  assert.deepEqual(evaluateAttachmentSelection(0, 20), {
    accepted: true,
    attemptedTotal: 20,
    currentCount: 0,
    incomingCount: 20,
    limit: 50,
    remaining: 50,
  });
  assert.equal(evaluateAttachmentSelection(20, 20).accepted, true);
  assert.equal(evaluateAttachmentSelection(40, 10).accepted, true);
  assert.equal(evaluateAttachmentSelection(50, 0).remaining, 0);

  const blocked51 = evaluateAttachmentSelection(50, 1);
  assert.equal(blocked51.accepted, false);
  assert.equal(blocked51.attemptedTotal, 51);
  assert.equal(blocked51.limit, 50);

  const blockedBatch = evaluateAttachmentSelection(45, 6);
  assert.equal(blockedBatch.accepted, false);
  assert.equal(blockedBatch.currentCount, 45);
  assert.equal(blockedBatch.attemptedTotal, 51);
  assert.equal(blockedBatch.remaining, 5);
});

test('standard media grid caps visible timeline thumbnails at 9 with exact +N overlays (1, 9, 10, 21, 50)', () => {
  assert.equal(MAX_MEDIA_GRID_TILES, 9);

  const cases = [
    { count: 1, expectedVisible: 1, expectedOverlay: null, gridClass: 'ermis-attachment-grid--count-1' },
    { count: 9, expectedVisible: 9, expectedOverlay: null, gridClass: 'ermis-attachment-grid--count-9' },
    { count: 10, expectedVisible: 9, expectedOverlay: '+1', gridClass: 'ermis-attachment-grid--count-9' },
    { count: 21, expectedVisible: 9, expectedOverlay: '+12', gridClass: 'ermis-attachment-grid--count-9' },
    { count: 50, expectedVisible: 9, expectedOverlay: '+41', gridClass: 'ermis-attachment-grid--count-9' },
  ];

  for (const c of cases) {
    const attachments = makeStandardImages(c.count);
    const html = renderToStaticMarkup(React.createElement(AttachmentList, { attachments }));
    assert.ok(html.includes(c.gridClass), `count=${c.count} should include ${c.gridClass}`);
    assert.ok(html.includes(`data-media-total="${c.count}"`));
    assert.ok(html.includes(`data-media-visible="${c.expectedVisible}"`));

    const renderedImages = html.match(/ermis-attachment--image/g) || [];
    assert.equal(renderedImages.length, c.expectedVisible, `count=${c.count} must mount <=9 timeline thumbnails`);

    if (c.expectedOverlay) {
      assert.ok(html.includes(`>${c.expectedOverlay}<`), `count=${c.count} must show ${c.expectedOverlay}`);
      assert.ok(!html.includes(`img-${c.count}.jpg`), `count=${c.count} must lazy-load item #${c.count} only in lightbox`);
    } else {
      assert.ok(!html.includes('ermis-attachment-grid__more-overlay'), `count=${c.count} must not show +N overlay`);
    }
  }
});

test('E2EE 50 media manifests + 2 PDF files render 9-tile +41 grid and keep PDF files separate', () => {
  const attachments = [
    ...Array.from({ length: 48 }, (_, i) => makeE2eeManifest(i + 1, 'image')),
    makeE2eeManifest(49, 'video'),
    makeE2eeManifest(50, 'image'),
    makeE2eeManifest(51, 'file'),
    makeE2eeManifest(52, 'file'),
  ];

  const partitioned = partitionMessageAttachments(attachments);
  assert.equal(partitioned.media.length, 50);
  assert.equal(partitioned.media[48].mediaType, 'video');
  assert.equal(partitioned.e2eeOther.length, 2);

  const model = buildMediaGridModel(partitioned.media);
  assert.equal(model.visibleItems.length, 9);
  assert.equal(model.totalCount, 50);
  assert.equal(model.overflowCount, 41);

  // Render without ChatProvider to verify SSR/standalone safety and exact tile/file separation
  const html = renderToStaticMarkup(
    React.createElement(AttachmentList, {
      attachments: [
        ...Array.from({ length: 50 }, (_, i) => makeE2eeManifest(i + 1, i === 8 ? 'video' : 'image')),
        { type: 'file', file_name: 'report.pdf', asset_url: 'https://cdn.example.test/report.pdf', file_size: 2048 },
      ],
    }),
  );

  assert.ok(html.includes('data-media-total="50"'));
  assert.ok(html.includes('data-media-visible="9"'));
  assert.ok(html.includes('>+41<'), 'overlay +N must count only 50 media items (50-9=+41), excluding PDF');
  assert.ok(html.includes('report.pdf'), 'document file must render separately below media grid');
  const tileButtons = html.match(/ermis-e2ee-attachment-placeholder/g) || [];
  assert.equal(tileButtons.length, 9, 'timeline must mount at most 9 E2EE media tiles');
});

test('Channel Info Media tab ignores in-flight uploading/encrypting/failed events and refreshes on committed or deleted events', () => {
  assert.equal(
    shouldRefreshChannelInfoAttachmentsForEvent({
      type: 'message.new',
      message: { status: 'sending', attachments: [{ type: 'image', upload_status: 'uploading' }] },
    }),
    false,
  );
  assert.equal(
    shouldRefreshChannelInfoAttachmentsForEvent({
      type: 'message.updated',
      message: { status: 'sending', attachments: [{ type: 'image', upload_status: 'encrypting' }] },
    }),
    false,
  );
  assert.equal(
    shouldRefreshChannelInfoAttachmentsForEvent({
      type: 'message.updated',
      message: { status: 'received', attachments: [{ type: 'image', upload_status: 'uploading' }] },
    }),
    false,
  );
  assert.equal(
    shouldRefreshChannelInfoAttachmentsForEvent({
      type: 'message.updated',
      message: { status: 'failed', attachments: [{ type: 'image', upload_status: 'failed' }] },
    }),
    false,
  );
  assert.equal(
    shouldRefreshChannelInfoAttachmentsForEvent({
      type: 'message.updated',
      message: { status: 'received', attachments: [{ type: 'image', image_url: 'https://cdn.example.test/1.jpg' }] },
    }),
    true,
  );
  assert.equal(
    shouldRefreshChannelInfoAttachmentsForEvent({
      type: 'message.new',
      message: { status: 'received', attachments: [{ type: 'image', upload_status: 'sent' }] },
    }),
    true,
  );
  assert.equal(
    shouldRefreshChannelInfoAttachmentsForEvent({
      type: 'message.deleted',
      message: { id: 'm1' },
    }),
    true,
  );
});

test('isAudioAttachmentItem detects voice recordings, audio MIME types, and audio extensions', () => {
  const { isAudioAttachmentItem } = require('../dist/index.cjs');
  assert.equal(typeof isAudioAttachmentItem, 'function');
  assert.equal(
    isAudioAttachmentItem({ attachment_type: 'voiceRecording', content_type: 'application/octet-stream', file_name: 'clip' }),
    true,
  );
  assert.equal(
    isAudioAttachmentItem({ attachment_type: 'file', content_type: 'audio/wav', file_name: 'CH1-R3B-1073-AUDIO-W2.wav' }),
    true,
  );
  assert.equal(
    isAudioAttachmentItem({ attachment_type: 'file', content_type: '', file_name: 'file.aac' }),
    true,
  );
  assert.equal(
    isAudioAttachmentItem({ attachment_type: 'file', content_type: 'application/pdf', file_name: 'qa_doc_01.pdf' }),
    false,
  );
  assert.equal(
    isAudioAttachmentItem({ attachment_type: 'file', content_type: 'text/plain', file_name: 'notes.txt' }),
    false,
  );
});
