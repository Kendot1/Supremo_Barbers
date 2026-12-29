import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { ADMIN_IDLE_MS as LIMIT, ADMIN_IDLE_WARNING_MS as WARNING, createAdminIdleController, isAdminIdleRole } from '../src/utils/adminIdle.ts';

const START = 2000000000000;
function fake(last = START) {
  let wall = START, mono = 0, authorized = true, writable = true, timerSeq = 0;
  const timers = new Map(), queued = [], notices = [], writes = [], retired = [];
  const lease = { lastActivity: last, owns: () => authorized, persist: n => { if (!writable) return false; writes.push(n); return true; } };
  const ctrl = createAdminIdleController({ lease, wall: () => wall, monotonic: () => mono,
    schedule: (fn, ms) => { const id = ++timerSeq; const fire=()=>{timers.delete(id);fn();}; timers.set(id, { fn:fire, ms }); queued.push(fire); return id; },
    cancel: id => timers.delete(id), warn: () => notices.push('warning'), dismissWarning: () => notices.push('dismiss'), retire: reason => retired.push(reason) });
  return { ctrl, notices, timers, retired, writes, queued, advance: n => { wall += n; mono += n; }, wall: n => { wall = n; }, mono: n => { mono = n; }, revoke: () => { authorized = false; }, denyWrite: () => { writable = false; } };
}
test('approved local policy only exact current admin/staff roles, not customer/barber or unadmitted aliases', () => {
  assert.equal(LIMIT, 900000); assert.equal(WARNING, 60000);
  for (const r of ['admin','staff']) assert.equal(isAdminIdleRole(r),true);
  for (const r of ['super_admin','super-admin','barber','customer','Admin',null,undefined]) assert.equal(isAdminIdleRole(r),false);
});
test('deadline and single warning at 14 minutes; equality expires, no late activity revives', () => {
  const f = fake(); assert.ok(f.ctrl.attach()); assert.equal(f.timers.size,1);
  f.advance(LIMIT-WARNING-1); assert.ok(f.ctrl.check()); assert.deepEqual(f.notices,[]);
  f.advance(1); assert.ok(f.ctrl.check()); assert.ok(f.ctrl.check()); assert.deepEqual(f.notices,['warning']);
  f.advance(WARNING); assert.equal(f.ctrl.activity(true),false); assert.deepEqual(f.retired,['idle']); assert.deepEqual(f.notices,['warning','dismiss']);
  assert.equal(f.ctrl.activity(true),false); assert.equal(f.timers.size,0); assert.equal(f.writes.length,0);
});
test('trusted activity before deadline resets and dismisses; untrusted and repeated polling never reset', () => {
  const f = fake(); f.ctrl.attach(); f.advance(LIMIT-WARNING); f.ctrl.check();
  assert.ok(f.ctrl.activity(false)); assert.equal(f.writes.length,0); assert.ok(f.ctrl.activity(true));
  assert.deepEqual(f.writes,[START+LIMIT-WARNING]); assert.deepEqual(f.notices,['warning','dismiss']);
  f.advance(WARNING); assert.ok(f.ctrl.check()); f.advance(LIMIT-WARNING); assert.equal(f.ctrl.check(),false); assert.deepEqual(f.retired,['idle']);
});
test('hidden/suspended tab wall deadline advances independently of throttled timers and monotonic CPU time', () => {
  const f = fake(); f.ctrl.attach(); f.wall(START+LIMIT); assert.equal(f.ctrl.check(),false); assert.deepEqual(f.retired,['idle']);
});
test('monotonic time catches expiry when wall clock stalls', () => {
  const f = fake(); f.ctrl.attach(); f.mono(LIMIT); assert.equal(f.ctrl.check(),false); assert.deepEqual(f.retired,['idle']);
});
test('invalid/rollback clock and invalid restored timestamp fail closed', () => {
  const f = fake(); f.ctrl.attach(); f.wall(START-1); assert.equal(f.ctrl.check(),false); assert.deepEqual(f.retired,['invalid']);
  const g = fake(); g.ctrl.attach(); g.mono(-1); assert.equal(g.ctrl.check(),false); assert.deepEqual(g.retired,['invalid']);
  const h = fake(START+1); assert.equal(h.ctrl.check(),false); assert.deepEqual(h.retired,['invalid']);
  const k = fake(NaN); assert.equal(k.ctrl.check(),false);
});
test('restored previous deadline is not reinitialized by controller creation or attachment', () => {
  const f = fake(START-LIMIT+1); assert.ok(f.ctrl.attach()); assert.deepEqual(f.notices,['warning']); f.advance(1); assert.equal(f.ctrl.check(),false);
  const g = fake(START-LIMIT); assert.equal(g.ctrl.check(),false); assert.deepEqual(g.retired,['idle']);
});
test('persist failure closes rather than granting additional time', () => {
  const f = fake(); f.ctrl.attach(); f.advance(1); f.denyWrite(); assert.equal(f.ctrl.activity(true),false); assert.deepEqual(f.retired,['invalid']);
});
test('replacement ownership failure retires old local scope only; stale timer cannot later warn', () => {
  const f = fake(); f.ctrl.attach(); const old=f.queued.at(-1); f.revoke(); f.advance(LIMIT-WARNING); old();
  assert.deepEqual(f.retired,['stale']); assert.deepEqual(f.notices,[]); assert.equal(f.timers.size,0); old(); assert.deepEqual(f.retired,['stale']);
});
test('timer generation and detach/reattach prevent queued old callback from firing or resetting deadline', () => {
  const f=fake(); f.ctrl.attach(); const old=f.queued.at(-1); f.ctrl.detach(); assert.equal(f.timers.size,0); assert.equal(f.ctrl.activity(true),false); assert.equal(f.writes.length,0); f.ctrl.attach(); f.advance(LIMIT-WARNING);old(); assert.deepEqual(f.notices,[]); f.queued.at(-1)();assert.deepEqual(f.notices,['warning']);f.ctrl.dispose();assert.deepEqual(f.notices,['warning','dismiss']);for(const fn of f.queued) fn();assert.deepEqual(f.retired,[]);assert.equal(f.timers.size,0);
});
test('warning presentation failure or timer failure cannot silently extend protected state', () => {
  const outcomes=[]; let wall=START,mono=0;
  const ctrl=createAdminIdleController({lease:{lastActivity:START,owns:()=>true,persist:()=>true},wall:()=>wall,monotonic:()=>mono,schedule:()=>{throw Error('fixture schedule failure')},cancel:()=>{},warn:()=>{throw Error('fixture warning')},dismissWarning:()=>{},retire:x=>outcomes.push(x)});
  assert.equal(ctrl.attach(),false);assert.deepEqual(outcomes,['invalid']);
});

// Exact authStorage source evaluated with a new in-memory realm and no browser/API.
const source=await readFile(new URL('../src/utils/authStorage.ts',import.meta.url),'utf8');
const code=stripTypeScriptTypes(source.replace(/^export /gm,''),{mode:'transform'})+'\nglobalThis.auth={getAuthSession,setAuthSession,setStoredUser,clearAuthSession,captureStoredAuthRequestFence,captureAdminIdleLease};';
const A={id:'FX-A',role:'admin'}, STAFF={id:'FX-STAFF',role:'staff'}, C={id:'FX-C',role:'customer'}, B={id:'FX-B',role:'barber'};
function storage(){const values=new Map();let deny=false;return {getItem:k=>values.get(k)??null,setItem:(k,v)=>{if(deny&&k==='adminIdleV1')throw Error('fixture write failure');values.set(k,String(v));},removeItem:k=>values.delete(k),deny:()=>deny=true};}
let seq=0;
function realm(shared=storage(),local=storage()) { const ctx=vm.createContext({window:{sessionStorage:shared,localStorage:local,crypto:{randomUUID:()=>`00000000-0000-0000-0000-${String(++seq).padStart(12,'0')}`}},Date:class extends Date{static now(){return START;}}},{codeGeneration:{strings:false,wasm:false}});vm.runInContext(code,ctx,{timeout:1000});return {auth:ctx.auth,shared,local}; }
function lease(a,role='admin'){return a.captureAdminIdleLease(a.captureStoredAuthRequestFence(a.getAuthSession().token),role);}
test('fresh explicit admin/staff login creates non-secret session marker, customer/barber unaffected',()=>{
 for(const user of [A,STAFF]){const r=realm();r.auth.setAuthSession(user,'FX-BEARER');const v=JSON.parse(r.shared.getItem('adminIdleV1'));assert.equal(v.lastActivity,START);assert.equal(v.role,user.role);assert.equal(JSON.stringify(v).includes('FX-'),false);assert.ok(lease(r.auth,user.role));}
 for(const user of [C,B]){const r=realm();r.auth.setAuthSession(user,'FX-BEARER');assert.equal(r.auth.getAuthSession().token,'FX-BEARER');assert.equal(r.shared.getItem('adminIdleV1'),null);assert.equal(lease(r.auth,user.role),null);}
});
test('reload restores exact last interaction; no marker initialization on boot and no duplicate token',()=>{
 const a=realm();a.auth.setAuthSession(A,'FX-TOKEN-A');const l=lease(a.auth);assert.ok(l.persist(START+100));const b=realm(a.shared,a.local);assert.equal(lease(b.auth).lastActivity,START+100);b.shared.removeItem('adminIdleV1');assert.equal(lease(b.auth),null);assert.equal(b.shared.getItem('adminIdleV1'),null);
});
test('same user and same bearer fresh login gets a distinct marker, old lease has no persistence authority',()=>{
 const a=realm();a.auth.setAuthSession(A,'FX-TOKEN-A');const old=lease(a.auth);const first=a.shared.getItem('adminIdleV1');a.auth.setAuthSession(A,'FX-TOKEN-A');const next=a.shared.getItem('adminIdleV1');assert.notEqual(first,next);assert.equal(old.owns(),false);assert.equal(old.persist(START+1),false);assert.equal(a.shared.getItem('adminIdleV1'),next);
});
test('malformed/missing/foreign marker or unexpected mutation cannot be used to extend a live lease',()=>{
 const a=realm();a.auth.setAuthSession(A,'FX-TOKEN-A');const l=lease(a.auth);const marker=JSON.parse(a.shared.getItem('adminIdleV1'));a.shared.setItem('adminIdleV1',JSON.stringify({...marker,lastActivity:START+1}));assert.equal(l.owns(),false);assert.equal(l.persist(START+2),false);
 for(const v of ['null','[]','bad',JSON.stringify({...marker,extra:true}),JSON.stringify({...marker,role:'staff'}),JSON.stringify({...marker,loginTime:String(START+1)}),JSON.stringify({...marker,lastActivity:START-1})]){a.shared.setItem('adminIdleV1',v);assert.equal(lease(a.auth),null);}
});
test('idle marker write failure holds admin auth, not customer; clear retires marker and leaves newer session protected',()=>{
 const a=realm();a.shared.deny();a.auth.setAuthSession(A,'FX-TOKEN-A');assert.equal(a.auth.getAuthSession().token,null);
 a.auth.setAuthSession(C,'FX-TOKEN-C');assert.equal(a.auth.getAuthSession().token,'FX-TOKEN-C');assert.equal(a.shared.getItem('adminIdleV1'),null);
 const b=realm();b.auth.setAuthSession(A,'FX-TOKEN-A');const l=lease(b.auth);b.auth.clearAuthSession();assert.equal(l.owns(),false);assert.equal(b.shared.getItem('adminIdleV1'),null);
});
test('legacy credentials do not inherit an existing stale idle marker',()=>{
 const a=realm();a.auth.setAuthSession(A,'FX-TOKEN-A');const marker=a.shared.getItem('adminIdleV1');const ss=storage(),ls=storage();ss.setItem('adminIdleV1',marker);ls.setItem('authToken','FX-LEGACY');ls.setItem('currentUser',JSON.stringify(A));ls.setItem('loginTime',String(START));const b=realm(ss,ls);assert.equal(b.auth.getAuthSession().token,'FX-LEGACY');assert.equal(lease(b.auth),null);assert.equal(ss.getItem('adminIdleV1'),null);
});

import { createAppSessionFence, verifyAppSession, appIdentity, matchesAppIdentity, reduceScopedState } from '../src/utils/appSessionFence.ts';
const app = await readFile(new URL('../src/App.tsx', import.meta.url),'utf8');
function section(a,b){const i=app.indexOf(a),j=app.indexOf(b,i);assert.ok(i>=0&&j>i);return app.slice(i,j);}
const activeCode=stripTypeScriptTypes(section('function sessionChanged()', 'function App()')+'\n'+section('  const closeScope = useCallback(', '  useEffect(() => {\n    const revision')+'\n'+section('  // One scoped listener set.', '  useEffect(() => {\n    if (!activeScope || !checkScope(activeScope)) return;\n    const scope = activeScope;\n    void fetchAppointments(scope);')+'\nglobalThis.handlers={checkScope,closeScope,adoptVerifiedSession,handleLogout,commitScope};',{mode:'transform'});
function appFixture() {
 const a=realm(), authority=createAppSessionFence(), adminIdleScopes=new WeakMap(), effects=[], warnings=[], messages=[], timers=new Map(), windowListeners=new Map(), docListeners=new Map();let state=null,wall=START,mono=0,seq=0;
 const target=map=>({addEventListener:(name,fn)=>{const list=map.get(name)||[];list.push(fn);map.set(name,list);},removeEventListener:(name,fn)=>{map.set(name,(map.get(name)||[]).filter(x=>x!==fn));}});
 const win={...target(windowListeners),setTimeout:(fn,ms)=>{const id=++seq;timers.set(id,{fn:()=>{timers.delete(id);fn();},ms});return id;},clearTimeout:id=>timers.delete(id)};
 function render(){const ctx=vm.createContext({USE_LOCAL_BACKEND:false,authority,adminIdleScopes,activeScope:state?.scope??null,currentUser:state?.user??null,
   useCallback:fn=>fn,useEffect:fn=>effects.push(fn),setSession:v=>{state=typeof v==='function'?v(state):v;},setCurrentView:()=>{},setGuestRevision:()=>{},setPreSelectedServiceId:()=>{},setPreSelectedServiceIds:()=>{},setIsLoading:()=>{},
   getAuthSession:a.auth.getAuthSession,setStoredUser:a.auth.setStoredUser,clearAuthSession:a.auth.clearAuthSession,captureStoredAuthRequestFence:a.auth.captureStoredAuthRequestFence,captureAdminIdleLease:a.auth.captureAdminIdleLease,
   API:{auth:{verify:async()=>({user:a.auth.getAuthSession().user})},users:{getById:async()=>a.auth.getAuthSession().user}},verifyAppSession,matchesAppIdentity,reduceScopedState,isAdminIdleRole,createAdminIdleController,ADMIN_IDLE_WARNING_MS:WARNING,
   Date:class extends Date{static now(){return wall;}},performance:{now:()=>mono},window:win,document:target(docListeners),toast:{warning:(...x)=>warnings.push(x),dismiss:id=>warnings.push(['dismiss',id]),error:(...x)=>messages.push(x)},logUserLogout:async()=>{},
 },{codeGeneration:{strings:false,wasm:false}});vm.runInContext(activeCode,ctx,{timeout:1000});return ctx.handlers;}
 async function adopt(user=A,token='FX-AUTH-A',fresh=true) {if(fresh)a.auth.setAuthSession(user,token);const h=render(), attempt=authority.begin(authority.guestRevision());assert.ok(attempt);await h.adoptVerifiedSession(attempt);return state?.scope??null;}
 return {authority,a,render,adopt,state:()=>state,warnings,messages,windowListeners,docListeners,timers,effects,advance:n=>{wall+=n;mono+=n;},fire:(name,trusted=true,document=false)=>{for(const fn of [...((document?docListeners:windowListeners).get(name)||[])])fn({isTrusted:trusted});},attach:()=>{render();return effects.at(-1)();}};
}
test('exact App before protected state adoption denies restored admin without marker, but ordinary customer unaffected',async()=>{
 const f=appFixture();f.a.auth.setAuthSession(A,'FX-AUTH-A');f.a.shared.removeItem('adminIdleV1');assert.equal(await f.adopt(A,'FX-AUTH-A',false),null);assert.equal(f.a.auth.getAuthSession().token,null);assert.equal(f.messages.length,1);
 const c=appFixture();const scope=await c.adopt(C,'FX-C');assert.ok(scope);assert.ok(c.render().checkScope(scope));assert.equal(c.attach(),undefined);assert.equal(c.timers.size,0);assert.equal(c.windowListeners.size,0);
});
test('actual App idle listener lifecycle: warning, trusted input resets, focus/visibility/untrusted never count, cleanup removes exact listeners',async()=>{
 const f=appFixture();const scope=await f.adopt();assert.ok(scope);const cleanup=f.attach();assert.equal(typeof cleanup,'function');assert.equal([...f.windowListeners.values()].flat().length,7);assert.equal([...f.docListeners.values()].flat().length,1);
 f.advance(LIMIT-WARNING);f.fire('focus');assert.equal(f.warnings[0][0],'Session ends soon');f.fire('visibilitychange',true,true);f.fire('keydown',false);assert.equal(f.warnings.length,1);f.fire('pointerdown',true);assert.equal(f.warnings[1][0],'dismiss');assert.equal(f.warnings[1][1],1,'dismiss only the generated warning ID');
 f.advance(WARNING);assert.ok(f.render().checkScope(scope));cleanup();assert.equal([...f.windowListeners.values()].flat().length,0);assert.equal([...f.docListeners.values()].flat().length,0);assert.equal(f.timers.size,0);
});
test('exact App delayed timer still gates callback at equality, retires admin, clears own storage, and no scope can be committed afterward',async()=>{
 const f=appFixture();const scope=await f.adopt(STAFF,'FX-STAFF');assert.ok(scope);const h=f.render();f.advance(LIMIT);assert.equal(h.checkScope(scope),false);assert.equal(f.state(),null);assert.equal(f.a.auth.getAuthSession().token,null);assert.match(f.messages[0][0],/inactivity/);assert.equal(h.commitScope(scope,()=>{throw Error('must not commit')}),false);assert.equal(f.messages.length,1);
});
test('old App idle callback after replacement storage cannot clear, adopt, warn against, or mutate replacement session',async()=>{
 const f=appFixture();const old=await f.adopt();assert.ok(old);const cleanup=f.attach();const queued=[...f.timers.values()][0].fn;f.a.auth.setAuthSession(A,'FX-NEW-SAME-USER');f.advance(LIMIT-WARNING);queued();assert.equal(f.state(),null);assert.equal(f.a.auth.getAuthSession().token,'FX-NEW-SAME-USER');assert.equal(f.warnings.length,0);assert.equal(f.messages.length,0);cleanup();const fresh=await f.adopt(A,'FX-NEW-SAME-USER',false);assert.ok(fresh);queued();assert.equal(f.state().scope,fresh);assert.equal(f.a.auth.getAuthSession().token,'FX-NEW-SAME-USER');
});
test('App explicit logout and effect detach retire own timer; stale callback does not sign out replacement',async()=>{
 const f=appFixture();const old=await f.adopt();const cleanup=f.attach();const queued=[...f.timers.values()][0].fn;const h=f.render();await h.handleLogout();assert.equal(f.state(),null);cleanup();const fresh=await f.adopt(A,'FX-REPLACEMENT');assert.ok(fresh);queued();assert.equal(f.state().scope,fresh);assert.equal(f.messages.length,0);assert.equal(f.a.auth.getAuthSession().token,'FX-REPLACEMENT');
});

test('detached App listener closure stays inert after same-scope reattach, delayed warning reports actual remaining time',async()=>{
 const f=appFixture();const scope=await f.adopt();assert.ok(scope);const cleanup=f.attach(), old=f.windowListeners.get('pointerdown')[0];cleanup();const nextCleanup=f.attach();f.advance(LIMIT-5000);old({isTrusted:true});f.fire('focus');assert.equal(f.warnings[0][0],'Session ends soon');assert.equal(f.warnings[0][1].duration,5000);f.advance(5000);assert.equal(f.render().checkScope(scope),false);assert.equal(f.state(),null);nextCleanup();
});
