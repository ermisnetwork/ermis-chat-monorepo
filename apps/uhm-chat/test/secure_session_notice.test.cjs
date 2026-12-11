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
const { effectiveSessionReadiness, hasSecureSessionIssue, scopedRecoveryPresentation, secureSessionPresentation: present, secureSessionScope: scope } = fixture.exports;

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
