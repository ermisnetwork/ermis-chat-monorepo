import FormData from 'form-data';
import { ExtendableGenerics, DefaultGenerics, MessageResponse, FormatMessageResponse, ForwardMessage } from './types';
import { AxiosRequestConfig } from 'axios';
import { ErmisChat } from './client';
import { sdkLog } from './logger';

/**
 * logChatPromiseExecution - utility function for logging the execution of a promise..
 *  use this when you want to run the promise and handle errors by logging a warning
 *
 * @param {Promise<T>} promise The promise you want to run and log
 * @param {string} name    A descriptive name of what the promise does for log output
 *
 */
export function logChatPromiseExecution<T>(promise: Promise<T>, name: string) {
  promise.then().catch((error) => {
    sdkLog('warn', `failed to do ${name}, ran into error: `, error);
  });
}

export const sleep = (m: number): Promise<void> => new Promise((r) => setTimeout(r, m));

export function isFunction<T>(value: Function | T): value is Function {
  return (
    value &&
    (Object.prototype.toString.call(value) === '[object Function]' ||
      'function' === typeof value ||
      value instanceof Function)
  );
}

export const chatCodes = {
  TOKEN_EXPIRED: 40,
  WS_TOKEN_EXPIRED: 4001,
  WS_CLOSED_SUCCESS: 1000,
};

function isReadableStream(obj: unknown): obj is NodeJS.ReadStream {
  return (
    obj !== null &&
    typeof obj === 'object' &&
    ((obj as NodeJS.ReadStream).readable || typeof (obj as NodeJS.ReadStream)._read === 'function')
  );
}

function isBuffer(obj: unknown): obj is Buffer {
  return (
    obj != null &&
    (obj as Buffer).constructor != null &&
    // @ts-expect-error
    typeof obj.constructor.isBuffer === 'function' &&
    // @ts-expect-error
    obj.constructor.isBuffer(obj)
  );
}

function isFileWebAPI(uri: unknown): uri is File {
  return typeof window !== 'undefined' && 'File' in window && uri instanceof File;
}

function isBlobWebAPI(uri: unknown): uri is Blob {
  return typeof window !== 'undefined' && 'Blob' in window && uri instanceof Blob;
}

export function addFileToFormData(
  uri: string | NodeJS.ReadableStream | Buffer | File,
  name?: string,
  contentType?: string,
) {
  const data = new FormData();

  if (isReadableStream(uri) || isBuffer(uri) || isFileWebAPI(uri) || isBlobWebAPI(uri)) {
    if (name) data.append('file', uri, name);
    else data.append('file', uri);
  } else {
    data.append('file', {
      uri,
      name: name || (uri as string).split('/').reverse()[0],
      contentType: contentType || undefined,
      type: contentType || undefined,
    });
  }

  return data;
}

/**
 * retryInterval - A retry interval which increases acc to number of failures
 *
 * @return {number} Duration to wait in milliseconds
 */
export function retryInterval(numberOfFailures: number) {
  // try to reconnect in 0.25-25 seconds (random to spread out the load from failures)
  const max = Math.min(500 + numberOfFailures * 2000, 25000);
  const min = Math.min(Math.max(250, (numberOfFailures - 1) * 2000), 25000);
  return Math.floor(Math.random() * (max - min) + min);
}

export function randomId() {
  return generateUUIDv4();
}

function hex(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    s += bytes[i].toString(16).padStart(2, '0');
  }
  return s;
}

// https://tools.ietf.org/html/rfc4122
export function generateUUIDv4() {
  const bytes = getRandomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version
  bytes[8] = (bytes[8] & 0xbf) | 0x80; // variant

  return (
    hex(bytes.subarray(0, 4)) +
    '-' +
    hex(bytes.subarray(4, 6)) +
    '-' +
    hex(bytes.subarray(6, 8)) +
    '-' +
    hex(bytes.subarray(8, 10)) +
    '-' +
    hex(bytes.subarray(10, 16))
  );
}

function getRandomValuesWithMathRandom(bytes: Uint8Array): void {
  const max = Math.pow(2, (8 * bytes.byteLength) / bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Math.random() * max;
  }
}
declare const msCrypto: Crypto;

const getRandomValues = (() => {
  if (typeof crypto !== 'undefined' && typeof crypto?.getRandomValues !== 'undefined') {
    return crypto.getRandomValues.bind(crypto);
  } else if (typeof msCrypto !== 'undefined') {
    return msCrypto.getRandomValues.bind(msCrypto);
  } else {
    return getRandomValuesWithMathRandom;
  }
})();

function getRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  getRandomValues(bytes);
  return bytes;
}

/**
 * listenForConnectionChanges - Adds an event listener fired on browser going online or offline
 */
export function addConnectionEventListeners(cb: (e: Event) => void) {
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('offline', cb);
    window.addEventListener('online', cb);
  }
}

export function removeConnectionEventListeners(cb: (e: Event) => void) {
  if (typeof window !== 'undefined' && window.removeEventListener) {
    window.removeEventListener('offline', cb);
    window.removeEventListener('online', cb);
  }
}

export const axiosParamsSerializer: AxiosRequestConfig['paramsSerializer'] = (params) => {
  const newParams = [];
  for (const k in params) {
    // Ermis backend doesn't treat "undefined" value same as value not being present.
    // So, we need to skip the undefined values.
    if (params[k] === undefined) continue;

    if (Array.isArray(params[k]) || typeof params[k] === 'object') {
      newParams.push(`${k}=${encodeURIComponent(JSON.stringify(params[k]))}`);
    } else {
      newParams.push(`${k}=${encodeURIComponent(params[k])}`);
    }
  }

  return newParams.join('&');
};

/**
 * formatMessage - Takes the message object. Parses the dates, sets __html
 * and sets the status to received if missing. Returns a message object
 *
 * @param {MessageResponse<ErmisChatGenerics>} message a message object
 *
 */
export function formatMessage<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics>(
  message: MessageResponse<ErmisChatGenerics>,
): FormatMessageResponse<ErmisChatGenerics> {
  return {
    ...message,
    user: message.user || (message as any).sender,
    /**
     * @deprecated please use `html`
     */
    __html: message.html,
    // parse the date..
    pinned_at: message.pinned_at ? new Date(message.pinned_at) : null,
    created_at: message.created_at ? new Date(message.created_at) : new Date(),
    updated_at: message.updated_at ? new Date(message.updated_at) : new Date(),
    status: message.status || 'received',
  };
}

export function addToMessageList<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics>(
  messages: Array<FormatMessageResponse<ErmisChatGenerics>>,
  message: FormatMessageResponse<ErmisChatGenerics>,
  timestampChanged = false,
  sortBy: 'pinned_at' | 'created_at' = 'created_at',
  addIfDoesNotExist = true,
) {
  const addMessageToList = addIfDoesNotExist || timestampChanged;
  let messageArr = messages;
  const mergeMessage = (
    existingMessage: FormatMessageResponse<ErmisChatGenerics>,
    incomingMessage: FormatMessageResponse<ErmisChatGenerics>,
  ) => {
    const incomingAny = incomingMessage as any;
    const existingAny = existingMessage as any;
    const incomingIsEncrypted =
      incomingAny.content_type === 'mls' ||
      (incomingAny.content_type !== 'standard' && Boolean(incomingAny.mls_ciphertext));
    const existingHasPlaintext =
      existingAny.content_type === 'standard' ||
      Boolean(existingAny.text) ||
      Boolean(existingAny.attachments?.length) ||
      Boolean(existingAny.sticker_url);
    const encryptedPlaintextKeys = new Set([
      'content_type',
      'text',
      'attachments',
      'sticker_url',
      'poll_type',
      'poll_choice_counts',
      'latest_poll_choices',
    ]);
    const mergedMessage = { ...existingMessage };
    (Object.keys(incomingMessage) as Array<keyof typeof incomingMessage>).forEach((key) => {
      if (incomingMessage[key] === undefined) return;
      if (incomingIsEncrypted && existingHasPlaintext && encryptedPlaintextKeys.has(String(key))) return;

      if (key === 'user' && existingMessage.user && incomingMessage.user) {
        (mergedMessage as any)[key] = { ...existingMessage.user, ...(incomingMessage.user as any) };
        return;
      }

      (mergedMessage as any)[key] = incomingMessage[key];
    });
    if (incomingIsEncrypted && existingHasPlaintext) {
      (mergedMessage as any).content_type = 'standard';
    }
    return mergedMessage;
  };

  // if created_at has changed, message should be filtered and re-inserted in correct order
  // slow op but usually this only happens for a message inserted to state before actual response with correct timestamp
  if (timestampChanged) {
    messageArr = messageArr.filter((msg) => !(msg.id && message.id === msg.id));
  }

  // Get array length after filtering
  const messageArrayLength = messageArr.length;

  // for empty list just concat and return unless it's an update or deletion
  if (messageArrayLength === 0 && addMessageToList) {
    return messageArr.concat(message);
  } else if (messageArrayLength === 0) {
    return [...messageArr];
  }

  if (sortBy === 'pinned_at') {
    return messageArr.concat(message);
  }

  const getSortValue = (msg: any): number => {
    if (!msg) return 0;
    const val = msg[sortBy] || msg.created_at || msg.updated_at;
    if (val) {
      const t = val instanceof Date ? val.getTime() : new Date(val).getTime();
      if (Number.isFinite(t) && t > 0) return t;
    }
    if (typeof msg.msg_seq === 'number' && msg.msg_seq > 0) return msg.msg_seq;
    return 0;
  };

  const getCanonicalSeq = (msg: any): number => {
    const raw = msg?.msg_seq;
    const seq = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : 0;
    return Number.isSafeInteger(seq) && seq > 0 ? seq : 0;
  };

  // Canonical server `msg_seq` is the authoritative timeline total order when both messages carry it.
  // Falling back to timestamp handles optimistic (`sending`) and legacy messages without `msg_seq`.
  const compareMessages = (a: any, b: any): number => {
    if (sortBy === 'created_at') {
      const seqA = getCanonicalSeq(a);
      const seqB = getCanonicalSeq(b);
      if (seqA > 0 && seqB > 0 && seqA !== seqB) {
        return seqA - seqB;
      }
    }
    return getSortValue(a) - getSortValue(b);
  };

  // Check if message already exists when not pre-filtered by timestampChanged.
  // If merging gives the message a canonical `msg_seq` or changes its relative order against neighbors,
  // re-insert it in sorted position so optimistic-then-confirmed sends never invert against concurrent peers.
  let reinsertExisting = false;
  if (!timestampChanged && message.id) {
    const existingIdx = messageArr.findIndex((m) => m.id === message.id);
    if (existingIdx >= 0) {
      const merged = mergeMessage(messageArr[existingIdx], message);
      const outOfOrderWithPrev = existingIdx > 0 && compareMessages(messageArr[existingIdx - 1], merged) > 0;
      const outOfOrderWithNext =
        existingIdx < messageArr.length - 1 && compareMessages(merged, messageArr[existingIdx + 1]) > 0;
      if (!outOfOrderWithPrev && !outOfOrderWithNext) {
        const copy = [...messageArr];
        copy[existingIdx] = merged;
        return copy;
      }
      // Remove and re-insert in canonical order below.
      messageArr = messageArr.filter((_, idx) => idx !== existingIdx);
      message = merged;
      reinsertExisting = true;
      if (messageArr.length === 0) {
        return [message];
      }
    }
  }

  const currentLength = messageArr.length;
  const shouldInsert = addMessageToList || reinsertExisting;
  const messageIsNewest = compareMessages(messageArr[currentLength - 1], message) < 0;

  // if message is newer than last item in the list concat and return unless it's an update or deletion
  if (messageIsNewest && shouldInsert) {
    return messageArr.concat(message);
  } else if (messageIsNewest) {
    return [...messageArr];
  }

  // find the closest index to push the new message
  let left = 0;
  let middle = 0;
  let right = currentLength - 1;
  while (left <= right) {
    middle = Math.floor((right + left) / 2);
    if (compareMessages(messageArr[middle], message) <= 0) left = middle + 1;
    else right = middle - 1;
  }

  // Do not add updated or deleted messages to the list if they do not already exist
  // or have a timestamp change.
  if (shouldInsert) {
    messageArr = [...messageArr];
    messageArr.splice(left, 0, message);
  }

  // Remove duplicate messages by ID
  const map = new Map();
  const uniqueMessages = [];

  for (const msg of messageArr) {
    if (!map.has(msg.id)) {
      map.set(msg.id, true);
      uniqueMessages.push(msg);
    }
  }
  return uniqueMessages;
}

export const enrichWithUserInfo = (items: any[], users: any[], lookup?: Map<string, any>) => {
  if (items.length === 0) return [];

  if (users.length === 0) {
    return items.map((item) => {
      const userId = item.user?.id || item.user_id;
      item.user = { ...item.user, id: userId, name: getUserDisplayName(item.user, userId), avatar: item.user?.avatar || '' };
      return item;
    });
  }

  const userLookup = lookup || new Map(users.map(user => [user.id, user]));
  return items.map((item) => {
    const userId = item.user?.id || item.sender?.id;
    const lastestReactionMsg = item?.latest_reactions;
    const quotedMsg = item?.quoted_message;
    
    if (userId) {
      const user = userLookup.get(userId);
      if (user) {
        item.user = { id: user.id, name: user.name || user.id, avatar: user.avatar || '' };
      } else if (!item.user && item.sender) {
        item.user = { id: item.sender.id, name: item.sender.name || item.sender.id, avatar: item.sender.avatar || '' };
      }
    }

    if (lastestReactionMsg) {
      item.latest_reactions = lastestReactionMsg.map((reaction: any) => {
        const reactionUser = userLookup.get(reaction.user_id);
        return {
          ...reaction,
          user: {
            ...reaction.user,
            ...reactionUser,
            id: reactionUser?.id || reaction.user_id,
            name: getUserDisplayName(reactionUser, reaction.user_id),
            avatar: reactionUser?.avatar || '',
          },
        };
      });
    }

    if (quotedMsg) {
      const quotedUser = userLookup.get(quotedMsg.user?.id);
      item.quoted_message.user = {
        ...quotedMsg.user,
        ...quotedUser,
        id: quotedUser?.id || quotedMsg.user?.id,
        name: getUserDisplayName(quotedUser, quotedMsg.user?.id),
        avatar: quotedUser?.avatar || '',
      };
    }

    return item;
  });
};

export const getUserDisplayName = (user: any, fallbackId?: string) => {
  const id = fallbackId || user?.id || '';
  const displayName = typeof user?.display_name === 'string' ? user.display_name.trim() : '';
  if (displayName && displayName !== id) return displayName;
  const name = typeof user?.name === 'string' ? user.name.trim() : '';
  if (name && name !== id) return name;
  const email = typeof user?.email === 'string' ? user.email.trim() : '';
  if (email) return email;
  const phone = typeof user?.phone === 'string' ? user.phone.trim() : '';
  if (phone) return phone;
  return id;
};

export const getUserInfo = (id: string, users: any[]) => {
  if (users.length === 0) {
    return {
      id,
      name: id,
      avatar: '',
    };
  }

  const matchingUsers = users.filter((u) => u?.id === id);
  const user =
    matchingUsers.find((u) => {
      const name = typeof u?.name === 'string' ? u.name.trim() : '';
      return Boolean(name && name !== id);
    }) ||
    matchingUsers.find((u) => u?.email || u?.phone) ||
    matchingUsers.find((u) => u?.avatar || u?.image) ||
    matchingUsers[0];
  return {
    ...user,
    id,
    name: getUserDisplayName(user, id),
    avatar: user?.avatar || user?.avatar_url || user?.image || '',
  };
};

export const pickUserWithDisplayName = (id?: string, ...candidates: any[]) => {
  const userId = id || candidates.find((candidate) => typeof candidate?.id === 'string' && candidate.id)?.id;
  const users = candidates.filter((candidate) => {
    if (!candidate || typeof candidate !== 'object') return false;
    if (!userId || !candidate.id) return true;
    return candidate.id === userId;
  });

  const hasUsefulName = (candidate: any) => {
    const displayName = typeof candidate?.display_name === 'string' ? candidate.display_name.trim() : '';
    if (displayName && displayName !== (candidate?.id || userId)) return true;
    const name = typeof candidate?.name === 'string' ? candidate.name.trim() : '';
    const candidateId = candidate?.id || userId;
    return Boolean(name && name !== candidateId);
  };
  const normalizeCandidate = (candidate: any) => {
    if (!candidate) return undefined;
    const candidateId = candidate.id || userId;
    return {
      ...candidate,
      id: candidateId,
      name: getUserDisplayName(candidate, candidateId),
      avatar: candidate.avatar || candidate.avatar_url || candidate.image || '',
    };
  };

  const user =
    users.find(hasUsefulName) ||
    users.find((candidate) => candidate.email || candidate.phone) ||
    users.find((candidate) => candidate.avatar || candidate.image) ||
    users[0];

  return normalizeCandidate(user) || (userId ? getUserInfo(userId, []) : undefined);
};

export const getDirectChannelName = (members: any[], currentUserId: string) => {
  if (members.length === 0) {
    return 'Empty channel';
  }

  const otherMember = members.find((member) => member.user.id !== currentUserId);
  if (otherMember) {
    return otherMember.user.name || otherMember.user.id;
  }
  return 'Empty channel';
};

export const getDirectChannelImage = (members: any[], currentUserId: string) => {
  if (members.length === 0) {
    return '';
  }

  const otherMember = members.find((member) => member.user.id !== currentUserId);
  if (otherMember) {
    return otherMember.user.avatar || '';
  }
  return '';
};

type MemberProfileBatch = {
  current: () => void;
  ids: Set<string>;
  fetched: Set<string>;
  pending: Promise<void> | null;
};
const memberProfileBatches = new WeakMap<object, MemberProfileBatch>();

/**
 * Ensure all members' user info are loaded in state.users.
 * Also re-fetches users whose name equals their id (e.g. hex wallet addresses)
 * since they likely have incomplete profile data.
 * @param client ErmisChat client instance
 * @param members Array of channel members (each member must have user?.id)
 */
export async function ensureMembersUserInfoLoaded<ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics>(
  client: ErmisChat<ErmisChatGenerics>,
  members: any[],
) {
  const owner = client._captureUserMetadataScope(); owner();
  let state = memberProfileBatches.get(client);
  if (state) { try { state.current(); } catch { state = undefined; } }
  if (!state) { state = { current: owner, ids: new Set(), fetched: new Set(), pending: null }; memberProfileBatches.set(client, state); }
  const batch = state;
  const missing = Array.from(new Set((members || []).map(member => member.user?.id).filter((id): id is string => typeof id === 'string' && !!id)))
    .filter(id => !batch.fetched.has(id) && (!client.state.users[id]?.name || client.state.users[id].name === id));
  missing.forEach(id => batch.ids.add(id));
  if (missing.length && !batch.pending) {
    let resolve!: () => void, reject!: (error: unknown) => void;
    const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    batch.pending = promise;
    setTimeout(async () => {
      const ids = Array.from(batch.ids); batch.ids.clear();
      try {
        batch.current();
        if (ids.length) await client.getBatchUsers(ids);
        batch.current(); ids.forEach(id => batch.fetched.add(id)); resolve();
      } catch (error) {
        try { batch.current(); client.logger('warn', 'utils:member_profiles lookup unavailable'); resolve(); }
        catch { reject(error); }
      } finally {
        if (batch.pending === promise) batch.pending = null;
        // A later query may request IDs that arrived during this HTTP operation.
        // Retain them for that demand instead of spawning an unowned request.
      }
    }, 50);
  }
  const pending = batch.pending;
  if (pending) await pending;
  owner();
  if (missing.some(id => batch.ids.has(id))) await ensureMembersUserInfoLoaded(client, members);
}

export const getLatestCreatedAt = (messages: any[] = []) =>
  messages.length > 0 ? Math.max(...messages.map((msg) => new Date(msg.created_at).getTime())) : 0;

export const createPacketWithHeader = (
  data: ArrayBuffer | null,
  timestamp: number | null,
  type: string,
  configMsg: any,
): Uint8Array => {
  let HEADER_SIZE: number;
  let payload: Uint8Array;

  // Config messages
  if (['videoConfig', 'audioConfig', 'transciverState'].includes(type) && configMsg) {
    HEADER_SIZE = 1;
    const jsonString = JSON.stringify(configMsg);
    const encoder = new TextEncoder();
    payload = encoder.encode(jsonString);
  } else if (type === 'connected' || type === 'healthCall') {
    HEADER_SIZE = 1;
    payload = new Uint8Array(0);
  } else {
    // Data packets
    // HEADER_SIZE = 5;
    HEADER_SIZE = 9;
    payload = new Uint8Array(data!);
  }

  const packet = new Uint8Array(HEADER_SIZE + payload.byteLength);

  let typeCode: number = 0;
  switch (type) {
    case 'videoConfig':
      typeCode = 0;
      break;
    case 'audioConfig':
      typeCode = 1;
      break;
    case 'video-key':
      typeCode = 2;
      break;
    case 'video-delta':
      typeCode = 3;
      break;
    case 'audio':
      typeCode = 4;
      break;
    case 'connected':
      typeCode = 6;
      break;
    case 'transciverState':
      typeCode = 7;
      break;
    case 'healthCall':
      typeCode = 11;
      break;
  }

  // Byte 0: Type code
  packet[0] = typeCode;

  // Byte 1-8: Timestamp
  if (timestamp !== null) {
    const view = new DataView(packet.buffer);
    // view.setUint32(1, timestamp, false); // Little-endian = false (Big-endian)
    view.setBigUint64(1, BigInt(timestamp), false);
  }

  packet.set(payload, HEADER_SIZE);

  return packet;
};

export const base64Encode = (arrayBuffer: ArrayBuffer): string => {
  let binary = '';
  const bytes = new Uint8Array(arrayBuffer);
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
};

export const replaceCodecNumber = (input: string): string => {
  const map: Record<string, string> = {
    '2048': '123',
    '4096': '153',
    '8192': '156',
    '16384': '183',
    '32768': '186',
  };

  // Regex để tìm các key
  const regex = /2048|4096|8192|16384|32768/g;

  // Kiểm tra: Nếu input KHÔNG match bất kỳ số nào trong regex
  // thì trả về chuỗi mặc định
  if (!input.match(regex)) {
    return 'hev1.1.6.L123.B0';
  }

  // Nếu có match, thực hiện thay thế
  return input.replace(regex, (match) => map[match]);
};

export const createForwardMessagePayload = <ErmisChatGenerics extends ExtendableGenerics = DefaultGenerics>(
  message: FormatMessageResponse<ErmisChatGenerics>,
  targetCid: string,
  activeCid: string,
): ForwardMessage<ErmisChatGenerics> => {
  const forwardPayload: ForwardMessage<ErmisChatGenerics> = {
    cid: targetCid,
    forward_cid: activeCid,
    forward_message_id: message.id as string,
    forward_parent_cid: (message as any).parent_cid || (message as any).cid,
  };

  if (
    message.sticker_url &&
    (!message.text || message.text === '') &&
    (!message.attachments || (Array.isArray(message.attachments) && message.attachments.length === 0))
  ) {
    forwardPayload.sticker_url = message.sticker_url as string;
    forwardPayload.text = message.text;
  } else {
    forwardPayload.text = message.text || '';
    if (message.attachments && message.attachments.length > 0) {
      forwardPayload.attachments = message.attachments.filter((item: any) => item.type !== 'linkPreview');
    }
  }

  return forwardPayload;
};
