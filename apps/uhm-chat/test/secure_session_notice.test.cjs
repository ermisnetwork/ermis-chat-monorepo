const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const filename = path.resolve(__dirname, '../src/features/chat/secureSessionNotice.ts');
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const fixture = new Module(filename, module);
fixture._compile(compiled.outputText, filename);
const { deriveSecureSessionState, effectiveSessionReadiness, hasSecureSessionIssue, scopedRecoveryPresentation, secureSessionPresentation: present, secureSessionScope: scope } = fixture.exports;

test('late channel open reads a retained stop before any new event', () => {
  const retained = Object.freeze({ phase: 'waiting', startedAt: 1000 });
  assert.equal(scopedRecoveryPresentation(retained, 'blocked'), retained);
  assert.equal(hasSecureSessionIssue(retained, 'blocked'), true);
  assert.equal(scopedRecoveryPresentation(undefined, 'failed').phase, 'retry');
  assert.equal(scopedRecoveryPresentation(undefined, 'pending'), undefined);
  assert.equal(hasSecureSessionIssue(undefined, 'pending'), false);
  assert.equal(hasSecureSessionIssue({ phase: 'syncing' }, 'pending'), false);
  assert.equal(scopedRecoveryPresentation(retained, 'ready'), undefined);
  assert.equal(hasSecureSessionIssue(retained, 'ready'), false);
});

test('server retry time only enables a check, never generation recovery', () => {
  const retryAt = new Date(20_000).toISOString();
  assert.deepEqual(present({ phase: 'waiting', retryAt }, 15_000, true),
    { message: 'waiting', working: false, action: undefined, nextCheck: 20_000 });
  assert.equal(present({ phase: 'waiting', retryAt }, 20_000, true).action, 'check');
  assert.equal(present({ phase: 'waiting_for_evidence', actionable: false }, 20_001, true).action, undefined);
  assert.equal(present({ phase: 'eligible' }, 1000, true).action, 'restore');
});

test('work timelines have a bounded spinner and keep confirmation distinct', () => {
  for (const phase of ['checking', 'restoring', 'syncing']) {
    assert.deepEqual(present({ phase, startedAt: 1000 }, 30_999, true), { message: phase, working: true });
    assert.deepEqual(present({ phase, startedAt: 1000 }, 31_000, true), { message: 'pending', working: false });
  }
  assert.deepEqual(present({ phase: 'confirming', startedAt: 1000, actionable: false }, 31_000, true),
    { message: 'unconfirmed', working: false });
  assert.equal(present({ phase: 'confirming', actionable: true }, 31_000, true).action, 'receipt');
});

test('offline, unsupported and support states expose truthful next steps', () => {
  assert.deepEqual(present({ phase: 'eligible' }, 1000, false), { message: 'offline', working: false });
  for (const phase of ['support', 'upgrade', 'server_upgrade']) {
    assert.equal(present({ phase }, 1000, true).action, 'help');
  }
  assert.equal(present({ phase: 'retry' }, 1000, true).action, 'retry');
});

test('inherited topics use the parent scope and gated topics keep their own', () => {
  const cid = 'team:parent';
  assert.equal(scope({ cid: 'topic:child', data: { parent_cid: cid } }), cid);
  assert.equal(scope({ cid: 'topic:gated', data: { parent_cid: cid, gate: true } }), 'topic:gated');
  assert.equal(scope({ cid: 'topic:child', data: { parent_cid: cid, e2ee_group_id: 'team:own' } }), 'team:own');
});

test('BUG-WEB-TRANSIENT-RETRY-BANNER-01: active sync suppresses false red badge and retry banner when no recovery error is observed', () => {
  const notice = scopedRecoveryPresentation(undefined, 'blocked', true);
  assert.equal(notice?.phase, 'syncing');
  assert.equal(hasSecureSessionIssue(undefined, 'blocked', true), false);
  assert.deepEqual(present(notice, 50_000, true), { message: 'syncing', working: true });
  // Once sync finishes (syncing=false), genuinely blocked channels still surface retry.
  assert.equal(hasSecureSessionIssue(undefined, 'blocked', false), true);
  assert.equal(scopedRecoveryPresentation(undefined, 'blocked', false)?.phase, 'retry');
  // Explicit observed recovery errors are never suppressed even while syncing.
  const retained = Object.freeze({ phase: 'waiting', startedAt: 1000 });
  assert.equal(hasSecureSessionIssue(retained, 'blocked', true), true);
  assert.equal(scopedRecoveryPresentation(retained, 'blocked', true), retained);
});

test('BUG-WEB-RETRY-MID-SESSION-READY-MASK-01: mid-session E2EE degradation overrides stale startup ready so Try again & support banners appear', () => {
  // Healthy channel stays ready -> no banner or badge.
  assert.equal(effectiveSessionReadiness('ready', { state: 'ready', reason: 'verified' }, undefined, false), 'ready');
  // Transient in-flight sync/checkpoint with no observed error does not flash a banner.
  assert.equal(effectiveSessionReadiness('ready', { state: 'repairing', reason: 'local_checkpoint_pending' }, undefined, true), 'ready');
  // Stalled idle checkpoint (syncing=false) surfaces retry banner & error badge.
  const stalledReadiness = effectiveSessionReadiness('ready', { state: 'repairing', reason: 'local_checkpoint_pending' }, { phase: 'retry' }, false);
  assert.equal(stalledReadiness, 'blocked');
  assert.equal(scopedRecoveryPresentation({ phase: 'retry' }, stalledReadiness, false)?.phase, 'retry');
  assert.equal(hasSecureSessionIssue({ phase: 'retry' }, stalledReadiness, false), true);
  // Mid-session provider_persistence_uncertain overrides stale startup ready even while auto-heal probes run.
  const uncertainReadiness = effectiveSessionReadiness('ready', { state: 'repairing', reason: 'provider_persistence_uncertain' }, { phase: 'retry' }, false);
  assert.equal(uncertainReadiness, 'blocked');
  assert.equal(scopedRecoveryPresentation({ phase: 'retry' }, uncertainReadiness, false)?.phase, 'retry');
  // Server-authoritative manual_intervention_required ('support') surfaces Help banner (no retry bypass).
  const supportReadiness = effectiveSessionReadiness('ready', { state: 'manual_intervention_required', reason: 'repair_timeout_elapsed' }, { phase: 'support' }, false);
  assert.equal(supportReadiness, 'blocked');
  assert.equal(present(scopedRecoveryPresentation({ phase: 'support' }, supportReadiness, false), 1000, true).action, 'help');
});

test('#6A WEB-RDY: local_checkpoint_pending on healthy active group never lights false-red sidebar badge', () => {
  assert.equal(typeof deriveSecureSessionState, 'function', 'unified deriveSecureSessionState selector must be exported');
  const pendingState = { state: 'repairing', reason: 'local_checkpoint_pending' };
  // Even when syncing=false, benign local_checkpoint_pending without observed failure must NOT show red '!' badge
  assert.equal(effectiveSessionReadiness('ready', pendingState, undefined, false), 'ready');
  const derived = deriveSecureSessionState({
    encrypted: true,
    channelInitialized: true,
    managerInitialized: true,
    rawReadiness: 'ready',
    e2eeState: pendingState,
    observed: undefined,
    syncing: false,
    canEnqueue: false,
  });
  assert.equal(derived.showIndicator, false, 'benign local_checkpoint_pending must not trigger false-red sidebar badge');
  // Yet because composerReady is false, bannerNotice MUST still be present (no silent composer lock!)
  assert.equal(derived.composerReady, false);
  assert.ok(derived.bannerNotice, 'composer locked without banner is forbidden');
  assert.equal(present(derived.bannerNotice, 1000, true).action, 'retry');
});

test('#6B WEB-RDY: exhaustive Cartesian matrix proves ZERO silent composer lock states', () => {
  assert.equal(typeof deriveSecureSessionState, 'function', 'unified deriveSecureSessionState selector must be exported');
  const rawReadinessValues = [undefined, 'pending', 'ready', 'blocked', 'failed'];
  const e2eeStates = [
    null,
    undefined,
    { state: 'ready', reason: 'local_checkpoint_verified' },
    { state: 'repairing', reason: 'local_checkpoint_pending' },
    { state: 'repairing', reason: 'provider_persistence_uncertain' },
    { state: 'repairing', reason: 'scope_sync_pending' },
    { state: 'pending_external_join', reason: 'pending_external_join' },
    { state: 'manual_intervention_required', reason: 'repair_timeout_elapsed' },
    { state: 'upgrade_required', reason: 'client_upgrade_required' },
  ];
  const observedValues = [
    undefined,
    { phase: 'syncing' },
    { phase: 'retry' },
    { phase: 'waiting', startedAt: 1000 },
    { phase: 'support' },
    { phase: 'upgrade' },
  ];
  let checked = 0;
  let lockedCount = 0;
  for (const rawReadiness of rawReadinessValues) {
    for (const e2eeState of e2eeStates) {
      for (const observed of observedValues) {
        for (const syncing of [false, true]) {
          for (const canEnqueue of [false, true]) {
            for (const managerInitialized of [false, true]) {
              checked += 1;
              const derived = deriveSecureSessionState({
                encrypted: true,
                channelInitialized: true,
                managerInitialized,
                rawReadiness,
                e2eeState,
                observed,
                syncing,
                canEnqueue,
              });
              if (!derived.composerReady) {
                lockedCount += 1;
                assert.ok(
                  derived.bannerNotice,
                  `SILENT COMPOSER LOCK detected for ${JSON.stringify({ rawReadiness, e2eeState, observed, syncing, canEnqueue, managerInitialized })}`,
                );
                const view = present(derived.bannerNotice, 1000, true);
                assert.ok(
                  view && typeof view.message === 'string' && view.message.length > 0,
                  `SecureSessionBanner presentation missing for ${JSON.stringify(derived.bannerNotice)}`,
                );
              }
              if (managerInitialized && e2eeState?.state === 'manual_intervention_required') {
                assert.equal(derived.composerReady, false, 'manual_intervention_required must stay fail-closed');
                assert.equal(present(derived.bannerNotice, 1000, true).action, 'help');
              }
              if (managerInitialized && e2eeState?.state === 'upgrade_required') {
                assert.equal(derived.composerReady, false, 'upgrade_required must stay fail-closed');
                assert.equal(present(derived.bannerNotice, 1000, true).action, 'help');
              }
            }
          }
        }
      }
    }
  }
  assert.equal(checked, 2160);
  assert.ok(lockedCount > 0);
});
