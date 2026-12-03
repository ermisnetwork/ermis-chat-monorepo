import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {indexedDB,IDBKeyRange} from 'fake-indexeddb';
import init,* as wasm from '../src/encryption/wasm/openmls_wasm.js';
const {EncryptionManager,IndexedDBEncryptionStorage,ErmisChat,sha256Hex}=createRequire(import.meta.url)('../dist/index.cjs');
globalThis.indexedDB=indexedDB;globalThis.IDBKeyRange=IDBKeyRange;
await init({module_or_path:fs.readFileSync(new URL('../src/encryption/wasm/openmls_wasm_bg.wasm',import.meta.url))});
let seq=0;
const latch=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
async function fixture(generation=0){
 const user='cleanup-'+(++seq),cid='team:'+user,other='team:other-'+seq,s=new IndexedDBEncryptionStorage(user),m=new EncryptionManager();
 Object.assign(m,{userId:user,deviceId:'device',storage:s,_injectedWasm:wasm,_wasmArtifactSha256:sha256Hex(fs.readFileSync(new URL('../src/encryption/wasm/openmls_wasm_bg.wasm',import.meta.url)))});await m._initWasm();await m._initIdentity();m.initialized=true;
 const id=new Uint8Array([43,seq]),group=generation ? wasm.Group.create_with_group_id(m.provider,m.identity,id) : wasm.Group.create_with_cid(m.provider,m.identity,cid),peer=wasm.Group.create_with_cid(m.provider,m.identity,other);
 for(const [key,g]of [[cid,group],[other,peer]]){m.groups.set(key,g);m._groupGenerations.set(key,{cid:key,group_generation:key===cid ? generation : 0,group_id:key===cid && generation ? id : null,current_epoch:0,status:'active',updated_at:1});await m._writeMlsMutation(key,null);}
 const membership={user_id:user,channel_role:'member',created_at:'2026-10-11T00:00:00Z'},channel={state:{members:{[user]:membership},membership},data:{}};
 m.client={baseURL:'http://fixture',activeChannels:{[cid]:channel}};m.e2eeClient={};
 const snapshots=[{event_id:'future',cid}],cursor={created_at:'2026-10-11T01:00:00Z',event_id:'safe'};
 await s.savePendingE2eeSnapshots(cid,snapshots);await s.saveScopeSyncCursor(cid,cursor);
 await s.saveExternalJoinReadiness({cid,status:'usable',updated_at:1});
 await s.saveChannelRepairState({scope_cid:cid,status:'repairing',updated_at:1});
 await s.savePendingEvictions({[cid]:['peer']});
 const kp=m.identity.key_package(m.provider),ref=kp.hash_ref(m.provider);kp.free();await m._saveEncryptionSyncCheckpoint();
 return {m,s,user,cid,other,group,p:m.provider,bytes:m.provider.to_bytes(),marker:m._groupGenerations.get(cid),channel,ref,snapshots,cursor,base:await s.loadProviderCheckpoint(user,'device')};
}
function abort(s){const old=s._writeProviderCheckpoint.bind(s);s._writeProviderCheckpoint=(tx,...args)=>{old(tx,...args);tx.abort();};return()=>s._writeProviderCheckpoint=old;}
async function restart(h){const m=new EncryptionManager();Object.assign(m,{userId:h.user,deviceId:'device',storage:new IndexedDBEncryptionStorage(h.user),_injectedWasm:wasm,_wasmArtifactSha256:sha256Hex(fs.readFileSync(new URL('../src/encryption/wasm/openmls_wasm_bg.wasm',import.meta.url)))});await m._initWasm();await m._initIdentity();await m._restoreGroupsLocally();return m;}
test('durable encrypted deletion revises global117of119 to117of118 before its target retires',async()=>{
 const h=await host(),p=h.c._sessionReadinessOwner().progress;
 const inventory=new Map(Array.from({length:117},(_,i)=>['team:ready-'+i,'team:ready-'+i]));
 inventory.set(h.cid,h.cid);inventory.set(h.other,h.other);
 p.finish(p.begin(),inventory,()=>{});
 for(let i=0;i<117;i++)p.record('team:ready-'+i,'ready');
 p.record(h.cid,'blocked');p.record(h.other,'blocked');
 assert.equal(p.snapshot().ready_channels,117);assert.equal(p.snapshot().total_channels,119);
 await h.c._dispatchMlsRemovalEvent({type:'channel.deleted',cid:h.cid,created_at:'2026-10-12T00:00:00Z'});
 assert.equal(p.snapshot().total_channels,118);assert.equal(p.snapshot().ready_channels,117);
 assert.equal(p.snapshot().blocked_channels,1);assert.equal(p.snapshot().status,'partial');
 assert.equal(h.c.activeChannels[h.cid],undefined);assert.equal(h.m.groups.has(h.cid),false);
 h.c._recordSessionReadiness(h.cid,'ready');
 assert.equal(p.snapshot().total_channels,118);assert.equal(p.snapshot().ready_channels,117);
});
for(const cap of ['mlsCleanupCheckpointVersion','providerCheckpointCASVersion','loadProviderCheckpoint','loadMlsCleanupState','saveMlsCleanupCheckpoint','verifyMlsCleanupCheckpoint'])test(`cleanup missing ${cap} refuses before active private deletion`,async()=>{
 const h=await fixture();h.s[cap]=undefined;await assert.rejects(h.m.leaveGroup(h.cid),e=>e.code==='client_upgrade_required');assert.equal(h.m.groups.get(h.cid),h.group);assert.deepEqual(h.p.to_bytes(),h.bytes);assert.equal(h.m._providerPersistenceUncertain,false);
});
test('actual cleanup preserves KP/other group/generation/snapshots/cursor/repair/cache and retires exact group durably',async()=>{
 const h=await fixture();await h.s.saveMessage({id:'history',cid:h.cid,text:'already decrypted',created_at:1});await h.m.leaveGroup(h.cid);
 assert.equal(h.m.groups.has(h.cid),false);assert.equal(h.m._groupGenerations.get(h.cid).status,'historical');assert.equal(h.m._groupGenerations.get(h.cid).group_generation,0);assert.equal(h.m.groups.get(h.other).epoch(),0n);
 assert.equal(h.m.identity.owns_key_package_ref(h.m.provider,h.ref),true);assert.deepEqual(await h.s.loadPendingE2eeSnapshots(h.cid),h.snapshots);assert.deepEqual(await h.s.loadScopeSyncCursor(h.cid),h.cursor);assert.ok(await h.s.loadChannelRepairState(h.cid));assert.deepEqual(await h.s.loadPendingEvictions(),{[h.cid]:['peer']});assert.equal((await h.s.loadMessage('history')).text,'already decrypted');assert.equal(await h.s.loadExternalJoinReadiness(h.cid),null);
 assert.deepEqual(h.m.provider.to_bytes(),await h.s.loadProviderState(h.user,'device'));assert.throws(()=>wasm.Group.load(h.m.provider,h.cid));
 const n=await restart(h);assert.equal(n.groups.has(h.cid),false);assert.equal(n._groupGenerations.get(h.cid).status,'historical');assert.equal(n.groups.get(h.other).epoch(),0n);assert.equal(n.identity.owns_key_package_ref(n.provider,h.ref),true);
});
test('native transaction abort retains active and every durable cleanup field',async()=>{const h=await fixture(),prior=await h.s.loadMlsCleanupState(h.cid),restore=abort(h.s);await assert.rejects(h.m.leaveGroup(h.cid),e=>e.checkpoint_outcome==='aborted');restore();assert.equal(h.m._activeProvider,h.p);assert.equal(h.m.groups.get(h.cid),h.group);assert.deepEqual(h.p.to_bytes(),h.bytes);assert.deepEqual(await h.s.loadMlsCleanupState(h.cid),prior);assert.deepEqual(await h.s.loadProviderCheckpoint(h.user,'device'),h.base);assert.equal(h.m._providerPersistenceUncertain,false);});
for(const mode of ['unknown','readback','metadata'])test(`cleanup committed ${mode} retains active and restart uses durable winner`,async()=>{
 const h=await fixture(),save=h.s.saveMlsCleanupCheckpoint.bind(h.s),verify=h.s.verifyMlsCleanupCheckpoint.bind(h.s);
 if(mode==='unknown')h.s.saveMlsCleanupCheckpoint=async (cp,guard)=>{await save(cp,guard);throw Error('unknown committed outcome');};
 else h.s.verifyMlsCleanupCheckpoint=async cp=>{if(mode==='readback')throw Error('readback unavailable');await h.s.saveScopeSyncCursor(h.cid,{created_at:'2026-10-12T00:00:00Z',event_id:'replacement'});return verify(cp);};
 await assert.rejects(h.m.leaveGroup(h.cid));assert.equal(h.m._activeProvider,h.p);assert.equal(h.m.groups.get(h.cid),h.group);assert.deepEqual(h.p.to_bytes(),h.bytes);assert.equal(h.m._providerPersistenceUncertain,true);assert.throws(()=>h.m.provider);assert.equal((await h.s.loadGroupState(h.cid)).status,'historical');const n=await restart(h);assert.equal(n.groups.has(h.cid),false);assert.equal(n.groups.get(h.other).epoch(),0n);assert.equal(n.identity.owns_key_package_ref(n.provider,h.ref),true);if(mode==='metadata')assert.equal((await h.s.loadScopeSyncCursor(h.cid)).event_id,'replacement');
});
for(const writer of ['local','remote','marker','pending','snapshots','readiness','send'])test(`cleanup intervening ${writer} writer never overwrites winner`,async()=>{
 const h=await fixture(),save=h.s.saveMlsCleanupCheckpoint.bind(h.s);let winner,ref;
 h.s.saveMlsCleanupCheckpoint=async (cp,guard)=>{
  if(writer==='local'){const kp=h.m.identity.key_package(h.p);ref=kp.hash_ref(h.p);kp.free();winner=h.p.to_bytes();}
  if(writer==='remote'){const p=wasm.Provider.from_bytes(h.bytes),i=wasm.Identity.from_bytes(p,h.m.identity.to_bytes()),kp=i.key_package(p);ref=kp.hash_ref(p);kp.free();winner=p.to_bytes();await h.s.saveProviderState(h.user,'device',winner,{expected_revision:h.base.revision,next_revision:'remote'});}
  if(writer==='marker'){winner={...h.marker,current_epoch:1};await h.s.saveGroupState(h.cid,winner);}
  if(writer==='pending'){winner={cid:h.cid,accepted:false,request:{kind:'rotation'}};await h.s.saveMlsMutationCheckpoint({...cp,marker:h.marker,pending:winner,expected_mutation:undefined,provider_bytes:h.bytes,provider_write_guard:undefined});}
  if(writer==='snapshots'){winner=[{event_id:'winner'}];await h.s.savePendingE2eeSnapshots(h.cid,winner);}
  if(writer==='readiness'){winner={cid:h.cid,status:'pending',updated_at:2};await h.s.saveExternalJoinReadiness(winner);}
  if(writer==='send'){winner={message_id:'pending',cid:h.cid,status:'ready_to_send'};await h.s.savePendingE2eeSend(winner);}
  return save(cp,guard);
 };
 await assert.rejects(h.m.leaveGroup(h.cid));assert.equal(h.m.groups.get(h.cid),h.group);assert.equal(h.m._activeProvider,h.p);
 if(writer==='local'){assert.deepEqual(h.p.to_bytes(),winner);assert.equal(h.m._providerPersistenceUncertain,true);assert.equal(h.m.identity.owns_key_package_ref(h.p,ref),true);}
 else assert.deepEqual(h.p.to_bytes(),h.bytes);
 if(writer==='remote')assert.deepEqual(await h.s.loadProviderState(h.user,'device'),winner);
 if(writer==='marker')assert.deepEqual(await h.s.loadGroupState(h.cid),winner);
 if(writer==='snapshots')assert.deepEqual(await h.s.loadPendingE2eeSnapshots(h.cid),winner);
 if(writer==='readiness')assert.deepEqual(await h.s.loadExternalJoinReadiness(h.cid),winner);
 if(writer==='pending')assert.deepEqual((await h.s.listPendingMlsMutations())[0],winner);
 if(writer==='send')assert.deepEqual((await h.s.listPendingE2eeSends())[0],winner);
});
for(const dimension of ['account','same-account','device','signer','client','transport','artifact','group','marker','pending','membership'])test(`delayed cleanup cannot erase ${dimension} replacement`,async()=>{
 const h=await fixture(),entered=latch(),release=latch(),save=h.s.saveMlsCleanupCheckpoint.bind(h.s);h.s.saveMlsCleanupCheckpoint=async (cp,guard)=>{entered.resolve();await release.promise;return save(cp,guard);};const work=h.m.leaveGroup(h.cid);await entered.promise;const replacement={replacement:true};
 if(dimension==='account')h.m.userId='other';if(dimension==='same-account')h.m.storage=new IndexedDBEncryptionStorage(h.user);if(dimension==='device')h.m.deviceId='other';if(dimension==='signer')h.m.identity=replacement;if(dimension==='client')h.m.client=replacement;if(dimension==='transport')h.m.e2eeClient=replacement;if(dimension==='artifact')h.m._wasmArtifactSha256='replacement';if(dimension==='group')h.m.groups.set(h.cid,replacement);if(dimension==='marker')h.m._groupGenerations.set(h.cid,replacement);if(dimension==='pending')h.m._pendingMlsMutations.set(h.cid,replacement);if(dimension==='membership')h.channel.state.membership=replacement;
 const group=h.m.groups.get(h.cid),marker=h.m._groupGenerations.get(h.cid),pending=h.m._pendingMlsMutations.get(h.cid),owner=h.m.identity;release.resolve();await assert.rejects(work,e=>e.code==='recovery_scope_changed');assert.equal(h.m.groups.get(h.cid),group);assert.equal(h.m._groupGenerations.get(h.cid),marker);assert.equal(h.m._pendingMlsMutations.get(h.cid),pending);assert.equal(h.m.identity,owner);assert.deepEqual(h.p.to_bytes(),h.bytes);
});
for(const obligation of ['submitted','accepted','external','rebootstrap','send'])test(`${obligation} survives canonical tombstone and list absence`,async()=>{
 const h=await fixture();
 if(obligation==='submitted'||obligation==='accepted'){const assertTarget=h.m._captureMlsPreparation(h.cid);await h.m._prepareMlsMutation(h.cid,assertTarget,(p,g)=>{const b=g.self_update(p,h.m.identity,[],[]);return {group:g,marker:{...h.marker},commit:b.commit,ghosts:[],expected_epoch:0,request:{kind:'rotation',channel_type:'team',channel_id:h.user,target_user_ids:[],body:{}}};});if(obligation==='accepted'){const pending=h.m._pendingMlsMutations.get(h.cid);pending.accepted=true;await h.m._writeMlsMutation(h.cid,pending);}}
 else if(obligation==='external'||obligation==='rebootstrap'){const db=await h.s.openDB();await new Promise((r,j)=>{const tx=db.transaction('meta','readwrite');tx.objectStore('meta').put({cid:h.cid,ambiguous:true},`${obligation==='external'?'external_candidate:v1:':'mls_rebootstrap_candidate:v1:'}${h.cid}`);tx.oncomplete=r;tx.onerror=j;});}
 else await h.s.savePendingE2eeSend({message_id:'pending',cid:h.cid,status:'sending'});
 const bytes=h.m.provider.to_bytes(),state=await h.s.loadMlsCleanupState(h.cid),group=h.m.groups.get(h.cid);await assert.rejects(h.m._processRemovedChannelTombstone({cid:h.cid,removed_at:'2026-10-12T00:00:00Z',event_id:'removal'}),e=>e.code==='mls_cleanup_pending_obligations');assert.deepEqual(await h.m.cleanupOrphanedGroups([]),{deferred_cids:[h.cid,h.other]});assert.equal(h.m.groups.get(h.cid),group);assert.deepEqual(h.m.provider.to_bytes(),bytes);assert.deepEqual(await h.s.loadMlsCleanupState(h.cid),state);assert.equal(h.m.client.activeChannels[h.cid],h.channel);
});
test('old captured removal after re-add does not delete replacement group or membership',async()=>{const h=await fixture(),owner=h.m.captureMlsCleanupOwner(h.cid),membership={user_id:h.user,created_at:'2026-10-12T00:00:01Z',channel_role:'member'};h.channel.state.membership=membership;h.channel.state.members[h.user]=membership;await assert.rejects(h.m.leaveGroup(h.cid,undefined,owner),e=>e.code==='recovery_scope_changed');assert.equal(await h.m.leaveGroup(h.cid,'2026-10-12T00:00:00Z'),false);assert.equal(h.m.groups.get(h.cid),h.group);});
test('queued writer receives reloaded handles after verified cleanup',async()=>{const h=await fixture(),entered=latch(),release=latch(),verify=h.s.verifyMlsCleanupCheckpoint.bind(h.s);h.s.verifyMlsCleanupCheckpoint=async cp=>{entered.resolve();await release.promise;return verify(cp);};const work=h.m.leaveGroup(h.cid);await entered.promise;let ran=false;const second=h.m._withProviderMutation(async provider=>{ran=true;assert.notEqual(provider,h.p);assert.notEqual(h.m.groups.get(h.other),h.group);assert.equal(h.m.groups.get(h.other).epoch(),0n);});release.resolve();await work;await second;assert.equal(ran,true);assert.equal(h.m.groups.get(h.other).epoch(),0n);});
for(const generation of [1,8])test(`canonical removal must bind generation ${generation} and preserves its historical fence`,async()=>{
 const h=await fixture(generation),owner=h.m.captureMlsCleanupOwner(h.cid);
 await assert.rejects(h.m.leaveGroup(h.cid,undefined,owner,{kind:'canonical_removal'}),e=>e.code==='mls_cleanup_generation_unbound');
 await assert.rejects(h.m.leaveGroup(h.cid,undefined,owner,{kind:'canonical_removal',expected_generation:generation-1}),e=>e.code==='mls_cleanup_generation_unbound');assert.equal(h.m.groups.get(h.cid),h.group);
 await h.m.leaveGroup(h.cid,undefined,owner,{kind:'canonical_removal',expected_generation:generation,event_id:'removed'});const n=await restart(h);assert.equal(n._groupGenerations.get(h.cid).group_generation,generation);assert.deepEqual(n._groupGenerations.get(h.cid).group_id,h.marker.group_id);assert.equal(n.groups.has(h.cid),false);
});
test('list absence preserves all state; only explicit canonical orphan tombstone reaches atomic cleanup',async()=>{const h=await fixture(),before=await h.s.loadMlsCleanupState(h.cid);assert.deepEqual(await h.m.cleanupOrphanedGroups([h.other]),{deferred_cids:[h.cid]});assert.deepEqual(await h.s.loadMlsCleanupState(h.cid),before);assert.deepEqual(await h.m.cleanupOrphanedGroups([h.other],[{cid:h.cid,event_id:'removal',removed_at:'2026-10-12T00:00:00Z'}]),{deferred_cids:[]});assert.equal(h.m.groups.has(h.cid),false);assert.equal(h.m.client.activeChannels[h.cid],undefined);assert.deepEqual(await h.s.loadPendingE2eeSnapshots(h.cid),h.snapshots);});
test('cleanup backlog overflow defers without truncating repair rows or private state',async()=>{const h=await fixture(),db=await h.s.openDB();await new Promise((r,j)=>{const tx=db.transaction('meta','readwrite');for(let i=0;i<101;i++)tx.objectStore('meta').put({cid:h.cid,request_id:String(i)},`group_info_refresh:v1:${h.cid}:${i}`);tx.oncomplete=r;tx.onerror=j;});await assert.rejects(h.m.leaveGroup(h.cid));assert.equal(h.m.groups.get(h.cid),h.group);assert.deepEqual(h.p.to_bytes(),h.bytes);assert.equal((await h.s.listGroupInfoRefreshRequests()).length,101);});
async function host(){const h=await fixture(),c=new ErmisChat('local-key','local-project','http://example.test',{browser:false,logger:()=>{}});c.userID=h.user;c.user={id:h.user};c.deviceId='device';c.encryptionManager=h.m;h.m.client=c;const channel=c.channel('team',h.user);c.activeChannels[h.cid]=channel;channel.state.members={[h.user]:h.channel.state.membership};channel.state.membership=h.channel.state.membership;channel.data={mls_enabled:true};h.channel=channel;h.c=c;return h;}
for (const successor of [false, true]) test(`accepted self-leave with canonical event first preserves successor=${successor}`, async () => {
 const h = await host();
 const response = {channel:{mls_enabled:false}};
 let posts = 0;
 h.c.post = async () => {
   posts++;
   await h.c._dispatchMlsRemovalEvent({type:'member.removed',cid:h.cid,member:{user_id:h.user},
     created_at:'2026-10-12T00:00:00Z',event_id:'own-removal',self_remove:true,mls_enabled:true});
   if (successor) {
     const reinvited = {user_id:h.user,channel_role:'pending',created_at:'2026-10-13T00:00:00Z'};
     h.channel.state.members[h.user] = h.channel.state.membership = reinvited;
   }
   return response;
 };
 const leave = h.channel.leaveChannelE2ee(h.user);
 if (successor) await assert.rejects(leave, e => e.code === 'recovery_scope_changed');
 else assert.equal(await leave, response);
 assert.equal(posts, 1);
 assert.equal(h.m.groups.has(h.cid), false);
 assert.equal((await h.s.loadGroupState(h.cid)).status, 'historical');
 assert.equal(h.channel.data.mls_enabled, true);
 if (successor) assert.equal(h.channel.state.membership.channel_role, 'pending');
});
test('self-leave preserves atomically accepted send evidence without treating it as an unresolved obligation',async()=>{
 const h=await host(),record={message_id:'accepted',cid:h.cid,e2ee_group_id:h.cid,status:'sending',application_http_started:true,mls_ciphertext:new Uint8Array([1,2]),retry_count:0,created_at:1,updated_at:1};
 await h.s.savePendingE2eeSend(record);
 const sent={...record,status:'sent',updated_at:2},message={id:record.message_id,cid:h.cid,text:'QA accepted',user_id:h.user,created_at:'2026-11-08T00:00:00Z'};
 assert.equal(await h.s.savePendingE2eeSendOutcome(record,sent,message),true);
 let requests=0;h.c.post=async(_url,body)=>{requests++;assert.deepEqual(body.remove_members,[h.user]);assert.equal(body.self_remove,true);return {channel:{mls_enabled:true}};};
 await h.channel.leaveChannelE2ee(h.user);assert.equal(requests,1);assert.equal(h.m.groups.has(h.cid),false);
 assert.deepEqual(await h.s.loadPendingE2eeSend(record.message_id),sent);assert.deepEqual(await h.s.loadMessage(record.message_id),message);
 const n=await restart(h);assert.equal(n.groups.has(h.cid),false);assert.equal((await h.s.loadGroupState(h.cid)).status,'historical');
});
for(const status of ['sending','failed_retryable','failed_terminal','canceled',undefined])test(`self-leave keeps unresolved or unproven ${status} sends fenced before HTTP`,async()=>{
 const h=await host();await h.s.savePendingE2eeSend({message_id:'unresolved',cid:h.cid,e2ee_group_id:h.cid,status,application_http_started:true,mls_ciphertext:new Uint8Array([1]),retry_count:0,created_at:1,updated_at:1});
 let requests=0;h.c.post=async()=>{requests++;return {channel:{}};};const before=await h.s.loadProviderCheckpoint(h.user,'device');
 await assert.rejects(h.channel.leaveChannelE2ee(h.user),e=>e.code==='mls_cleanup_pending_obligations');assert.equal(requests,0);assert.deepEqual(await h.s.loadProviderCheckpoint(h.user,'device'),before);assert.equal(h.m.groups.get(h.cid),h.group);
});
test('cleanup transaction rechecks a formerly accepted send that became unresolved after preflight',async()=>{
 const h=await host(),sent={message_id:'race',cid:h.cid,e2ee_group_id:h.cid,status:'sent',retry_count:0,created_at:1,updated_at:1};await h.s.savePendingE2eeSend(sent);
 const save=h.s.saveMlsCleanupCheckpoint.bind(h.s);h.s.saveMlsCleanupCheckpoint=async(cp,guard)=>{await h.s.savePendingE2eeSend({...sent,status:'sending',application_http_started:true});return save(cp,guard);};
 h.c.post=async()=>({channel:{mls_enabled:true}});const before=await h.s.loadProviderCheckpoint(h.user,'device');
 await assert.rejects(h.channel.leaveChannelE2ee(h.user),e=>['provider_checkpoint_conflict','mls_cleanup_pending_obligations'].includes(e.code));assert.deepEqual(await h.s.loadProviderCheckpoint(h.user,'device'),before);assert.equal(h.m.groups.get(h.cid),h.group);assert.equal((await h.s.loadPendingE2eeSend('race')).status,'sending');
});
for(const caller of ['Channel','Client','tombstone','self-leave'])test(`${caller} awaits full proof before membership/cache/listeners/publication`,async()=>{
 const h=await host(),entered=latch(),release=latch(),verify=h.s.verifyMlsCleanupCheckpoint.bind(h.s),events=[];h.s.verifyMlsCleanupCheckpoint=async cp=>{entered.resolve();await release.promise;return verify(cp);};h.c._callClientListeners=e=>events.push(e.type);h.channel._callChannelListeners=e=>events.push(e.type);h.c.post=async()=>({channel:{mls_enabled:false}});
 const event={type:'member.removed',cid:h.cid,member:{user_id:h.user},created_at:'2026-10-12T00:00:00Z',event_seq:2};h.channel.state.lastSyncedEventSeq=1;
 const work=caller==='Channel'?h.channel._handleChannelEvent(event):caller==='Client'?h.c._dispatchMlsRemovalEvent(event):caller==='tombstone'?h.m._processRemovedChannelTombstone({cid:h.cid,event_id:'remove',removed_at:event.created_at}):h.channel.leaveChannelE2ee(h.user);
 await entered.promise;assert.equal(h.m.groups.get(h.cid),h.group);assert.ok(h.channel.state.members[h.user]);assert.equal(h.c.activeChannels[h.cid],h.channel);assert.deepEqual(events,[]);assert.equal(h.channel.state.lastSyncedEventSeq,1);assert.equal(h.channel.data.mls_enabled,true);release.resolve();await work;assert.equal(h.m.groups.has(h.cid),false);if(caller==='self-leave')assert.equal(h.channel.data.mls_enabled,false);if(caller==='Client')assert.equal(events.length,2);
});
for(const caller of ['Channel','Client','tombstone','self-leave'])test(`${caller} checkpoint abort suppresses state/listeners/cursor publication`,async()=>{
 const h=await host(),restore=abort(h.s),events=[];h.c._callClientListeners=e=>events.push(e.type);h.channel._callChannelListeners=e=>events.push(e.type);h.c.post=async()=>({channel:{mls_enabled:false}});h.channel.state.lastSyncedEventSeq=1;
 const event={type:'member.removed',cid:h.cid,member:{user_id:h.user},created_at:'2026-10-12T00:00:00Z',event_seq:2};
 await assert.rejects(caller==='Channel'?h.channel._handleChannelEvent(event):caller==='Client'?h.c._dispatchMlsRemovalEvent(event):caller==='tombstone'?h.m._processRemovedChannelTombstone({cid:h.cid,event_id:'remove',removed_at:event.created_at}):h.channel.leaveChannelE2ee(h.user));restore();assert.equal(h.m.groups.get(h.cid),h.group);assert.ok(h.channel.state.members[h.user]);assert.equal(h.c.activeChannels[h.cid],h.channel);assert.deepEqual(events,[]);assert.equal(h.channel.state.lastSyncedEventSeq,1);assert.equal(h.channel.data.mls_enabled,true);
});
test('old self-leave HTTP response cannot act on re-added group/session/channel or publish response',async()=>{const h=await host(),entered=latch(),release=latch();h.c.post=async()=>{entered.resolve();await release.promise;return{channel:{mls_enabled:false}};};const work=h.channel.leaveChannelE2ee(h.user);await entered.promise;const replacement=h.c.channel('team','replacement'),old=h.channel.data;h.c.activeChannels[h.cid]=replacement;release.resolve();await assert.rejects(work,e=>e.code==='recovery_scope_changed');assert.equal(h.c.activeChannels[h.cid],replacement);assert.equal(h.m.groups.get(h.cid),h.group);assert.equal(h.channel.data,old);});
test('delayed replacement settlement promise is retained by cleanup rejection',async()=>{const h=await fixture(),entered=latch(),release=latch(),save=h.s.saveMlsCleanupCheckpoint.bind(h.s);h.s.saveMlsCleanupCheckpoint=async(cp,guard)=>{entered.resolve();await release.promise;return save(cp,guard);};const work=h.m.leaveGroup(h.cid);await entered.promise;const replacement={work:Promise.resolve(),assertCurrent:()=>{}};h.m._settlingMlsMutations.set(h.cid,replacement);release.resolve();await assert.rejects(work,e=>e.code==='recovery_scope_changed');assert.equal(h.m._settlingMlsMutations.get(h.cid),replacement);assert.equal(h.m.groups.get(h.cid),h.group);});
test('post-proof notification continuation cannot act on a replacement group',async()=>{const h=await fixture();h.m._groupInfoRepair={notifyRemoved:()=>{h.m.groups.set(h.cid,{replacement:true});}};await assert.rejects(h.m.leaveGroup(h.cid),e=>e.code==='recovery_scope_changed');assert.equal(h.m.groups.get(h.cid).replacement,true);assert.equal((await h.s.loadGroupState(h.cid)).status,'historical');});
test('cleanup captured auth epoch rejects same-account replacement before writing private state',async()=>{const h=await host(),entered=latch(),release=latch(),save=h.s.saveMlsCleanupCheckpoint.bind(h.s),base=await h.s.loadProviderCheckpoint(h.user,'device');h.s.saveMlsCleanupCheckpoint=async(cp,guard)=>{entered.resolve();await release.promise;return save(cp,guard);};const work=h.m.leaveGroup(h.cid);await entered.promise;h.c._hostSyncScopeEpoch++;release.resolve();await assert.rejects(work,e=>e.code==='recovery_scope_changed');assert.equal(h.m.groups.get(h.cid),h.group);assert.deepEqual(await h.s.loadProviderCheckpoint(h.user,'device'),base);});
test('orphan continuation cannot adopt another target replacement after a preceding removal',async()=>{const h=await fixture();h.m._groupInfoRepair={notifyRemoved:()=>{h.m._groupGenerations.set(h.other,{...h.m._groupGenerations.get(h.other),updated_at:2});}};await assert.rejects(h.m.cleanupOrphanedGroups([],[{cid:h.cid,event_id:'first',removed_at:'2026-10-12T00:00:00Z'},{cid:h.other,event_id:'old-second',removed_at:'2026-10-12T00:00:00Z'}]),e=>e.code==='recovery_scope_changed');assert.equal(h.m.groups.has(h.cid),false);assert.equal(h.m.groups.get(h.other).epoch(),0n);assert.equal((await h.s.loadGroupState(h.other)).status,'active');});

test('ordinary non-MLS removal does not require private cleanup capability',async()=>{const h=await host();h.s.mlsCleanupCheckpointVersion=undefined;const ordinary=h.c.channel('team','ordinary');ordinary.data={mls_enabled:false};assert.equal(h.c._isMlsRemovalClientEvent({type:'channel.deleted',cid:ordinary.cid}),false);assert.equal(h.m.hasLocalMlsCleanupState(ordinary.cid),false);assert.equal(h.m.groups.get(h.cid),h.group);});
test('cleanup invalidates old Ready continuation and its finally preserves replacement promise',async()=>{const h=await fixture(),entered=latch(),release=latch(),events=[];h.channel.data={mls_enabled:true};h.m.client.dispatchEvent=e=>events.push(e.type);h.m._syncChannelFromCursor=async()=>{entered.resolve();await release.promise;return{cid:h.cid,status:'ready',needs_retry:false,has_more:false};};const work=h.m.ensureChannelReady('team',h.user,h.cid);await entered.promise;await h.m.leaveGroup(h.cid);const replacement=Promise.resolve({replacement:true});h.m._channelReadyLocks.set(h.cid,replacement);release.resolve();await assert.rejects(work,e=>e.code==='recovery_scope_changed');assert.equal(h.m._channelReadyLocks.get(h.cid),replacement);assert.equal(events.includes('e2ee.channel_ready'),false);h.m._emitSyncState({cid:h.cid,status:'ready',needs_retry:false,has_more:false});assert.equal(h.m.getSyncState(h.cid).status,'needs_retry');assert.equal(h.m._channelReadyUntil.has(h.cid),false);});
test('scope-sync late HTTP response after cleanup cannot checkpoint or publish Ready',async()=>{const h=await fixture(),entered=latch(),release=latch();h.m.e2eeClient.scopeSync=async()=>{entered.resolve();await release.promise;return{channels:{[h.cid]:{events:[],has_more:false}}};};const work=h.m._syncChannelFromCursor(h.cid,h.cursor,100);await entered.promise;await h.m.leaveGroup(h.cid);const cp=await h.s.loadProviderCheckpoint(h.user,'device');release.resolve();await assert.rejects(work,e=>e.code==='recovery_scope_changed');assert.deepEqual(await h.s.loadProviderCheckpoint(h.user,'device'),cp);assert.deepEqual(await h.s.loadScopeSyncCursor(h.cid),h.cursor);assert.equal(h.m.groups.has(h.cid),false);assert.equal(h.m._channelReadyUntil.has(h.cid),false);});
test('self-leave unsupported cleanup adapter is refused before membership HTTP',async()=>{const h=await host();let requests=0;h.c.post=async()=>{requests++;return{channel:{mls_enabled:false}};};h.s.mlsCleanupCheckpointVersion=undefined;await assert.rejects(h.channel.leaveChannelE2ee(h.user),e=>e.code==='client_upgrade_required');assert.equal(requests,0);assert.equal(h.m.groups.get(h.cid),h.group);assert.equal(h.channel.data.mls_enabled,true);});

test('unminted cleanup owner cannot admit private deletion',async()=>{const h=await fixture();assert.equal(Object.isFrozen(h.m.captureMlsCleanupOwner(h.cid)),true);await assert.rejects(h.m.leaveGroup(h.cid,undefined,{cid:h.cid,assertCurrent:()=>{}}),e=>e.code==='recovery_scope_changed');assert.equal(h.m.groups.get(h.cid),h.group);assert.deepEqual(h.p.to_bytes(),h.bytes);});

for(const count of [100,101])test(`accepted audit row cleanup retains the existing ${count}-row bound`,async()=>{const h=await host();for(let i=0;i<count;i++)await h.s.savePendingE2eeSend({message_id:'accepted-'+i,cid:h.cid,e2ee_group_id:h.cid,status:'sent',created_at:1,updated_at:1,retry_count:0});let requests=0;h.c.post=async()=>{requests++;return{channel:{mls_enabled:true}};};if(count===100){await h.channel.leaveChannelE2ee(h.user);assert.equal(requests,1);}else{await assert.rejects(h.channel.leaveChannelE2ee(h.user));assert.equal(requests,0);assert.equal(h.m.groups.get(h.cid),h.group);}assert.equal((await h.s.listPendingE2eeSends()).length,count);});
