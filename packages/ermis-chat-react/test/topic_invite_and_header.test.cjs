const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('ChatPage header epoch subscribes to channel_ready/sync_state and never lets stale -1 override live epoch', () => {
  const chatPagePath = path.resolve(__dirname, '../../../apps/uhm-chat/src/pages/ChatPage.tsx');
  const source = fs.readFileSync(chatPagePath, 'utf8');

  const effectStart = source.indexOf('const [activeLocalEpoch');
  const effectEnd = source.indexOf('/** Info button injected into ChannelHeader', effectStart);
  assert.ok(effectStart > 0 && effectEnd > effectStart, 'activeLocalEpoch effect must exist');
  const effectBlock = source.slice(effectStart, effectEnd);

  assert.match(effectBlock, /e2ee\.channel_ready/, 'activeLocalEpoch must subscribe to e2ee.channel_ready');
  assert.match(effectBlock, /e2ee\.sync_state/, 'activeLocalEpoch must subscribe to e2ee.sync_state');
  assert.match(effectBlock, /secureSessionScope/, 'activeLocalEpoch must resolve E2EE scope for topic/inherited channels');

  const headerStart = source.indexOf('const renderHeaderRight = useCallback');
  const headerEnd = source.indexOf('const handleRotateKey', headerStart);
  assert.ok(headerStart > 0 && headerEnd > headerStart, 'renderHeaderRight must exist');
  const headerBlock = source.slice(headerStart, headerEnd);

  assert.doesNotMatch(
    headerBlock,
    /activeLocalEpoch\?\.cid === channel\.cid \? activeLocalEpoch\.epoch :/,
    'renderHeaderRight must not let stale activeLocalEpoch (-1) override live encryptionManager.getEpoch()',
  );
});

test('useChannelListUpdates hydrates topics via queryChannels(parent_cid) and deduplicates invite_accepted refreshes', () => {
  const hookPath = path.resolve(__dirname, '../src/hooks/useChannelListUpdates.ts');
  const source = fs.readFileSync(hookPath, 'utf8');

  const fnStart = source.indexOf('const handleMemberUpdated = async');
  const fnEnd = source.indexOf('// --- channel.topic.enabled', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart, 'handleMemberUpdated must exist');
  const block = source.slice(fnStart, fnEnd);

  assert.match(
    block,
    /parent_cid:\s*eventCid/,
    'handleMemberUpdated must hydrate accepted team topics via queryChannels({ type: ["topic"], parent_cid: eventCid })',
  );
  assert.match(
    block,
    /getE2eeState/,
    'handleMemberUpdated must ensure E2EE Ready when getE2eeState(cid)?.state !== "ready", not only when !ownsE2eeGroup',
  );
});
