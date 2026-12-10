/**
 * Layer 1 Defense: Contiguous `msg_seq` Gap Gate + Reorder Hold + `scope_sync` Escalation.
 *
 * Invariant: never invoke OpenMLS `process_message()` on a live WS message whose
 * `msg_seq > lastContiguousSeq + 1` while an earlier message is unprocessed.
 * - `seq == lastContiguousSeq + 1` -> decrypt immediately (0ms delay, 0 HTTP `/sync`).
 * - `1 < seq - lastContiguousSeq <= SMALL_GAP_MAX (5)` -> hold durably for `reorderHoldMs`
 *   (250ms, within 200-300ms spec); if missing WS messages arrive in time, drain sequentially
 *   in ascending order with 0 HTTP `/sync`.
 * - Reorder timeout expiry OR `seq - lastContiguousSeq > SMALL_GAP_MAX` -> lock realtime scope
 *   (`gapLocked`) and escalate to `scope_sync` so DB (Source of Truth) fills the missing range
 *   strictly in order before realtime resumes.
 */

export const REALTIME_SMALL_GAP_MAX = 5;
export const REALTIME_REORDER_HOLD_MS = 250;
export const REALTIME_MAX_HOLD_ITEMS_PER_CID = 32;

export type RealtimeGapDecision =
  | { action: 'process_now' }
  | { action: 'hold_reorder'; gap: number; expectedSeq: number }
  | { action: 'escalate_sync'; gap: number; expectedSeq: number; alreadyLocked: boolean }
  | { action: 'defer_locked' };

export interface RealtimeGapGateOptions<T> {
  smallGapMax?: number;
  reorderHoldMs?: number;
  onGapEscalated: (scopeCid: string, routeCid: string, reason: 'large_gap' | 'reorder_timeout') => void;
  onDrainBuffered?: (routeCid: string, scopeCid: string, messages: T[]) => void;
}

interface HoldBucket<T> {
  scopeCid: string;
  timer: ReturnType<typeof setTimeout> | null;
  entries: Map<number, T>;
  knownSeqs: Set<number>;
}

export function extractCanonicalMsgSeq(message: Record<string, unknown> | null | undefined): number | null {
  if (!message || typeof message !== 'object') return null;
  const raw = (message as { msg_seq?: unknown }).msg_seq;
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) return raw;
  if (typeof raw === 'string' && /^\d+$/.test(raw)) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return null;
}

export class RealtimeMsgSeqGapGate<T = Record<string, unknown>> {
  private readonly _smallGapMax: number;
  private readonly _reorderHoldMs: number;
  private readonly _onGapEscalated: (
    scopeCid: string,
    routeCid: string,
    reason: 'large_gap' | 'reorder_timeout',
  ) => void;
  private readonly _onDrainBuffered?: (routeCid: string, scopeCid: string, messages: T[]) => void;

  private readonly _lastContiguousByCid = new Map<string, number>();
  private readonly _observedCidsByScope = new Map<string, Set<string>>();
  private readonly _gapLockedScopes = new Set<string>();
  private readonly _holdByCid = new Map<string, HoldBucket<T>>();
  private _destroyed = false;

  // Observable counters for telemetry and Chaos CI assertions.
  public microReorderHits = 0;
  public reorderTimeouts = 0;
  public largeGapEscalations = 0;

  constructor(options: RealtimeGapGateOptions<T>) {
    this._smallGapMax = options.smallGapMax ?? REALTIME_SMALL_GAP_MAX;
    this._reorderHoldMs = options.reorderHoldMs ?? REALTIME_REORDER_HOLD_MS;
    this._onGapEscalated = options.onGapEscalated;
    this._onDrainBuffered = options.onDrainBuffered;
  }

  getLastContiguousSeq(routeCid: string): number | undefined {
    return this._lastContiguousByCid.get(routeCid);
  }

  isScopeGapLocked(scopeCid: string): boolean {
    return this._gapLockedScopes.has(scopeCid);
  }

  getHoldCount(routeCid: string): number {
    return this._holdByCid.get(routeCid)?.entries.size ?? 0;
  }

  getObservedCidsForScope(scopeCid: string): string[] {
    const observed = this._observedCidsByScope.get(scopeCid);
    return observed ? Array.from(observed) : [];
  }

  /**
   * Evaluates an incoming realtime ciphertext message BEFORE calling OpenMLS `process_message()`.
   */
  evaluateIncoming(routeCid: string, scopeCid: string, seq: number | null, payload: T): RealtimeGapDecision {
    if (this._destroyed) return { action: 'defer_locked' };
    if (this._gapLockedScopes.has(scopeCid)) {
      return { action: 'defer_locked' };
    }
    if (seq === null || seq <= 0) {
      return { action: 'process_now' };
    }
    const last = this._lastContiguousByCid.get(routeCid);
    if (last === undefined) {
      // First message observed in this session establishes the contiguous anchor on decrypt.
      return { action: 'process_now' };
    }
    if (seq <= last) {
      // Already processed seq (dedup/replay/edit on historical message).
      return { action: 'process_now' };
    }
    const gap = seq - last;
    if (gap === 1) {
      return { action: 'process_now' };
    }
    if (gap <= this._smallGapMax) {
      let bucket = this._holdByCid.get(routeCid);
      if (!bucket) {
        bucket = { scopeCid, timer: null, entries: new Map<number, T>(), knownSeqs: new Set<number>() };
        this._holdByCid.set(routeCid, bucket);
      }
      if (bucket.entries.size >= REALTIME_MAX_HOLD_ITEMS_PER_CID) {
        this._escalateLocked(scopeCid, routeCid, 'large_gap');
        return { action: 'escalate_sync', gap, expectedSeq: last + 1, alreadyLocked: false };
      }
      bucket.entries.set(seq, payload);
      if (!bucket.timer) {
        bucket.timer = setTimeout(() => {
          this._onHoldTimerExpired(routeCid);
        }, this._reorderHoldMs);
      }
      return { action: 'hold_reorder', gap, expectedSeq: last + 1 };
    }

    // Large gap (> SMALL_GAP_MAX): immediately lock realtime scope and trigger scope_sync.
    const alreadyLocked = this._gapLockedScopes.has(scopeCid);
    this._escalateLocked(scopeCid, routeCid, 'large_gap');
    return { action: 'escalate_sync', gap, expectedSeq: last + 1, alreadyLocked };
  }

  /**
   * Observes an authoritative server `msg_seq` for an already-known message (e.g., our own
   * outbound `POST /message` HTTP 200 or an already-cached WS echo) WITHOUT jumping
   * `_lastContiguousByCid` over missing intermediate messages.
   *
   * - If `last === undefined` or `seq <= last + 1`: advances contiguous seq and drains held items.
   * - If `1 < seq - last <= smallGapMax`: records `seq` as known without advancing `last` and
   *   arms the `reorderHoldMs` timer (so a normal concurrent HTTP/WS race resolves with 0 `/sync`,
   *   while genuinely missed messages trigger `scope_sync` after 250ms).
   * - If `seq - last > smallGapMax`: locks scope and immediately escalates to `scope_sync`.
   */
  observeKnownSeq(routeCid: string, scopeCid: string, seq: number | null): T[] {
    if (this._destroyed || seq === null || seq <= 0) return [];
    let observed = this._observedCidsByScope.get(scopeCid);
    if (!observed) {
      observed = new Set<string>();
      this._observedCidsByScope.set(scopeCid, observed);
    }
    observed.add(routeCid);
    if (this._gapLockedScopes.has(scopeCid)) {
      return [];
    }
    const last = this._lastContiguousByCid.get(routeCid);
    if (last === undefined || seq <= last + 1) {
      return this.recordContiguousSeq(routeCid, scopeCid, seq);
    }
    const gap = seq - last;
    if (gap <= this._smallGapMax) {
      let bucket = this._holdByCid.get(routeCid);
      if (!bucket) {
        bucket = { scopeCid, timer: null, entries: new Map<number, T>(), knownSeqs: new Set<number>() };
        this._holdByCid.set(routeCid, bucket);
      }
      bucket.knownSeqs.add(seq);
      if (!bucket.timer) {
        bucket.timer = setTimeout(() => {
          this._onHoldTimerExpired(routeCid);
        }, this._reorderHoldMs);
      }
      return [];
    }
    this._escalateLocked(scopeCid, routeCid, 'large_gap');
    return [];
  }

  /**
   * Records a successfully decrypted (or durably verified) message sequence and returns any
   * contiguous held messages ready for immediate sequential decryption without HTTP `/sync`.
   */
  recordContiguousSeq(routeCid: string, scopeCid: string, seq: number | null): T[] {
    if (seq === null || seq <= 0) return [];
    let observed = this._observedCidsByScope.get(scopeCid);
    if (!observed) {
      observed = new Set<string>();
      this._observedCidsByScope.set(scopeCid, observed);
    }
    observed.add(routeCid);

    const prev = this._lastContiguousByCid.get(routeCid);
    if (prev === undefined || seq > prev) {
      this._lastContiguousByCid.set(routeCid, seq);
    }

    const bucket = this._holdByCid.get(routeCid);
    if (!bucket || (bucket.entries.size === 0 && bucket.knownSeqs.size === 0)) return [];

    // Drop any entries <= new anchor that were satisfied by sync or dedup.
    let current = this._lastContiguousByCid.get(routeCid)!;
    for (const bufferedSeq of [...bucket.entries.keys()]) {
      if (bufferedSeq <= current) bucket.entries.delete(bufferedSeq);
    }
    for (const knownSeq of [...bucket.knownSeqs]) {
      if (knownSeq <= current) bucket.knownSeqs.delete(knownSeq);
    }

    const ready: T[] = [];
    let progressed = false;
    while (bucket.entries.has(current + 1) || bucket.knownSeqs.has(current + 1)) {
      current += 1;
      progressed = true;
      if (bucket.entries.has(current)) {
        const next = bucket.entries.get(current)!;
        bucket.entries.delete(current);
        bucket.knownSeqs.delete(current);
        ready.push(next);
        this.microReorderHits += 1;
      } else {
        bucket.knownSeqs.delete(current);
        this._lastContiguousByCid.set(routeCid, current);
      }
    }

    if (bucket.entries.size === 0 && bucket.knownSeqs.size === 0) {
      if (bucket.timer) clearTimeout(bucket.timer);
      this._holdByCid.delete(routeCid);
    } else if (progressed) {
      // Progress was made; reset hold window for remaining higher entries.
      if (bucket.timer) clearTimeout(bucket.timer);
      bucket.timer = setTimeout(() => {
        this._onHoldTimerExpired(routeCid);
      }, this._reorderHoldMs);
    }

    if (ready.length > 0 && this._onDrainBuffered) {
      this._onDrainBuffered(routeCid, scopeCid, ready);
    }
    return ready;
  }

  /**
   * Unlocks a gap-locked scope after `scope_sync` has caught up the contiguous DB range.
   */
  unlockScope(scopeCid: string): void {
    this._gapLockedScopes.delete(scopeCid);
  }

  /**
   * Locks a scope explicitly (e.g., when a head message fails non-terminally or during LKG rescue).
   */
  lockScope(scopeCid: string): void {
    if (this._destroyed) return;
    this._gapLockedScopes.add(scopeCid);
    this._clearHoldForScope(scopeCid);
  }

  clearScope(scopeCid: string): void {
    this._gapLockedScopes.delete(scopeCid);
    this._clearHoldForScope(scopeCid);
    const observed = this._observedCidsByScope.get(scopeCid);
    if (observed) {
      for (const cid of observed) {
        this._lastContiguousByCid.delete(cid);
      }
      this._observedCidsByScope.delete(scopeCid);
    }
    this._lastContiguousByCid.delete(scopeCid);
  }

  destroy(): void {
    this._destroyed = true;
    for (const bucket of this._holdByCid.values()) {
      if (bucket.timer) clearTimeout(bucket.timer);
    }
    this._holdByCid.clear();
    this._gapLockedScopes.clear();
    this._lastContiguousByCid.clear();
    this._observedCidsByScope.clear();
  }

  private _clearHoldForScope(scopeCid: string): void {
    for (const [cid, bucket] of [...this._holdByCid.entries()]) {
      if (bucket.scopeCid === scopeCid) {
        if (bucket.timer) clearTimeout(bucket.timer);
        this._holdByCid.delete(cid);
      }
    }
  }

  private _onHoldTimerExpired(routeCid: string): void {
    if (this._destroyed) return;
    const bucket = this._holdByCid.get(routeCid);
    if (!bucket) return;
    bucket.timer = null;
    if (bucket.entries.size === 0 && bucket.knownSeqs.size === 0) {
      this._holdByCid.delete(routeCid);
      return;
    }
    this.reorderTimeouts += 1;
    const scopeCid = bucket.scopeCid;
    this._escalateLocked(scopeCid, routeCid, 'reorder_timeout');
  }

  private _escalateLocked(
    scopeCid: string,
    routeCid: string,
    reason: 'large_gap' | 'reorder_timeout',
  ): void {
    if (reason === 'large_gap') this.largeGapEscalations += 1;
    this._gapLockedScopes.add(scopeCid);
    this._clearHoldForScope(scopeCid);
    this._onGapEscalated(scopeCid, routeCid, reason);
  }
}
