export type MessageExpandStage = 0 | 1 | 2;

export const MESSAGE_COLLAPSE_STAGE_0_MAX_LINES = 12;
export const MESSAGE_COLLAPSE_STAGE_0_MAX_CHARS = 600;
export const MESSAGE_COLLAPSE_STAGE_1_MAX_LINES = 48;
export const MESSAGE_COLLAPSE_STAGE_1_MAX_CHARS = 2500;

export interface MessageCollapseLimits {
  maxLines: number;
  maxChars: number;
}

export interface TruncatedMessageResult {
  /** Sliced text with trailing ellipsis (`…`) when truncated (legacy/plain helper). */
  text: string;
  /** Sliced text WITHOUT trailing ellipsis, for rendering inline `... See more` cleanly. */
  slicedText: string;
  truncatedByText: boolean;
  maxLines: number | null;
}

export interface CollapseControlsState {
  showSeeMore: boolean;
  showShowLess: boolean;
  nextStageOnSeeMore: MessageExpandStage;
}

export function getCollapseStageLimits(stage: MessageExpandStage): MessageCollapseLimits | null {
  if (stage === 0) {
    return {
      maxLines: MESSAGE_COLLAPSE_STAGE_0_MAX_LINES,
      maxChars: MESSAGE_COLLAPSE_STAGE_0_MAX_CHARS,
    };
  }
  if (stage === 1) {
    return {
      maxLines: MESSAGE_COLLAPSE_STAGE_1_MAX_LINES,
      maxChars: MESSAGE_COLLAPSE_STAGE_1_MAX_CHARS,
    };
  }
  return null;
}

export function countUnicodeChars(text: string): number {
  let count = 0;
  for (const _ of text) {
    count++;
  }
  return count;
}

export function countHardLines(text: string): number {
  if (!text) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      lines++;
    }
  }
  return lines;
}

/**
 * Slices text safely by exact Unicode scalar count without ever splitting a UTF-16 surrogate pair.
 */
export function sliceUnicodeChars(text: string, maxChars: number, backoffWordBoundary = true): string {
  if (!text || maxChars <= 0) return '';
  let charCount = 0;
  let cutUtf16Index = -1;
  for (let i = 0; i < text.length; ) {
    const codePoint = text.codePointAt(i)!;
    const step = codePoint > 0xffff ? 2 : 1;
    if (charCount >= maxChars) {
      cutUtf16Index = i;
      break;
    }
    charCount++;
    i += step;
  }
  if (cutUtf16Index === -1) return text;

  let finalCut = cutUtf16Index;
  if (backoffWordBoundary && cutUtf16Index > 0) {
    const minCut = Math.max(0, cutUtf16Index - 40);
    for (let j = cutUtf16Index; j > minCut; j--) {
      const ch = text.charCodeAt(j - 1);
      if (ch === 32 || ch === 10 || ch === 9) {
        finalCut = j - 1;
        break;
      }
    }
  }

  return text.slice(0, finalCut).replace(/[ \t\n]+$/, '');
}

/**
 * Truncates message text for the given progressive expand stage without ever splitting
 * a UTF-16 surrogate pair. Enforces both hard newline count (`maxLines`) and Unicode
 * scalar count (`maxChars`). Never mutates the original message model.
 */
export function truncateMessageForStage(
  rawText: string,
  stage: MessageExpandStage,
): TruncatedMessageResult {
  const limits = getCollapseStageLimits(stage);
  if (!limits || !rawText) {
    return { text: rawText, slicedText: rawText, truncatedByText: false, maxLines: null };
  }

  let charCount = 0;
  let lineCount = 1;
  let cutUtf16Index = -1;
  let cutByChars = false;

  for (let i = 0; i < rawText.length; ) {
    const codePoint = rawText.codePointAt(i)!;
    const step = codePoint > 0xffff ? 2 : 1;

    if (codePoint === 10) {
      if (lineCount >= limits.maxLines) {
        cutUtf16Index = i;
        break;
      }
      lineCount++;
    }

    if (charCount >= limits.maxChars) {
      cutUtf16Index = i;
      cutByChars = true;
      break;
    }

    charCount++;
    i += step;
  }

  if (cutUtf16Index === -1) {
    return { text: rawText, slicedText: rawText, truncatedByText: false, maxLines: limits.maxLines };
  }

  let finalCut = cutUtf16Index;
  if (cutByChars && cutUtf16Index > 0) {
    const minCut = Math.max(0, cutUtf16Index - 40);
    for (let j = cutUtf16Index; j > minCut; j--) {
      const ch = rawText.charCodeAt(j - 1);
      if (ch === 32 || ch === 10 || ch === 9) {
        finalCut = j - 1;
        break;
      }
    }
  }

  const sliced = rawText.slice(0, finalCut).replace(/[ \t]+$/, '');
  return {
    text: `${sliced}…`,
    slicedText: sliced,
    truncatedByText: true,
    maxLines: limits.maxLines,
  };
}

/**
 * Computes which action buttons ("See more" / "Show less") should be visible
 * for the current stage and overflow status.
 */
export function resolveCollapseControls(
  stage: MessageExpandStage,
  isOverflowingCurrentStage: boolean,
): CollapseControlsState {
  if (stage === 0) {
    return {
      showSeeMore: isOverflowingCurrentStage,
      showShowLess: false,
      nextStageOnSeeMore: 1,
    };
  }
  if (stage === 1) {
    return {
      showSeeMore: isOverflowingCurrentStage,
      showShowLess: true,
      nextStageOnSeeMore: 2,
    };
  }
  return {
    showSeeMore: false,
    showShowLess: true,
    nextStageOnSeeMore: 2,
  };
}
