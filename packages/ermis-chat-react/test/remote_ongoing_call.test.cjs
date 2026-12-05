const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const CallAction = {
  CREATE_CALL: 'create-call',
  ACCEPT_CALL: 'accept-call',
  CONNECT_CALL: 'connect-call',
  UPGRADE_CALL: 'upgrade-call',
  END_CALL: 'end-call',
  REJECT_CALL: 'reject-call',
  MISS_CALL: 'miss-call',
  HEALTH_CALL: 'health-call',
};

function createHarness({ userID = 'user-b', sessionId = 'web-session-1' } = {}) {
  const source = fs.readFileSync(
    path.join(__dirname, '../src/components/ErmisCallProvider.tsx'),
    'utf8',
  );
  const marker = '// Track ongoing calls active on another device of the same user';
  const start = source.indexOf(marker);
  const end = source.indexOf('  useEffect(() => {\n    if (!client || !sessionId) return;\n\n    // Create new call node', start);
  assert.ok(start > 0 && end > start, 'Could not locate remoteOngoingCalls effect in ErmisCallProvider.tsx');

  const listeners = new Map();
  let remoteOngoingCalls = {};
  const pendingRemoteCallsRef = { current: new Map() };
  const localActiveCallCidRef = { current: '' };
  let cleanup;

  const client = {
    userID,
    on(name, cb) {
      const bucket = listeners.get(name) || new Set();
      bucket.add(cb);
      listeners.set(name, bucket);
      return { unsubscribe: () => bucket.delete(cb) };
    },
  };

  const setRemoteOngoingCalls = (updater) => {
    remoteOngoingCalls = typeof updater === 'function' ? updater(remoteOngoingCalls) : updater;
  };

  const code = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;

  vm.runInNewContext(code, {
    client,
    sessionId,
    CallAction,
    pendingRemoteCallsRef,
    localActiveCallCidRef,
    setRemoteOngoingCalls,
    useEffect: (fn) => {
      cleanup = fn();
    },
  });

  return {
    emit(name, payload) {
      for (const cb of listeners.get(name) || []) cb(payload);
    },
    get remoteOngoingCalls() {
      return JSON.parse(JSON.stringify(remoteOngoingCalls));
    },
    setLocalActiveCid(cid) {
      localActiveCallCidRef.current = cid;
    },
    cleanup() {
      cleanup?.();
    },
  };
}

test('ios-005: tracks incoming voice call answered on another device, upgrades to video, and clears on end', () => {
  const h = createHarness({ userID: 'user-b', sessionId: 'web-session-1' });
  const cid = 'messaging:dm-1';
  const callId = 'call-101';

  h.emit('signal', {
    action: CallAction.CREATE_CALL,
    call_id: callId,
    cid,
    user_id: 'user-a',
    session_id: 'caller-session',
    is_video: false,
  });
  assert.deepEqual(h.remoteOngoingCalls, {});

  h.emit('signal', {
    action: CallAction.ACCEPT_CALL,
    call_id: callId,
    cid,
    user_id: 'user-b',
    session_id: 'android-session-2',
  });
  assert.deepEqual(h.remoteOngoingCalls[cid], { callId, cid, isVideo: false });

  h.emit('signal', {
    action: CallAction.UPGRADE_CALL,
    call_id: callId,
    cid,
    user_id: 'user-b',
    session_id: 'android-session-2',
  });
  assert.deepEqual(h.remoteOngoingCalls[cid], { callId, cid, isVideo: true });

  h.emit('signal', {
    action: CallAction.END_CALL,
    call_id: callId,
    cid,
    user_id: 'user-a',
    session_id: 'caller-session',
  });
  assert.deepEqual(h.remoteOngoingCalls, {});
  h.cleanup();
});

test('ios-005: tracks outgoing call started on another device once peer accepts and clears on message.updated ended signal', () => {
  const h = createHarness({ userID: 'user-b', sessionId: 'web-session-1' });
  const cid = 'messaging:dm-2';
  const callId = 'call-202';

  h.emit('signal', {
    action: CallAction.CREATE_CALL,
    call_id: callId,
    cid,
    user_id: 'user-b',
    session_id: 'ios-session-3',
    is_video: true,
  });
  h.emit('signal', {
    action: CallAction.ACCEPT_CALL,
    call_id: callId,
    cid,
    user_id: 'user-a',
    session_id: 'peer-session',
  });
  assert.deepEqual(h.remoteOngoingCalls[cid], { callId, cid, isVideo: true });

  h.emit('message.updated', {
    cid,
    message: { id: callId, type: 'signal', text: '7 user-b user-a 12000' },
  });
  assert.deepEqual(h.remoteOngoingCalls, {});
  h.cleanup();
});

test('ios-005: accepting on the current web session never marks a remote-device call', () => {
  const h = createHarness({ userID: 'user-b', sessionId: 'web-session-1' });
  const cid = 'messaging:dm-3';
  const callId = 'call-303';

  h.emit('signal', {
    action: CallAction.CREATE_CALL,
    call_id: callId,
    cid,
    user_id: 'user-a',
    session_id: 'peer-session',
    is_video: false,
  });
  h.emit('signal', {
    action: CallAction.ACCEPT_CALL,
    call_id: callId,
    cid,
    user_id: 'user-b',
    session_id: 'web-session-1',
    is_video: false,
  });
  assert.deepEqual(h.remoteOngoingCalls, {});
  h.cleanup();
});
