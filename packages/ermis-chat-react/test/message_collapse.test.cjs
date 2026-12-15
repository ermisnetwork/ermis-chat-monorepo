const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MESSAGE_COLLAPSE_STAGE_0_MAX_LINES,
  MESSAGE_COLLAPSE_STAGE_0_MAX_CHARS,
  MESSAGE_COLLAPSE_STAGE_1_MAX_LINES,
  MESSAGE_COLLAPSE_STAGE_1_MAX_CHARS,
  countUnicodeChars,
  countHardLines,
  truncateMessageForStage,
  resolveCollapseControls,
} = require('../dist/index.cjs');

test('constants match approved Option 2 progressive collapse thresholds (12/600 -> 48/2500 -> full)', () => {
  assert.equal(MESSAGE_COLLAPSE_STAGE_0_MAX_LINES, 12);
  assert.equal(MESSAGE_COLLAPSE_STAGE_0_MAX_CHARS, 600);
  assert.equal(MESSAGE_COLLAPSE_STAGE_1_MAX_LINES, 48);
  assert.equal(MESSAGE_COLLAPSE_STAGE_1_MAX_CHARS, 2500);
});

test('short messages (<= 12 lines and <= 600 chars) are not truncated at stage 0', () => {
  const exact12Lines = Array.from({ length: 12 }, (_, i) => `Line ${i + 1}`).join('\n');
  const resLines = truncateMessageForStage(exact12Lines, 0);
  assert.equal(resLines.truncatedByText, false);
  assert.equal(resLines.text, exact12Lines);
  assert.equal(resLines.maxLines, 12);

  const exact600Chars = 'a'.repeat(600);
  const resChars = truncateMessageForStage(exact600Chars, 0);
  assert.equal(resChars.truncatedByText, false);
  assert.equal(resChars.text, exact600Chars);

  const controls = resolveCollapseControls(0, false);
  assert.deepEqual(controls, { showSeeMore: false, showShowLess: false, nextStageOnSeeMore: 1 });
});

test('13 hard lines or 601 chars triggers stage 0 truncation cleanly', () => {
  const lines13 = Array.from({ length: 13 }, (_, i) => `Line ${i + 1}`).join('\n');
  assert.equal(countHardLines(lines13), 13);
  const res13 = truncateMessageForStage(lines13, 0);
  assert.equal(res13.truncatedByText, true);
  assert.equal(countHardLines(res13.text), 12);
  assert.ok(res13.text.endsWith('…'));

  const chars601 = 'x'.repeat(601);
  const res601 = truncateMessageForStage(chars601, 0);
  assert.equal(res601.truncatedByText, true);
  assert.equal(countUnicodeChars(res601.text), 601); // 600 chars + ellipsis
  assert.ok(res601.text.endsWith('…'));
});

test('Unicode surrogate safety: emoji messages count by scalar and never produce broken UTF-16 surrogates', () => {
  const emoji600 = '😀'.repeat(600);
  assert.equal(emoji600.length, 1200);
  assert.equal(countUnicodeChars(emoji600), 600);
  assert.equal(truncateMessageForStage(emoji600, 0).truncatedByText, false);

  const emoji601 = '😀'.repeat(601);
  const res = truncateMessageForStage(emoji601, 0);
  assert.equal(res.truncatedByText, true);
  assert.equal(res.text, `${'😀'.repeat(600)}…`);
  // Verify no lone surrogate code units
  for (let i = 0; i < res.text.length; i++) {
    const code = res.text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = res.text.charCodeAt(i + 1);
      assert.ok(next >= 0xdc00 && next <= 0xdfff, 'High surrogate must be paired');
      i++;
    } else {
      assert.ok(!(code >= 0xdc00 && code <= 0xdfff), 'No orphan low surrogate');
    }
  }
});

test('medium message (1400 chars / 25 lines) fits completely in Stage 1 without a redundant second See more', () => {
  const med = Array.from({ length: 25 }, (_, i) => `Row ${i + 1}: ${'m'.repeat(45)}`).join('\n');
  const s0 = truncateMessageForStage(med, 0);
  assert.equal(s0.truncatedByText, true);
  assert.deepEqual(resolveCollapseControls(0, true), {
    showSeeMore: true,
    showShowLess: false,
    nextStageOnSeeMore: 1,
  });

  const s1 = truncateMessageForStage(med, 1);
  assert.equal(s1.truncatedByText, false);
  assert.equal(s1.text, med);
  assert.deepEqual(resolveCollapseControls(1, false), {
    showSeeMore: false,
    showShowLess: true,
    nextStageOnSeeMore: 2,
  });
});

test('10,000-char message progresses cleanly Stage 0 (600) -> Stage 1 (2500) -> Stage 2 (Full) with Show less', () => {
  const tenK = 'z'.repeat(10000);
  const s0 = truncateMessageForStage(tenK, 0);
  assert.equal(s0.truncatedByText, true);
  assert.equal(countUnicodeChars(s0.text), 601);
  assert.deepEqual(resolveCollapseControls(0, true), {
    showSeeMore: true,
    showShowLess: false,
    nextStageOnSeeMore: 1,
  });

  const s1 = truncateMessageForStage(tenK, 1);
  assert.equal(s1.truncatedByText, true);
  assert.equal(countUnicodeChars(s1.text), 2501);
  assert.deepEqual(resolveCollapseControls(1, true), {
    showSeeMore: true,
    showShowLess: true,
    nextStageOnSeeMore: 2,
  });

  const s2 = truncateMessageForStage(tenK, 2);
  assert.equal(s2.truncatedByText, false);
  assert.equal(s2.maxLines, null);
  assert.equal(s2.text.length, 10000);
  assert.deepEqual(resolveCollapseControls(2, false), {
    showSeeMore: false,
    showShowLess: true,
    nextStageOnSeeMore: 2,
  });
});

test('word boundary backoff avoids splitting a word or URL when truncating by char limit', () => {
  const prefix = 'word '.repeat(118); // 590 chars
  const text = `${prefix}https://example.com/very-long-url-segment-here`;
  const res = truncateMessageForStage(text, 0);
  assert.equal(res.truncatedByText, true);
  assert.ok(!res.text.includes('https://example.com/very'));
  assert.ok(res.text.endsWith('word…'));
});
