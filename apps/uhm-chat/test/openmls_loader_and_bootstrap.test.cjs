const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const ts = require('typescript');

function loadTsModule(relPath, mocks = {}) {
  const filename = path.resolve(__dirname, relPath);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = new Module(filename, module);
  const origRequire = mod.require.bind(mod);
  mod.require = (specifier) => (specifier in mocks ? mocks[specifier] : origRequire(specifier));
  mod._compile(compiled.outputText, filename);
  return mod.exports;
}

test('#16 WEB-RDY-08: loadUhmOpenMlsWasm cache-busts /openmls_wasm.js using verified wasm_sha256', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../src/lib/openmls.ts'), 'utf8');
  assert.doesNotMatch(
    src,
    /new URL\(['"`]\/openmls_wasm\.js['"`],\s*window\.location\.origin\)/,
    'must never import bare unhashed /openmls_wasm.js (nginx max-age=31536000 traps stale glue)',
  );
  assert.match(src, /buildOpenMlsModuleUrl/, 'must expose deterministic cache-busting module URL builder');

  const mod = loadTsModule('../src/lib/openmls.ts', {
    '@/utils/mlsRepairDiagnostics': { instrumentMlsExternalJoin: () => {} },
  });
  assert.equal(typeof mod.buildOpenMlsModuleUrl, 'function');
  const urlA = mod.buildOpenMlsModuleUrl('https://uhm-chat.ermis.network', 'a'.repeat(64), '2026-12-16T10:12:30.778Z');
  const urlB = mod.buildOpenMlsModuleUrl('https://uhm-chat.ermis.network', 'b'.repeat(64), '2026-12-16T10:12:30.778Z');
  const urlC = mod.buildOpenMlsModuleUrl('https://uhm-chat.ermis.network', 'a'.repeat(64), '2026-12-18T11:00:00.000Z');
  assert.ok(urlA.startsWith('https://uhm-chat.ermis.network/openmls_wasm.js?v='), `expected ?v= query param, got ${urlA}`);
  assert.notEqual(urlA, urlB, 'different wasm_sha256 must produce distinct cache-busted JS URL');
  assert.notEqual(urlA, urlC, 'different generated_at must produce distinct cache-busted JS URL');
});

test('#17 WEB-RDY-08: App.tsx stabilizes navigateRef so route changes never trigger double bootstrapSession', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../src/App.tsx'), 'utf8');
  assert.match(src, /navigateRef\s*=\s*useRef\(navigate\)/, 'App.tsx must hold navigate in a ref');
  const authFailedBlock = src.slice(src.indexOf('const handleAuthRefreshFailed = useCallback'), src.indexOf('const bootstrapSession = useCallback'));
  assert.doesNotMatch(authFailedBlock, /\[\s*[^\]]*\bnavigate\b[^\]]*\]/, 'handleAuthRefreshFailed deps must not include unstable navigate');
  const bootstrapBlock = src.slice(src.indexOf('const bootstrapSession = useCallback'), src.indexOf('const goToLogin = useCallback'));
  assert.doesNotMatch(bootstrapBlock, /\[\s*[^\]]*\bnavigate\b[^\]]*\]/, 'bootstrapSession deps must not include unstable navigate');
  const restoreIdx = src.indexOf('// Restore login session from localStorage on mount');
  assert.ok(restoreIdx > 0);
  const restoreBlock = src.slice(restoreIdx, src.indexOf('const handleLoginSuccess', restoreIdx));
  assert.doesNotMatch(restoreBlock, /\[\s*[^\]]*\bsavedTheme\b[^\]]*\]/, 'session restore effect must not depend on savedTheme');
  assert.match(src, /recordSupportError\(['"]e2ee_init['"]/, 'App.tsx must record sanitized e2ee_init failures');
});

test('#18 WEB-RDY-08: supportDiagnostics.recordSupportError captures LinkError/error_code with zero PII', () => {
  const diag = loadTsModule('../src/utils/supportDiagnostics.ts');
  assert.equal(typeof diag.recordSupportError, 'function');

  const linkErr = new WebAssembly.LinkError('Import #42 secret@example.com Bearer eyJhbGciOi.payload.sig');
  diag.recordSupportError('e2ee_init', linkErr);

  const codeErr = Object.assign(new Error('mls_artifact_mismatch'), { code: 'mls_artifact_mismatch' });
  diag.recordSupportError('e2ee_init', codeErr);

  const msgCodeErr = new Error('mls_artifact_unavailable');
  diag.recordSupportError('e2ee_init', msgCodeErr);

  const rawPiiErr = new Error('Failed for user alice@secret.com token=eyJhbGciOi.aaa.bbb');
  diag.recordSupportError('bootstrap', rawPiiErr);

  assert.equal(typeof diag.getSupportDiagnosticEventsForTest, 'function');
  const rows = diag.getSupportDiagnosticEventsForTest().map((line) => JSON.parse(line));
  assert.equal(rows.length, 4);

  assert.deepEqual(
    { area: rows[0].area, stage: rows[0].stage, error_name: rows[0].error_name, error_code: rows[0].error_code },
    { area: 'e2ee', stage: 'e2ee_init', error_name: 'LinkError', error_code: undefined },
  );
  assert.deepEqual(
    { area: rows[1].area, stage: rows[1].stage, error_name: rows[1].error_name, error_code: rows[1].error_code },
    { area: 'e2ee', stage: 'e2ee_init', error_name: 'Error', error_code: 'mls_artifact_mismatch' },
  );
  assert.deepEqual(
    { area: rows[2].area, stage: rows[2].stage, error_name: rows[2].error_name, error_code: rows[2].error_code },
    { area: 'e2ee', stage: 'e2ee_init', error_name: 'Error', error_code: 'mls_artifact_unavailable' },
  );
  assert.deepEqual(
    { area: rows[3].area, stage: rows[3].stage, error_name: rows[3].error_name, error_code: rows[3].error_code },
    { area: 'e2ee', stage: 'bootstrap', error_name: 'Error', error_code: undefined },
  );

  const serialized = JSON.stringify(rows);
  assert.ok(!serialized.includes('secret@example.com'), 'must never leak email');
  assert.ok(!serialized.includes('alice@secret.com'), 'must never leak email');
  assert.ok(!serialized.includes('eyJhbGciOi'), 'must never leak JWT');
});
