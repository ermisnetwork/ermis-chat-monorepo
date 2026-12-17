const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const { ChatProvider, getLastMessagePreview, RegularMessage } = require('../dist/index.cjs');

function mountUseChannelMessages({ initialMessages = [], storedMessages = [], encrypted = true } = {}) {
  const effects = [];
  const channelListeners = new Map();
  const clientListeners = new Map();
  let shown = [...initialMessages];
  let getMessagesCalls = 0;
  let loadMessagesCalls = 0;

  const subMap = (map, event, fn) => {
    let set = map.get(event);
    if (!set) map.set(event, (set = new Set()));
    set.add(fn);
    return { unsubscribe: () => set.delete(fn) };
  };

  const client = {
    userID: 'me',
    state: { users: {} },
    activeChannels: {},
    options: {},
    on: (event, fn) => subMap(clientListeners, event, fn),
    encryptionManager: {
      initialized: true,
      subscribeE2eeState: () => ({ unsubscribe: () => {} }),
      ensureChannelReady: async () => ({ status: 'ready' }),
      getE2eeState: () => ({ state: 'ready' }),
      storage: {
        getMessages: async () => {
          getMessagesCalls += 1;
          return storedMessages;
        },
        loadMessages: async (ids) => {
          loadMessagesCalls += 1;
          const map = new Map();
          for (const msg of storedMessages) {
            if (ids.includes(msg.id)) map.set(msg.id, msg);
          }
          return map;
        },
      },
    },
  };

  const channel = {
    cid: 'team:pf-react-1',
    type: 'team',
    id: 'pf-react-1',
    data: { mls_enabled: encrypted },
    state: {
      latestMessages: [...initialMessages],
      read: {},
      membership: { channel_role: 'member' },
      hiddenMessageSeqs: new Set(),
    },
    getClient: () => client,
    on: (event, fn) => subMap(channelListeners, event, fn),
    query: async () => ({ messages: channel.state.latestMessages }),
    markRead: async () => {},
  };
  client.activeChannels[channel.cid] = channel;

  const reactShim = {
    useCallback: (fn) => fn,
    useRef: (value) => ({ current: value }),
    useLayoutEffect: (fn) => fn(),
    useEffect: (fn) => effects.push(fn),
  };

  const moduleOut = { exports: {} };
  const filename = path.join(__dirname, '../src/hooks/useChannelMessages.ts');
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;

  vm.runInNewContext(
    code,
    {
      exports: moduleOut.exports,
      module: moduleOut,
      require: (name) => {
        if (name === 'react') return reactShim;
        if (name === './channelLatestPage') {
          return {
            hasLatestPage: () => true,
            markLatestPage: () => {},
            queryLatestPage: async () => channel.state.latestMessages,
          };
        }
        if (name === './useChatCore') return { useChatCore: () => ({ client, activeChannel: channel }) };
        if (name === './useChatMessages') {
          return {
            useChatMessages: () => ({
              syncMessages: () => {
                shown = [...channel.state.latestMessages];
              },
              setMessages: (value) => {
                shown = typeof value === 'function' ? value(shown) : value;
              },
              setReadState: () => {},
              setChannelE2eeRepairing: () => {},
            }),
          };
        }
        if (name === '../channelRoleUtils') return { isPendingMember: () => false };
        if (name === '../messageTypeUtils') {
          return {
            isDeletedMessage: (m) => m?.display_type === 'deleted' || m?.type === 'deleted',
            isUnavailableDisplayMessage: (m) => m?.display_type === 'unavailable',
            MESSAGE_TYPES: { DELETED: 'deleted' },
            MESSAGE_DISPLAY_TYPES: { DELETED: 'deleted' },
          };
        }
        throw new Error(`Unexpected import: ${name}`);
      },
      console,
      setTimeout: () => 0,
      clearTimeout: () => {},
      requestAnimationFrame: () => 0,
      Promise,
      Map,
      Set,
      WeakMap,
      WeakSet,
      JSON,
      Date,
      Number,
      Array,
    },
    { filename },
  );

  moduleOut.exports.useChannelMessages({
    scrollToBottom: () => {},
    followBottomAfterRender: () => {},
    jumpingRef: { current: false },
    isAtBottomRef: { current: true },
  });

  const cleanups = effects.map((fn) => fn());
  return {
    channel,
    client,
    getShown: () => shown,
    getIdbReadCounts: () => ({ getMessagesCalls, loadMessagesCalls }),
    resetIdbReadCounts: () => {
      getMessagesCalls = 0;
      loadMessagesCalls = 0;
    },
    emitChannel: (type, event = {}) => {
      for (const fn of channelListeners.get(type) || []) fn({ type, cid: channel.cid, ...event });
    },
    emitClient: (type, event = {}) => {
      for (const fn of clientListeners.get(type) || []) fn({ type, cid: channel.cid, ...event });
    },
    unmount: () => cleanups.forEach((c) => c?.()),
  };
}

function mountUseChannelListUpdates(initialChannels) {
  const listeners = new Map();
  const refs = [];
  const effects = [];
  let cursor = 0;
  let rows = initialChannels;
  let writes = 0;
  const client = {
    userID: 'me',
    activeChannels: Object.fromEntries(initialChannels.map((c) => [c.cid, c])),
    on(type, fn) {
      let set = listeners.get(type);
      if (!set) listeners.set(type, (set = new Set()));
      set.add(fn);
      return { unsubscribe: () => set.delete(fn) };
    },
    channel(type, id) {
      return client.activeChannels[`${type}:${id}`];
    },
  };
  const reactShim = {
    useRef(value) {
      const index = cursor++;
      return (refs[index] ||= { current: value });
    },
    useEffect(fn, deps) {
      const index = cursor++;
      if (!effects[index] || deps.some((v, i) => v !== effects[index][i])) {
        effects[index] = deps;
        fn();
      }
    },
  };
  const mod = { exports: {} };
  const filename = path.join(__dirname, '../src/hooks/useChannelListUpdates.ts');
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const setRows = (update) => {
    const next = typeof update === 'function' ? update(rows) : update;
    if (next !== rows) {
      rows = next;
      writes += 1;
    }
  };
  vm.runInNewContext(
    code,
    {
      exports: mod.exports,
      module: mod,
      Date,
      setTimeout,
      setInterval,
      clearInterval,
      console,
      require(name) {
        if (name === 'react') return reactShim;
        if (name === './useChatCore') return { useChatCore: () => ({ client, activeChannel: null, setActiveChannel: () => {} }) };
        if (name === '../channelTypeUtils') return { isDirectChannel: () => false, isGroupChannel: () => true };
        if (name === '../channelRoleUtils') return { isPendingMember: () => false };
        if (name === '../channelListActivity') {
          const file = path.join(__dirname, '../src/channelListActivity.ts');
          const actMod = { exports: {} };
          const actCode = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS },
          }).outputText;
          vm.runInNewContext(actCode, { exports: actMod.exports, module: actMod, Date });
          return actMod.exports;
        }
        throw new Error(name);
      },
    },
    { filename },
  );
  const render = () => {
    cursor = 0;
    mod.exports.useChannelListUpdates(rows, setRows, undefined, true);
  };
  render();
  return {
    emit: (type, event = {}) => {
      for (const fn of listeners.get(type) || []) fn({ type, ...event });
    },
    render,
    writes: () => writes,
    rows: () => rows,
  };
}

test('useChannelMessages Option A: ignores pending raw ciphertexts, direct-pushes decrypted batches without IDB re-read, and renders terminal unavailable', async () => {
  const initialDecrypted = {
    id: 'msg-1',
    cid: 'team:pf-react-1',
    content_type: 'standard',
    text: 'Initial plaintext',
    msg_seq: 1,
    created_at: new Date('2026-12-01T00:01:00Z'),
  };
  const pendingCipher = {
    id: 'msg-pending-2',
    cid: 'team:pf-react-1',
    content_type: 'mls',
    mls_ciphertext: new Uint8Array([1, 2, 3]),
    text: '',
    attachments: [],
    msg_seq: 2,
    created_at: new Date('2026-12-01T00:02:00Z'),
  };
  const terminalUnavailable = {
    id: 'msg-terminal-3',
    cid: 'team:pf-react-1',
    content_type: 'mls',
    e2ee_status: 'unavailable',
    text: '',
    attachments: [],
    msg_seq: 3,
    created_at: new Date('2026-12-01T00:03:00Z'),
  };

  const h = mountUseChannelMessages({
    initialMessages: [initialDecrypted, pendingCipher, terminalUnavailable],
    storedMessages: [initialDecrypted],
  });
  await new Promise((r) => setImmediate(r));

  // Initial mergeAndFilterE2eeMessages filters out pendingCipher, keeps initialDecrypted and terminalUnavailable
  assert.deepEqual(
    h.getShown().map((m) => ({ id: m.id, e2ee_status: m.e2ee_status, text: m.text })),
    [
      { id: 'msg-1', e2ee_status: undefined, text: 'Initial plaintext' },
      { id: 'msg-terminal-3', e2ee_status: 'unavailable', text: '' },
    ],
  );

  h.resetIdbReadCounts();

  // 1. Realtime raw ciphertext on message.new -> completely ignored, zero IDB reads, zero skeleton
  h.emitChannel('message.new', {
    message: {
      id: 'msg-rt-4',
      cid: 'team:pf-react-1',
      content_type: 'mls',
      mls_ciphertext: new Uint8Array([4, 5]),
      text: '',
      attachments: [],
      msg_seq: 4,
      created_at: new Date('2026-12-01T00:04:00Z'),
    },
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(h.getShown().some((m) => m.id === 'msg-rt-4'), false);
  assert.deepEqual(h.getIdbReadCounts(), { getMessagesCalls: 0, loadMessagesCalls: 0 });

  // 2. Direct Push via e2ee.message_decrypted -> appears immediately, zero IDB re-reads
  h.emitClient('e2ee.message_decrypted', {
    message: {
      id: 'msg-rt-4',
      cid: 'team:pf-react-1',
      content_type: 'standard',
      text: 'Direct realtime plaintext',
      msg_seq: 4,
      created_at: new Date('2026-12-01T00:04:00Z'),
    },
  });
  assert.equal(h.getShown().find((m) => m.id === 'msg-rt-4')?.text, 'Direct realtime plaintext');
  assert.deepEqual(h.getIdbReadCounts(), { getMessagesCalls: 0, loadMessagesCalls: 0 });

  // 3. Direct Push via e2ee.post_join_sync carrying event.messages -> merges directly WITHOUT redundant IDB re-read!
  h.emitClient('e2ee.post_join_sync', {
    messages: [
      {
        id: 'msg-sync-5',
        cid: 'team:pf-react-1',
        content_type: 'standard',
        text: 'Direct sync batch plaintext',
        msg_seq: 5,
        created_at: new Date('2026-12-01T00:05:00Z'),
      },
    ],
  });
  assert.equal(h.getShown().find((m) => m.id === 'msg-sync-5')?.text, 'Direct sync batch plaintext');
  assert.deepEqual(
    h.getIdbReadCounts(),
    { getMessagesCalls: 0, loadMessagesCalls: 0 },
    'e2ee.post_join_sync with event.messages MUST NOT trigger a redundant syncStoredE2eeMessages IDB re-read',
  );

  // 4. e2ee.message_terminal_unavailable -> adds terminal placeholder, never overwrites decrypted plaintext
  h.emitClient('e2ee.message_terminal_unavailable', {
    messages: [
      {
        id: 'msg-terminal-6',
        cid: 'team:pf-react-1',
        content_type: 'mls',
        e2ee_status: 'unavailable',
        text: '',
        msg_seq: 6,
        created_at: new Date('2026-12-01T00:06:00Z'),
      },
      {
        // Attempt to overwrite already-decrypted msg-1 must be ignored
        id: 'msg-1',
        cid: 'team:pf-react-1',
        content_type: 'mls',
        e2ee_status: 'unavailable',
        text: '',
        msg_seq: 1,
        created_at: new Date('2026-12-01T00:01:00Z'),
      },
    ],
  });
  assert.equal(h.getShown().find((m) => m.id === 'msg-terminal-6')?.e2ee_status, 'unavailable');
  assert.equal(h.getShown().find((m) => m.id === 'msg-1')?.text, 'Initial plaintext');
  assert.equal(h.getShown().find((m) => m.id === 'msg-1')?.e2ee_status, undefined);

  h.unmount();
});

test('MessageRenderers RegularMessage renders encryptedMessageUnavailableLabel for e2ee_status === unavailable', () => {
  const stubClient = {
    userID: 'me',
    state: { users: {} },
    on: () => {},
    off: () => {},
  };
  const renderPlaceholder = (message, labels = {}) =>
    renderToStaticMarkup(
      React.createElement(
        ChatProvider,
        { client: stubClient },
        React.createElement(RegularMessage, {
          message,
          isOwnMessage: false,
          ...labels,
        }),
      ),
    );

  const unavailableHtml = renderPlaceholder(
    {
      id: 'term-1',
      content_type: 'mls',
      e2ee_status: 'unavailable',
      text: '',
      attachments: [],
    },
    { encryptedMessageUnavailableLabel: 'Tin nhắn mã hoá không khả dụng' },
  );
  assert.ok(
    unavailableHtml.includes('Tin nhắn mã hoá không khả dụng'),
    `expected localized unavailable label, got: ${unavailableHtml}`,
  );

  const defaultUnavailableHtml = renderPlaceholder({
    id: 'term-2',
    content_type: 'mls',
    e2ee_status: 'unavailable',
    text: '',
    attachments: [],
  });
  assert.ok(
    defaultUnavailableHtml.includes('Encrypted message unavailable'),
    `expected default unavailable label, got: ${defaultUnavailableHtml}`,
  );
});

test('Channel list preview stability: getLastMessagePreview & useChannelListUpdates never overwrite preview with pending ciphertext and update on decrypt/terminal', () => {
  const prevDecrypted = {
    id: 'm1',
    content_type: 'standard',
    text: 'Last decrypted message',
    created_at: new Date('2026-12-01T00:01:00Z'),
    user: { id: 'alice', name: 'Alice' },
  };
  const pendingCipher = {
    id: 'm2',
    content_type: 'mls',
    mls_ciphertext: new Uint8Array([1, 2]),
    text: '',
    attachments: [],
    created_at: new Date('2026-12-01T00:02:00Z'),
    user: { id: 'alice', name: 'Alice' },
  };
  const terminalMsg = {
    id: 'm3',
    content_type: 'mls',
    mls_ciphertext: new Uint8Array([3, 4]),
    e2ee_status: 'unavailable',
    text: '',
    attachments: [],
    created_at: new Date('2026-12-01T00:03:00Z'),
    user: { id: 'alice', name: 'Alice' },
  };

  // Empty E2EE channel returns '' instead of flashing "Encrypted message"
  assert.equal(
    getLastMessagePreview(
      { data: { mls_enabled: true }, state: { latestMessages: [] }, getClient: () => ({ state: { users: {} } }) },
      'me',
      { encryptedMessageLabel: 'Encrypted message', encryptedMessageUnavailableLabel: 'Encrypted message unavailable' },
    ).text,
    '',
  );

  // Pending raw ciphertext after a decrypted message keeps the decrypted preview
  assert.equal(
    getLastMessagePreview(
      { data: { mls_enabled: true }, state: { latestMessages: [prevDecrypted, pendingCipher] }, getClient: () => ({ state: { users: {} } }) },
      'me',
      { encryptedMessageLabel: 'Encrypted message', encryptedMessageUnavailableLabel: 'Encrypted message unavailable' },
    ).text,
    'Last decrypted message',
  );

  // Confirmed terminal unavailable message shows encryptedMessageUnavailableLabel (Option A)
  assert.equal(
    getLastMessagePreview(
      { data: { mls_enabled: true }, state: { latestMessages: [prevDecrypted, terminalMsg] }, getClient: () => ({ state: { users: {} } }) },
      'me',
      { encryptedMessageLabel: 'Encrypted message', encryptedMessageUnavailableLabel: 'Encrypted message unavailable' },
    ).text,
    'Encrypted message unavailable',
  );

  // useChannelListUpdates ignores raw pending ciphertext on message.new and updates cleanly on e2ee.message_decrypted / e2ee.message_terminal_unavailable
  const ch = {
    cid: 'team:list-1',
    data: { mls_enabled: true },
    state: { last_message_at: new Date('2026-12-01T00:01:00Z'), latestMessages: [prevDecrypted] },
  };
  const listView = mountUseChannelListUpdates([ch]);
  const writesBefore = listView.writes();

  listView.emit('message.new', { cid: ch.cid, user: { id: 'alice' }, message: pendingCipher });
  assert.equal(listView.writes(), writesBefore, 'raw pending ciphertext on message.new must not flush channel list');

  ch.state.latestMessages = [
    prevDecrypted,
    { ...pendingCipher, content_type: 'standard', text: 'Decrypted live message' },
  ];
  listView.emit('e2ee.message_decrypted', { cid: ch.cid });
  assert.equal(listView.writes(), writesBefore + 1, 'e2ee.message_decrypted must publish updated plaintext preview');
  listView.render();

  ch.state.latestMessages = [...ch.state.latestMessages, terminalMsg];
  listView.emit('e2ee.message_terminal_unavailable', { cid: ch.cid });
  assert.equal(
    listView.writes(),
    writesBefore + 2,
    'e2ee.message_terminal_unavailable must publish Option A unavailable preview',
  );
});

function mountUseTopicGroupUpdates(parentChannel, currentUserId, options) {
  let stateVal = 0;
  const reactShim = {
    useState: (init) => [stateVal, (fn) => { stateVal = typeof fn === 'function' ? fn(stateVal) : fn; }],
    useCallback: (fn) => fn,
    useEffect: () => {},
    useMemo: (fn) => fn(),
  };
  const mod = { exports: {} };
  const filename = path.join(__dirname, '../src/hooks/useTopicGroupUpdates.ts');
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const client = parentChannel.getClient();
  vm.runInNewContext(
    code,
    {
      exports: mod.exports,
      module: mod,
      Date,
      console,
      require(name) {
        if (name === 'react') return { default: reactShim, ...reactShim };
        if (name === './useChatCore') return { useChatCore: () => ({ client, activeChannel: null }) };
        if (name === '../channelRoleUtils') return { isPendingMember: () => false, isSkippedMember: () => false };
        if (name === '../channelTypeUtils') return { isDirectChannel: () => false };
        if (name === '../utils') return { getLastMessagePreview };
        if (name === '@ermis-network/ermis-chat-sdk') return {};
        if (name === '../channelListActivity') {
          const file = path.join(__dirname, '../src/channelListActivity.ts');
          const actMod = { exports: {} };
          const actCode = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS },
          }).outputText;
          vm.runInNewContext(actCode, { exports: actMod.exports, module: actMod, Date });
          return actMod.exports;
        }
        throw new Error(`Unexpected import: ${name}`);
      },
    },
    { filename },
  );
  return mod.exports.useTopicGroupUpdates(parentChannel, currentUserId, options);
}

test('Sidebar Option A: pending-only channels never emit Encrypted message and useTopicGroupUpdates skips pending-only newest sub-topic', () => {
  const labels = {
    encryptedMessageLabel: 'Encrypted message',
    encryptedMessageUnavailableLabel: 'Encrypted message unavailable',
  };
  const pendingCipher = (id, iso) => ({
    id,
    content_type: 'mls',
    mls_ciphertext: new Uint8Array([9, 8, 7]),
    text: '',
    attachments: [],
    created_at: new Date(iso),
    user: { id: 'alice', name: 'Alice' },
  });
  const plainMsg = (id, text, iso) => ({
    id,
    content_type: 'standard',
    text,
    created_at: new Date(iso),
    user: { id: 'alice', name: 'Alice' },
  });

  assert.equal(
    getLastMessagePreview(
      {
        data: { mls_enabled: true },
        state: { latestMessages: [pendingCipher('p1', '2026-12-01T00:05:00Z')] },
        getClient: () => ({ state: { users: {} } }),
      },
      'me',
      labels,
    ).text,
    '',
  );

  const activeChannels = {};
  const client = { userID: 'me', state: { users: {} }, activeChannels, on: () => ({ unsubscribe: () => {} }) };
  const mkTopic = (cid, name, latestMessages, lastAt) => {
    const ch = {
      cid,
      data: { mls_enabled: true, name, parent_cid: 'team:parent-1' },
      state: { latestMessages, last_message_at: lastAt ? new Date(lastAt) : undefined, unreadCount: 0 },
      getClient: () => client,
      on: () => ({ unsubscribe: () => {} }),
    };
    activeChannels[cid] = ch;
    return ch;
  };
  const topicOlderDecrypted = mkTopic(
    'topic:older',
    'General Ops',
    [plainMsg('m-old', 'Decrypted sibling text', '2026-12-01T00:02:00Z')],
    '2026-12-01T00:02:00Z',
  );
  const topicNewerPending = mkTopic(
    'topic:newer',
    'Syncing Topic',
    [pendingCipher('m-new-pending', '2026-12-01T00:05:00Z')],
    '2026-12-01T00:05:00Z',
  );
  const parent = {
    cid: 'team:parent-1',
    data: { mls_enabled: true, name: 'Parent' },
    state: {
      latestMessages: [pendingCipher('m-parent-pending', '2026-12-01T00:01:00Z')],
      last_message_at: new Date('2026-12-01T00:01:00Z'),
      topics: [topicOlderDecrypted, topicNewerPending],
      unreadCount: 0,
    },
    getClient: () => client,
    on: () => ({ unsubscribe: () => {} }),
  };
  activeChannels[parent.cid] = parent;

  const withSibling = mountUseTopicGroupUpdates(parent, 'me', labels);
  assert.equal(withSibling.latestMessagePreview?.text, 'Decrypted sibling text');
  assert.equal(withSibling.latestMessagePreview?.sourceName, 'General Ops');

  topicOlderDecrypted.state.latestMessages = [pendingCipher('m-old-pending', '2026-12-01T00:02:00Z')];
  const allPending = mountUseTopicGroupUpdates(parent, 'me', labels);
  assert.equal(allPending.latestMessagePreview, null);
});
