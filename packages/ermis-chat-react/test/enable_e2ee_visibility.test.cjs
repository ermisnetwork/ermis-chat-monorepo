const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function loadRoleUtils() {
  const filePath = path.join(__dirname, '../src/channelRoleUtils.ts');
  const source = fs.readFileSync(filePath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(transpiled, {
    exports: mod.exports,
    module: mod,
    require: (id) => {
      if (id === './channelTypeUtils') return { isDirectChannel: () => false };
      throw new Error(`Unexpected require: ${id}`);
    },
  });
  return mod.exports;
}

test('canEnableChannelE2ee allows Owner/Admin on non-E2EE DM & Group and rejects moder/member/pending/topic/already-E2EE', () => {
  const { canEnableChannelE2ee, CHANNEL_ROLES } = loadRoleUtils();

  // Accepted DM (both sides owner) and Group owner
  assert.equal(canEnableChannelE2ee({ currentUserRole: CHANNEL_ROLES.OWNER, isTopic: false, isE2ee: false }), true);
  assert.equal(canEnableChannelE2ee({ currentUserRole: 'admin', isTopic: false, isE2ee: false }), true);

  // Bellboy POST /enable requires Owner/Admin -> moderator must NOT see Enable E2EE
  assert.equal(canEnableChannelE2ee({ currentUserRole: CHANNEL_ROLES.MODERATOR, isTopic: false, isE2ee: false }), false);
  assert.equal(
    canEnableChannelE2ee({
      currentUserRole: CHANNEL_ROLES.MODERATOR,
      createdById: 'user-a',
      currentUserId: 'user-a',
      isTopic: false,
      isE2ee: false,
    }),
    false,
  );

  // Member, pending, skipped -> false
  assert.equal(canEnableChannelE2ee({ currentUserRole: CHANNEL_ROLES.MEMBER, isTopic: false, isE2ee: false }), false);
  assert.equal(canEnableChannelE2ee({ currentUserRole: CHANNEL_ROLES.PENDING, isTopic: false, isE2ee: false }), false);
  assert.equal(canEnableChannelE2ee({ currentUserRole: CHANNEL_ROLES.SKIPPED, isTopic: false, isE2ee: false }), false);

  // Topic or already E2EE -> false
  assert.equal(canEnableChannelE2ee({ currentUserRole: CHANNEL_ROLES.OWNER, isTopic: true, isE2ee: false }), false);
  assert.equal(canEnableChannelE2ee({ currentUserRole: CHANNEL_ROLES.OWNER, isTopic: false, isE2ee: true }), false);

  // Unhydrated role fallback for creator only
  assert.equal(
    canEnableChannelE2ee({
      currentUserRole: undefined,
      createdById: 'user-a',
      currentUserId: 'user-a',
      isTopic: false,
      isE2ee: false,
    }),
    true,
  );
  assert.equal(
    canEnableChannelE2ee({
      currentUserRole: undefined,
      createdById: 'user-b',
      currentUserId: 'user-a',
      isTopic: false,
      isE2ee: false,
    }),
    false,
  );
});

test('ChannelInfo.tsx wires canEnableChannelE2ee instead of canManageChannel for onEnableE2ee', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '../src/components/ChannelInfo/ChannelInfo.tsx'),
    'utf8',
  );
  assert.match(source, /onEnableE2ee=\{canEnableChannelE2ee\(/);
  assert.doesNotMatch(source, /onEnableE2ee=\{[^}]*canManageChannel/);
});
