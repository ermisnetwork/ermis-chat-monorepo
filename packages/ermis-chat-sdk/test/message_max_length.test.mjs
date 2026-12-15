import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  Channel,
  DEFAULT_MAX_MESSAGE_LENGTH,
  resolveMaxMessageLength,
  countMessageCharacters,
} = require('../dist/index.cjs');

test('DEFAULT_MAX_MESSAGE_LENGTH is 10000 and resolveMaxMessageLength falls back safely', () => {
  assert.equal(DEFAULT_MAX_MESSAGE_LENGTH, 10000);
  assert.equal(resolveMaxMessageLength(undefined), 10000);
  assert.equal(resolveMaxMessageLength(0), 10000);
  assert.equal(resolveMaxMessageLength(-10), 10000);
  assert.equal(resolveMaxMessageLength(NaN), 10000);
  assert.equal(resolveMaxMessageLength(12000), 12000);
  assert.equal(resolveMaxMessageLength(10000.9), 10000);
});

test('countMessageCharacters matches Rust Unicode scalar count (including surrogate pair emojis)', () => {
  assert.equal(countMessageCharacters(''), 0);
  assert.equal(countMessageCharacters(null), 0);
  assert.equal(countMessageCharacters('a'.repeat(5000)), 5000);
  assert.equal(countMessageCharacters('a'.repeat(10000)), 10000);
  assert.equal(countMessageCharacters('a'.repeat(10001)), 10001);
  // Surrogate pair emoji: UTF-16 .length is 2, Unicode scalar count is 1.
  const emoji10k = '😀'.repeat(10000);
  assert.equal(emoji10k.length, 20000);
  assert.equal(countMessageCharacters(emoji10k), 10000);
  assert.equal(countMessageCharacters(emoji10k + '😀'), 10001);
});

test('Channel.getMaxMessageLength defaults to 10000 and honors client options override', () => {
  const defaultCh = new Channel({ options: {} }, 'messaging', 'proj:dm-1', {});
  assert.equal(defaultCh.getMaxMessageLength(), 10000);

  const customCh = new Channel({ options: { maxMessageLength: 15000 } }, 'team', 'proj:team-1', {});
  assert.equal(customCh.getMaxMessageLength(), 15000);
});
