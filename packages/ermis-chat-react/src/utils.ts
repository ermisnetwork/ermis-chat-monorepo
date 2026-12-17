import React from 'react';
import type { Attachment, FormatMessageResponse, Channel } from '@ermis-network/ermis-chat-sdk';
import {
  parseSystemMessage,
  parseSignalMessage,
  SystemMessageTranslations,
  SignalMessageTranslations,
} from '@ermis-network/ermis-chat-sdk';
import {
  ATTACHMENT_TYPES,
  isDeletedDisplayMessage,
  isImage,
  isVideo,
  isVoiceRecordingAttachment,
} from './messageTypeUtils';

/**
 * Remove Vietnamese diacritics (accents) from a string.
 */
export function removeAccents(str: string): string {
  if (!str) return '';
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

/**
 * Format a Date or date-string to a short time string (HH:MM, 24-hour).
 * Matches Telegram's compact time display.
 */
export function formatTime(date: Date | string | undefined): string {
  if (!date) return '';
  const d = date instanceof Date ? date : new Date(date);
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/**
 * Format a date as "HH:MM, Today", "HH:MM, Yesterday", or "HH:MM, MM/DD/YYYY".
 */
export function formatReadTimestamp(date: Date | string | undefined): string {
  if (!date) return '';
  const d = date instanceof Date ? date : new Date(date);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const msgDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffMs = today.getTime() - msgDay.getTime();
  const diffDays = Math.round(diffMs / 86400000);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  if (diffDays === 0) return `${time}, Today`;
  if (diffDays === 1) return `${time}, Yesterday`;
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${time}, ${mm}/${dd}/${yyyy}`;
}

/**
 * Return a YYYY-M-D key for date comparison (used by date separators).
 */
export function getDateKey(date: Date | string | undefined): string {
  if (!date) return '';
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/**
 * Format a date into a human-friendly label (Today / Yesterday / full date).
 * When `locale` is provided, "Today" / "Yesterday" are localised via
 * `Intl.RelativeTimeFormat` and the full date uses that locale for formatting.
 */
export function formatDateLabel(date: Date | string | undefined, locale?: string): string {
  if (!date) return '';
  const d = date instanceof Date ? date : new Date(date);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const msgDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffMs = today.getTime() - msgDay.getTime();
  const diffDays = Math.round(diffMs / 86400000);

  if (diffDays === 0) {
    if (locale && typeof Intl !== 'undefined' && Intl.RelativeTimeFormat) {
      const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
      // Format -0 days → "today" / "hôm nay" etc.
      const parts = rtf.formatToParts(0, 'day');
      const label = parts.map((p) => p.value).join('');
      return label.charAt(0).toUpperCase() + label.slice(1);
    }
    return 'Today';
  }
  if (diffDays === 1) {
    if (locale && typeof Intl !== 'undefined' && Intl.RelativeTimeFormat) {
      const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
      const parts = rtf.formatToParts(-1, 'day');
      const label = parts.map((p) => p.value).join('');
      return label.charAt(0).toUpperCase() + label.slice(1);
    }
    return 'Yesterday';
  }
  return d.toLocaleDateString(locale || undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

/**
 * Get the user id from a message, checking multiple possible sources.
 */
export function getMessageUserId(message: FormatMessageResponse): string {
  return message.user?.id || message.user_id || '';
}

export function getUserDisplayName(user: any, fallbackId?: string, ...fallbackUsers: any[]): string {
  const users = [user, ...fallbackUsers].filter(Boolean);
  const id =
    fallbackId ||
    users.find((candidate) => typeof candidate?.id === 'string' && candidate.id)?.id ||
    users.find((candidate) => typeof candidate?.user_id === 'string' && candidate.user_id)?.user_id ||
    '';

  const pick = (fields: string[], skipId: boolean) => {
    for (const candidate of users) {
      for (const field of fields) {
        const value = typeof candidate?.[field] === 'string' ? candidate[field].trim() : '';
        if (!value) continue;
        if (skipId && value === id) continue;
        return value;
      }
    }
    return '';
  };

  return pick(['display_name', 'name'], true) || pick(['email'], false) || pick(['phone'], false) || id;
}

/**
 * Replace @user_id with @UserName for plain text previews.
 * Returns the formatted string.
 */
export function replaceMentionsForPreview(
  text: string,
  message: FormatMessageResponse | { mentioned_users?: any[]; mentioned_all?: boolean },
  userMap: Record<string, string>,
  renderWrapper?: (userId: string, name: string) => string,
): string {
  const mentionedUsers: any[] = (message as any).mentioned_users ?? [];
  const mentionedAll: boolean = (message as any).mentioned_all ?? false;

  // If no mentions, nothing to replace
  if (mentionedUsers.length === 0 && !mentionedAll) {
    return text;
  }

  const replacements: { pattern: string; label: string }[] = [];

  for (const userItem of mentionedUsers) {
    if (!userItem) continue;
    const userId = typeof userItem === 'string' ? userItem : userItem.id;
    if (!userId) continue;
    const itemObjName = typeof userItem === 'object' ? userItem.name : undefined;
    const name = userMap[userId] ?? itemObjName ?? userId;
    replacements.push({
      pattern: `@${userId}`,
      label: renderWrapper ? renderWrapper(userId, name) : `@${name}`,
    });
  }

  if (mentionedAll) {
    replacements.push({
      pattern: '@all',
      label: renderWrapper ? renderWrapper('__all__', 'all') : '@all',
    });
  }

  if (replacements.length === 0) return text;

  // Escape special regex characters in the patterns
  const escaped = replacements.map((r) => r.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escaped.join('|')})`, 'g');

  // Map pattern back to label for quick lookup
  const patternToLabel = new Map(replacements.map((r) => [r.pattern, r.label]));

  return text.replace(regex, (match) => patternToLabel.get(match) || match);
}

/**
 * Common helper to build a dictionary of User ID -> Display Name
 * from the channel state, used for rendering Mentions and System logs.
 */
export function buildUserMap(channelState: any, extraUsers?: Record<string, any>): Record<string, string> {
  const map: Record<string, string> = {};
  const setDisplayName = (id: string, name?: string) => {
    if (!id || !name) return;
    const current = map[id];
    if (current && current !== id) return;
    map[id] = name;
  };

  // 1. Fallback: Global user cache from client state
  if (extraUsers && typeof extraUsers === 'object') {
    for (const [id, user] of Object.entries<any>(extraUsers)) {
      setDisplayName(id, getUserDisplayName(user, id));
    }
  }

  // 2. Current members
  const members = channelState?.members || channelState?.data?.members || channelState?.channel?.members;
  if (members && typeof members === 'object') {
    if (Array.isArray(members)) {
      for (const member of members) {
        const id = member?.user?.id || member?.user_id || member?.id;
        if (id) {
          const name = getUserDisplayName(member?.user || member, id);
          setDisplayName(id, name);
        }
      }
    } else {
      for (const [id, member] of Object.entries<any>(members)) {
        const resolvedId = member?.user?.id || member?.user_id || id;
        const name = getUserDisplayName(member?.user || member, resolvedId);
        setDisplayName(resolvedId, name);
      }
    }
  }

  // 3. Fallback: scan latest messages
  const messages = channelState?.latestMessages;
  if (Array.isArray(messages)) {
    messages.forEach((msg: any) => {
      const u = msg.user;
      setDisplayName(u?.id || msg.user_id, getUserDisplayName(u, u?.id || msg.user_id));
    });
  }

  // 4. Fallback: check watchers
  const watchers = channelState?.watchers;
  if (watchers && typeof watchers === 'object') {
    if (Array.isArray(watchers)) {
      for (const watcher of watchers) {
        const id = watcher?.id || watcher?.user_id;
        if (id) {
          setDisplayName(id, getUserDisplayName(watcher, id));
        }
      }
    } else {
      for (const [id, user] of Object.entries<any>(watchers)) {
        setDisplayName(id, getUserDisplayName(user, id));
      }
    }
  }

  return map;
}

/**
 * Move caret to the very end of a contenteditable element.
 */
export function moveCaretToEnd(el: HTMLElement) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

/**
 * Move caret immediately after a specific DOM node.
 */
export function moveCaretAfterNode(node: Node) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.setStartAfter(node);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

/**
 * Checks if a given attachment represents user-managed media (e.g., photo, video, text file, voice)
 * as opposed to backend-injected automated system cards (like linkPreviews or slash commands).
 */
export function isUserManagedAttachment(attachment: Attachment): boolean {
  const type = attachment.type || 'file';
  return ['image', 'video', 'file', 'voiceRecording'].includes(type);
}

/**
 * Lightweight in-memory image preloader.
 */
const preloadedUrls = new Set<string>();
const MAX_CACHE_SIZE = 500;

export function preloadImage(url: string): void {
  if (!url || preloadedUrls.has(url)) return;

  if (preloadedUrls.size >= MAX_CACHE_SIZE) {
    const first = preloadedUrls.values().next().value;
    if (first) preloadedUrls.delete(first);
  }

  const img = new Image();
  img.src = url;
  preloadedUrls.add(url);
}

export function isImagePreloaded(url: string): boolean {
  return preloadedUrls.has(url);
}

/**
 * Format bytes into a human-readable file size (e.g. "1.2 MB").
 */
export function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

/**
 * Format a date string into a relative label:
 * "Today", "Yesterday", "Xd ago", or "Mon DD" / "Mon DD, YYYY".
 */
export function formatRelativeDate(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;

  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
  });
}

/**
 * Get a cleaned display name from a raw file_name.
 * Strips UUID-heavy prefixes that the API sometimes prepends.
 */
export function getDisplayName(fileName: string): string {
  const parts = fileName.split('-');
  if (parts.length > 5) {
    const ext = fileName.split('.').pop() || '';
    return `file.${ext}`;
  }
  return fileName;
}

/**
 * Extract the hostname from a URL string. Returns the original string on error.
 */
export function extractDomain(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/**
 * Get a human-readable preview string for the last message,
 * handling regular, system, and signal message types.
 */
export function getLastMessagePreview(
  channel: Channel,
  myUserId?: string,
  options?: {
    deletedMessageLabel?: React.ReactNode;
    stickerMessageLabel?: React.ReactNode;
    photoMessageLabel?: React.ReactNode;
    videoMessageLabel?: React.ReactNode;
    voiceRecordingMessageLabel?: React.ReactNode;
    fileMessageLabel?: React.ReactNode;
    encryptedMessageLabel?: React.ReactNode;
    encryptedMessageUnavailableLabel?: React.ReactNode;
    systemMessageTranslations?: SystemMessageTranslations;
    signalMessageTranslations?: SignalMessageTranslations;
  },
): { text: React.ReactNode; user: string; timestamp?: string | Date } {
  // Walk backwards through latestMessages to find the first non-deleted message.
  // This prevents the channel list from "jumping" when a message is deleted
  // for everyone, because the preview falls back to the previous real message
  // instead of flashing "This message was deleted".
  const messages = channel.state?.latestMessages;
  if (!messages || messages.length === 0) return {
    text: '',
    user: '',
  };

  const isPendingRawEncrypted = (msg: any) => {
    if (!msg || isDeletedDisplayMessage(msg)) return false;
    const type = msg.type || 'regular';
    if (type === 'system' || type === 'signal' || type === 'sticker' || msg.sticker_url) return false;
    const isEncryptedMsg =
      msg.content_type === 'mls' || (Boolean(msg.mls_ciphertext) && msg.content_type !== 'standard');
    if (!isEncryptedMsg) return false;
    if (msg.e2ee_status === 'unavailable' || msg.e2ee_status === 'failed') return false;
    const hasText = typeof msg.text === 'string' && msg.text.length > 0;
    const hasAttachments = Array.isArray(msg.attachments) && msg.attachments.length > 0;
    return !hasText && !hasAttachments;
  };

  const client = (channel as any).getClient?.() || (channel as any).client;
  const isBlockedMessage = (msg: any) => {
    if (!msg || channel.type === 'messaging' || msg.type === 'system') return false;
    const senderId = msg.user?.id || msg.user_id;
    return Boolean(senderId && typeof client?.isUserBlocked === 'function' && client.isUserBlocked(senderId));
  };

  let lastMsg: (typeof messages)[number] | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (!isBlockedMessage(messages[i]) && !isDeletedDisplayMessage(messages[i]) && !isPendingRawEncrypted(messages[i])) {
      lastMsg = messages[i];
      break;
    }
  }
  // Option A: If every non-deleted message in latestMessages is a pending undecrypted
  // ciphertext (no prior decrypted, system, or terminal-unavailable message exists),
  // suppress the transient "Encrypted message" preview in the sidebar while preserving timestamp.
  if (!lastMsg) {
    let latestNonDeleted: (typeof messages)[number] | undefined;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (!isBlockedMessage(messages[i]) && !isDeletedDisplayMessage(messages[i])) {
        latestNonDeleted = messages[i];
        break;
      }
    }
    if (!latestNonDeleted) {
      let latestVisible: (typeof messages)[number] | undefined;
      for (let i = messages.length - 1; i >= 0; i--) {
        if (!isBlockedMessage(messages[i])) {
          latestVisible = messages[i];
          break;
        }
      }
      if (!latestVisible) {
        return { text: '', user: '' };
      }
      lastMsg = latestVisible;
    } else if (isPendingRawEncrypted(latestNonDeleted)) {
      return { text: '', user: '', timestamp: latestNonDeleted.created_at };
    } else {
      lastMsg = latestNonDeleted;
    }
  }

  const timestamp = lastMsg.created_at;

  const msgType = lastMsg.type || 'regular';
  const isDeleted = isDeletedDisplayMessage(lastMsg);
  const rawText = lastMsg.text ?? '';
  const isEncrypted = lastMsg.content_type === 'mls' || Boolean((lastMsg as any).mls_ciphertext);

  const userMap = buildUserMap(channel.state, client?.state?.users);

  if (isDeleted) {
    return { text: options?.deletedMessageLabel || 'This message was deleted', user: '', timestamp };
  }

  if (msgType === 'system') {
    return { text: parseSystemMessage(rawText, userMap, options?.systemMessageTranslations), user: '', timestamp };
  }

  if (msgType === 'signal') {
    const result = parseSignalMessage(rawText, myUserId || '', options?.signalMessageTranslations);
    return { text: result?.text || rawText, user: '', timestamp };
  }

  const userId = lastMsg.user_id || lastMsg.user?.id || '';
  const currentUser = userId && userId === myUserId ? client?.user : undefined;
  const senderName = getUserDisplayName(lastMsg.user, userId, currentUser, client?.state?.users?.[userId], {
    id: userId,
    name: userId && userMap[userId],
  });

  // Display 'Sticker' if message is a sticker
  const isSticker = msgType === 'sticker' || (lastMsg as any).sticker_url;
  if (isSticker) {
    return { text: options?.stickerMessageLabel || 'Sticker', user: senderName, timestamp };
  }

  // Regular / other
  let displayText: React.ReactNode = rawText;
  if (!displayText && lastMsg.attachments && lastMsg.attachments.length > 0) {
    const att = lastMsg.attachments[0];
    const type = isImage(att)
      ? ATTACHMENT_TYPES.IMAGE
      : isVideo(att)
        ? ATTACHMENT_TYPES.VIDEO
        : isVoiceRecordingAttachment(att)
          ? ATTACHMENT_TYPES.VOICE_RECORDING
          : ATTACHMENT_TYPES.FILE;
    switch (type) {
      case ATTACHMENT_TYPES.IMAGE:
        displayText = options?.photoMessageLabel || '📷 Photo';
        break;
      case ATTACHMENT_TYPES.VIDEO:
        displayText = options?.videoMessageLabel || '🎬 Video';
        break;
      case ATTACHMENT_TYPES.VOICE_RECORDING:
        displayText = options?.voiceRecordingMessageLabel || '🎤 Voice message';
        break;
      default:
        displayText = options?.fileMessageLabel || '📎 File';
        break;
    }
    if (lastMsg.attachments.length > 1) {
      if (typeof displayText === 'string') {
        displayText += ` +${lastMsg.attachments.length - 1}`;
      } else {
        const extraText = ` +${lastMsg.attachments.length - 1}`;
        displayText = React.createElement(React.Fragment, null, displayText, extraText);
      }
    }
  }
  if (!displayText && isEncrypted) {
    const e2eeStatus = (lastMsg as any).e2ee_status;
    if (e2eeStatus === 'failed' || e2eeStatus === 'unavailable') {
      displayText = options?.encryptedMessageUnavailableLabel || 'Encrypted message unavailable';
    } else {
      return { text: '', user: '', timestamp };
    }
  }

  // Format mentions if necessary
  const lastMsgRecord = lastMsg as any;
  const mentionedUsers = lastMsgRecord.mentioned_users as string[] | undefined;
  const mentionedAll = lastMsgRecord.mentioned_all as boolean | undefined;

  if (typeof displayText === 'string' && displayText && (mentionedAll || (mentionedUsers && mentionedUsers.length > 0))) {
    displayText = replaceMentionsForPreview(displayText, lastMsg as any, userMap);
  }

  return {
    text: displayText,
    user: senderName,
    timestamp,
  };
}

/**
 * Count the number of words in a string.
 * A word is defined as a non-empty sequence of characters separated by whitespace.
 */
export function countWords(str: string): number {
  if (!str) return 0;
  return str.trim().split(/\s+/).filter(Boolean).length;
}
