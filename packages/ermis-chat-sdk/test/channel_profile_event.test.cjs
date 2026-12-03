const assert = require('node:assert/strict');
const test = require('node:test');

const { ErmisChat, parseSystemMessage } = require('../dist/index.cjs');

for (const [label, flag, memberId, expected] of [
  ['missing top-level MLS flag', undefined, 'current-user', 1],
  ['explicit false MLS flag', false, 'current-user', 0],
  ['foreign membership', undefined, 'foreign-user', 0],
]) {
  test(`invite acceptance uses established channel MLS scope: ${label}`, async () => {
    const client = ErmisChat.getInstance('api-key', 'project-id', 'https://chat.example.test', {browser:false});
    client.userID = 'current-user'; client.user = {id:'current-user'};
    client.state.users[memberId] = {id:memberId};
    const channel = client.channel('team', 'invite-' + label.replaceAll(' ', '-'));
    channel.data = {cid:channel.cid, mls_enabled:true, member_count:1};
    let calls = 0;
    client.encryptionManager = {initialized:true, ensureChannelReady:async(type,id,cid,options) => {
      calls++; assert.equal(cid,channel.cid); assert.equal(options.source,'invite_accepted');
      assert.equal(channel.state.membership.channel_role,'member');
    }, isRecoveryVaultUnlocked:()=>false};
    await channel._handleChannelEvent({type:'notification.invite_accepted',cid:channel.cid,
      ...(flag === undefined ? {} : {mls_enabled:flag}),member:{user_id:memberId,channel_role:'member',user:{id:memberId}}});
    await Promise.resolve();
    assert.equal(calls,expected);
    client.encryptionManager = undefined;
  });
}

test('direct channel profile survives an E2EE channel.updated payload without display metadata', async () => {
  const client = ErmisChat.getInstance('api-key', 'project-id', 'https://chat.example.test', {
    browser: false,
  });
  client.userID = 'current-user';
  client.user = { id: 'current-user', name: 'Current User' };

  const channel = client.channel('messaging', 'direct-channel');
  channel.data = {
    cid: channel.cid,
    id: channel.id,
    type: channel.type,
    name: 'friend@example.test',
    image: 'https://cdn.example.test/friend.png',
  };
  channel.state.members = {
    'current-user': {
      user_id: 'current-user',
      user: client.user,
    },
    friend: {
      user_id: 'friend',
      user: {
        id: 'friend',
        name: 'friend@example.test',
        avatar: 'https://cdn.example.test/friend.png',
      },
    },
  };

  await channel._handleChannelEvent({
    type: 'channel.updated',
    cid: channel.cid,
    channel: {
      cid: channel.cid,
      id: channel.id,
      type: channel.type,
      name: '',
      image: '',
      mls_enabled: true,
      mls_epoch: 1,
    },
  });

  assert.equal(channel.data.name, 'friend@example.test');
  assert.equal(channel.data.image, 'https://cdn.example.test/friend.png');
  assert.equal(channel.data.mls_enabled, true);
  assert.equal(channel.data.mls_epoch, 1);
});

test('team Accept updates the count once and a delayed Decline preserves the new invitation', async () => {
  const client = new ErmisChat('api-key', 'project-id', 'https://chat.example.test', {browser: false});
  client.userID = 'owner';
  client.user = {id: 'owner'};
  client.queryUser = async (id) => ({id, name: 'Invitee'});
  const channel = client.channel('team', 'invite-test');
  const pending = {user_id: 'invitee', user: {id: 'invitee'}, channel_role: 'pending', created_at: '2026-12-01T00:00:02Z'};
  channel.data = {member_count: 1, members: [pending]};
  channel.state.members = {invitee: pending};
  await channel._handleChannelEvent({type: 'notification.invite_rejected', cid: channel.cid,
    member: {...pending}, created_at: '2026-12-01T00:00:01Z'});
  assert.deepEqual(channel.state.members.invitee, pending);
  for (let i = 0; i < 2; i++) {
    await channel._handleChannelEvent({type: 'notification.invite_accepted', cid: channel.cid,
      member: {...pending, channel_role: 'member'}, created_at: '2026-12-01T00:00:03Z'});
  }
  assert.equal(channel.data.member_count, 2);
  assert.equal(channel.data.members.length, 1);
  assert.equal(channel.state.members.invitee.channel_role, 'member');
});

test('Decline renders a cached profile or localized member label', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const translations = {declined: '{{user}} từ chối lời mời', userFallback: 'Thành viên'};
  assert.equal(parseSystemMessage(`11 ${id}`, {[id]: 'Minh'}, translations), 'Minh từ chối lời mời');
  assert.equal(parseSystemMessage(`11 ${id}`, {}, translations), 'Thành viên từ chối lời mời');
});

test('Leave renders a cached profile or localized member label after the roster entry is gone', () => {
  const userId = '00000000-0000-4000-8000-000000000001';
  const translations = {left: '{{user}} đã rời nhóm', userFallback: 'Thành viên'};
  assert.equal(parseSystemMessage(`12 ${userId}`, {[userId]: 'Minh'}, translations), 'Minh đã rời nhóm');
  assert.equal(parseSystemMessage(`12 ${userId}`, {}, translations), 'Thành viên đã rời nhóm');
});
