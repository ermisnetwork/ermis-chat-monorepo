import type { Logger } from '@ermis-network/ermis-chat-sdk';

const capacity = 4096;
const encoder = new TextEncoder();
const events: string[] = [];
const pending = new Set<Promise<void>>();
let first = 0;
let dropped = 0;

const socketEvents = new Set([
  'connection.changed', 'connection.recovered', 'notification.invite_accepted',
  'notification.invited', 'member.added', 'member.removed', 'member.updated',
  'channel.updated', 'message.new', 'protocol', 'e2ee.channel_ready',
]);

function append(area: string, fields: Record<string, number | string | boolean | undefined>, at = new Date().toISOString()) {
  const line = JSON.stringify({ at, area, ...fields });
  if (events.length < capacity) {
    events.push(line);
  } else {
    events[first] = line;
    first = (first + 1) % capacity;
    dropped++;
  }
}

export function recordSupportUI(action: 'startup' | 'report_opened' | 'report_downloaded') {
  append('ui', { action });
}

const safeErrorName = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
const safeErrorCode = /^[a-z][a-z0-9_:-]{1,63}$/i;
const safeSnakeCaseCode = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

/** Record strictly sanitized E2EE/bootstrap failure metadata without raw messages or PII. */
export function recordSupportError(stage: 'e2ee_init' | 'bootstrap', error: unknown) {
  const err = error as { name?: unknown; code?: unknown; message?: unknown } | null | undefined;
  const error_name = typeof err?.name === 'string' && safeErrorName.test(err.name) ? err.name : 'Error';
  let error_code: string | undefined;
  if (typeof err?.code === 'string' && safeErrorCode.test(err.code)) {
    error_code = err.code;
  } else if (typeof err?.message === 'string' && err.message.length <= 64 && safeSnakeCaseCode.test(err.message)) {
    error_code = err.message;
  }
  append('e2ee', { stage, error_name, error_code });
}

export function getSupportDiagnosticEventsForTest(): string[] {
  return [...events.slice(first), ...events.slice(0, first)];
}

async function digest(value: string) {
  const hash = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function recordHashed(
  area: string, fields: Record<string, string>, scope?: string, event?: string,
) {
  const scopeId = scope && scope.length <= 512 ? scope : undefined;
  const eventId = event && event.length <= 128 ? event : undefined;
  if (!globalThis.crypto?.subtle || (!scopeId && !eventId)) {
    append(area, fields);
    return;
  }
  if (pending.size >= 128) {
    append(area, { ...fields, hash_skipped: true });
    return;
  }
  const at = new Date().toISOString();
  const work = Promise.all([scopeId && digest(scopeId), eventId && digest(eventId)])
    .then(([scope_hash, event_hash]) => append(area, { ...fields, scope_hash, event_hash }, at))
    .catch(() => append(area, fields, at));
  pending.add(work);
  void work.finally(() => pending.delete(work));
}

export function recordSupportSocket(event: {
  type: string; cid?: string; message?: { id?: string }; event_id?: string; online?: boolean;
}) {
  if (!socketEvents.has(event.type)) return;
  if (event.type === 'connection.changed') {
    append('socket', { type: event.type, online: typeof event.online === 'boolean' ? event.online : undefined });
    return;
  }
  recordHashed('socket', { type: event.type }, event.cid, event.event_id ?? event.message?.id);
}

export function recordMlsSupportMarker(marker: string) {
  // The SDK projector supplies formatted metadata. Correlate local operations using digests.
  const identity = /\b(uuid|request_id|operation_id|event_id)=([0-9a-f-]{36})\b/i;
  const match = marker.match(identity);
  if (match) recordHashed('mls', { marker: marker.replace(identity, '') }, undefined, match[2]);
  else append('mls', { marker });
}

const routeParts = new Set([
  'invites', 'accept', 'reject', 'skip', 'leave', 'join', 'members', 'channels', 'messages',
  'message', 'group_info', 'generation', 'external_join', 'operations', 'sync', 'scope_sync',
  'auth', 'login', 'refresh_token', 'google_login', 'verify_otp', 'send_otp', 'devices', 'key_packages',
  'e2ee', 'mls', 'recovery', 'discover', 'connect', 'attachment', 'reconcile', 'epoch_archives', 'users', 'contacts', 'topics', 'remove', 'membership',
]);
const networkPatterns = /^(client|connection|ws|channel|message|e2ee):([a-z_]+)(?:\(\))?\s*-\s*(Request|Response|Error)\s*-\s*url:/i;
const statuses = new Set(['network', 'request', 'response']);

export const recordSupportHttp: Logger = (_level, message, extra) => {
  const match = message.match(networkPatterns);
  if (!match || typeof extra?.url !== 'string') return;
  try {
    const path = new URL(extra.url, 'https://diagnostics.invalid').pathname;
    const route = path.split('/').filter((part) => routeParts.has(part)).slice(0, 8).join('/') || 'other';
    const status = typeof extra.status === 'number' && Number.isInteger(extra.status)
      && extra.status >= 100 && extra.status < 600 ? extra.status : undefined;
    const category = typeof extra.category === 'string' && statuses.has(extra.category)
      ? extra.category : undefined;
    const method = /^(get|post|put|patch|delete|head|options)$/i.test(match[2]) ? match[2].toUpperCase() : undefined;
    append('http', { method, route, stage: match[3].toLowerCase(), status, category });
  } catch {
    // Invalid URLs never reach the export.
  }
};

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** The report uses stored ZIP entries so it works in browsers without CompressionStream. */
export function diagnosticZip(files: Record<string, string>) {
  const chunks: ArrayBuffer[] = [];
  const directory: ArrayBuffer[] = [];
  let offset = 0;
  let directorySize = 0;

  for (const [filename, content] of Object.entries(files)) {
    const name = encoder.encode(filename);
    const bytes = encoder.encode(content);
    const checksum = crc32(bytes);
    const file = new ArrayBuffer(30 + name.length);
    const local = new DataView(file);
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(12, 0x21, true);
    local.setUint32(14, checksum, true);
    local.setUint32(18, bytes.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, name.length, true);
    new Uint8Array(file).set(name, 30);

    const entry = new ArrayBuffer(46 + name.length);
    const central = new DataView(entry);
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(14, 0x21, true);
    central.setUint32(16, checksum, true);
    central.setUint32(20, bytes.length, true);
    central.setUint32(24, bytes.length, true);
    central.setUint16(28, name.length, true);
    central.setUint32(42, offset, true);
    new Uint8Array(entry).set(name, 46);
    directory.push(entry);
    directorySize += entry.byteLength;
    chunks.push(file, bytes.buffer);
    offset += file.byteLength + bytes.length;
  }

  const footer = new ArrayBuffer(22);
  const end = new DataView(footer);
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, directory.length, true);
  end.setUint16(10, directory.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...chunks, ...directory, footer], { type: 'application/zip' });
}

export async function downloadSupportReport() {
  await Promise.all([...pending]);
  recordSupportUI('report_downloaded');
  const now = new Date().toISOString();
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src]');
  const build = script?.src.match(/\/assets\/(index-[a-z0-9_-]+)\.js(?:$|\?)/i)?.[1] ?? 'development';
  const rows = [...events.slice(first), ...events.slice(0, first)].sort();
  const report = diagnosticZip({
    'report.json': JSON.stringify({ schema: 1, platform: 'web', build, exported_at: now, dropped, event_count: rows.length }, null, 2),
    'events.ndjson': rows.join('\n') + '\n',
  });
  const url = URL.createObjectURL(report);
  const link = document.createElement('a');
  link.href = url;
  link.download = `uhm-diagnostics-${now.replace(/[:.]/g, '-')}.zip`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
