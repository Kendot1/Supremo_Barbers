import { ADMIN_IDLE_WARNING_MS, createAdminIdleController, isAdminIdleRole } from "../src/utils/adminIdle.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { appIdentity, matchesAppIdentity, createAppSessionFence, verifyAppSession, reduceScopedState } from "../src/utils/appSessionFence.ts";

// Exact candidate source read as text only. No App/router, provider modules,
// browser, authenticated requests, real tokens, storage or data are imported.
const src = (await readFile(new URL("../src/App.tsx", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const auditSrc = (await readFile(new URL("../src/services/audit-notification.service.ts", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const directSrc = (await readFile(new URL("../src/services/direct-supabase-notification.service.ts", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
function between(text, start, end) {
  assert.equal(text.split(start).length, 2, start);
  assert.equal(text.split(end).length, 2, end);
  const a = text.indexOf(start), b = text.indexOf(end, a + start.length);
  assert.ok(b > a);
  return text.slice(a,b);
}
function vmCode(source) { return stripTypeScriptTypes(source.replace(/^export /gm, ""), { mode: "strip" }); }
const appCallbackSource = [
  between(src, "function sessionChanged()", "function App()"),
  between(src, "  const closeScope = useCallback(", "  // Helper function to transform appointment data"),
  between(src, "  // Helper function to transform appointment data", "  // Every entry and post-await continuation"),
  between(src, "  // Every entry and post-await continuation", "  // Filter notifications for current user"),
].join("\n");
const names = ["closeScope","checkScope","commitScope","handleScopeError","handleLogout","adoptVerifiedSession","navigateGuest","handleLogin","fetchAppointments","fetchNotifications","refreshUserProfile","handleUserUpdate","handleAddAppointment","handleUpdateAppointments","handleRefreshAppointments","handleAddNotification","handleMarkNotificationAsRead","handleMarkAllNotificationsAsRead","handleDeleteNotification","handleClearAllNotifications"];
const appCode = vmCode(appCallbackSource + "\nglobalThis.handlers = {" + names.join(",") + "};");
const auditCode = vmCode(between(auditSrc,"export async function createNotification(", "/**\n * Log appointment status update") + "\nglobalThis.handlers={createNotification,logAppointmentCreated};");
const directCode = vmCode(between(directSrc,"export async function getAllAdminIds(", "/**\n * Compatibility helper for authenticated unverified client reports") + "\nglobalThis.handlers={getAllAdminIds,createDirectNotification};");
const A = { id:"FX-A", role:"admin", name:"Fixture A", email:"a@example.invalid", isActive:true };
const B = { id:"FX-B", role:"customer", name:"Fixture B", email:"b@example.invalid", isActive:true };
const BARBER = { id:"FX-C", role:"barber", name:"Fixture C", email:"c@example.invalid", isActive:true };
const APT = { id:"11111111-1111-4111-8111-111111111111", customer_id:"FX-A", service_name:"Fixture cut", status:"pending", barber_id:"FX-C" };
const APT2 = { ...APT, id:"22222222-2222-4222-8222-222222222222" };
const NOTIF = { id:"FX-N1", userId:"FX-A", message:"Fixture notification", isRead:false };
const denied = Object.assign(new Error("fictional 401"),{status:401});
const forbidden = Object.assign(new Error("fictional 403"),{status:403});
const deferred = () => { let resolve, reject; const promise=new Promise((r,j)=>{resolve=r;reject=j});return {promise,resolve,reject}; };
const turn = async () => { for(let i=0;i<12;i++) await Promise.resolve(); };
function environment() {
  const authority=createAppSessionFence(), calls=[], toasts=[], updates=[], timers=new Map(), effects=[];
  const adminIdleScopes = new WeakMap();
  function seedIdle(scope) {
    if (!isAdminIdleRole(scope.identity.role)) return;
    adminIdleScopes.set(scope, createAdminIdleController({
      lease:{lastActivity:Date.now(),owns:()=>authority.isCurrent(scope),persist:()=>true},
      wall:()=>Date.now(),monotonic:()=>0,schedule:()=>1,cancel:()=>{},warn:()=>{},dismissWarning:()=>{},retire:()=>{},
    }));
  }

  let token=null,user=null,generation=0,loginTime=null, timerId=0, state=null, queue=false, guestRevision=0, loading=true, currentView="login";
  const read=()=>({token,user,loginTime});
  const capture=t=>{ const born=generation; return ()=> generation===born && token===t; };
  function write(value) { calls.push("write"); user=value; generation++; }
  function setStored(value,t="FX-TOKEN-"+value.id){ user=value;token=t;loginTime="2000000000000";generation++; }
  function clear(){ calls.push("clear");token=null;user=null;loginTime=null;generation++; }
  function setSession(value) { if(queue)updates.push(value);else state=typeof value==="function"?value(state):value; }
  function flush(){ for(const value of updates.splice(0)) state=typeof value==="function"?value(state):value; }
  function invoke(name, result){return (...args)=>{calls.push(name);return typeof result==="function"?result(...args):Promise.resolve(result);};}
  const API={
    auth:{verify:invoke("verify",()=>Promise.resolve({user})),logout:invoke("unexpected-logout",()=>{throw Error("duplicate clear")})},
    users:{getById:invoke("profile",()=>Promise.resolve(user)),getDevices:invoke("devices",[])},
    barbers:{getByUserId:invoke("barber",{id:"FX-C"})},
    appointments:{getAll:invoke("all",[]),getByCustomerId:invoke("customer",[]),getByBarberId:invoke("byBarber",[]),create:invoke("create",APT),update:invoke("update",{})},
    notifications:{getByUserId:invoke("getNotifications",[]),create:invoke("createNotification",NOTIF),markAsRead:invoke("mark",{}),markAllAsRead:invoke("markAll",{}),delete:invoke("deleteNotification",{}),clearAll:invoke("clearNotifications",{})},
  };
  function activate(value, nextToken) {
    setStored(value,nextToken);
    const attempt=authority.begin(authority.guestRevision());assert.ok(attempt);
    const scope=authority.activate(attempt,appIdentity(value),capture(token));assert.ok(scope);seedIdle(scope);
    state={scope,user:value,appointments:[],notifications:[]};guestRevision=authority.guestRevision();
    return scope;
  }
  function replace(old,value,nextToken) { assert.notEqual(authority.retire(old),null);return activate(value,nextToken); }
  function render(snapshot=state, localMode=false) {
    const context=vm.createContext({
      USE_LOCAL_BACKEND:localMode,authority,activeScope:snapshot?.scope??null,currentUser:snapshot?.user??null,appointments:snapshot?.appointments??[],
      guestRevision, currentView, useCallback:fn=>fn, useEffect:fn=>effects.push(fn),
      setSession,setCurrentView:v=>{currentView=v;},setGuestRevision:v=>{guestRevision=v;},setIsLoading:v=>{loading=v;},
      setPreSelectedServiceId:()=>{},setPreSelectedServiceIds:()=>{},
      getAuthSession:read,setStoredUser:write,clearAuthSession:clear,captureStoredAuthRequestFence:capture,
      API,verifyAppSession,matchesAppIdentity,reduceScopedState,
      adminIdleScopes, ADMIN_IDLE_WARNING_MS, createAdminIdleController, isAdminIdleRole,
      captureAdminIdleLease:(owns)=>({lastActivity:Date.now(),owns,persist:()=>true}),
      performance:{now:()=>0}, window:{setTimeout:()=>1,clearTimeout:()=>{}},
      toast:{error:(...a)=>toasts.push(a[0])},console:{error:()=>{},warn:()=>{}},
      logUserLogout:()=>{calls.push("logout-report:"+(token??"none"));return Promise.resolve();},
      logAppointmentCreated:(...a)=> { calls.push("appointment-report"); assert.equal(typeof a.at(-1),"function");return Promise.resolve(); },
      setTimeout:fn=>{let id=++timerId;timers.set(id,{fn,type:"delay"});return id;},clearTimeout:id=>timers.delete(id),
      setInterval:fn=>{let id=++timerId;timers.set(id,{fn,type:"poll"});return id;},clearInterval:id=>timers.delete(id),
      navigator:{userAgent:"FX-DEVICE"},localStorage:{removeItem:()=>calls.push("removeTrusted")},
    },{codeGeneration:{strings:false,wasm:false}});
    vm.runInContext(appCode,context,{timeout:1000});
    return context.handlers;
  }
  return {authority,API,calls,toasts,timers,effects,activate,replace,render,read,capture,write,setStored,clear,flush,
    state:()=>state,loading:()=>loading,view:()=>currentView,queue:v=>{queue=v;}, setState:v=>{state=v;},
    setGuestRevision:v=>{guestRevision=v;},invoke};
}
function withActive(user=A) {const e=environment(),scope=e.activate(user);return {e,scope,h:e.render()};}
function assertB(e){assert.equal(e.state().user.id,"FX-B");assert.equal(e.state().appointments.length,0);assert.equal(e.state().notifications.length,0);}

test("identity exact recognized role and inactive flags; no arbitrary role escalation",()=>{
  for(const role of ["admin","staff","barber","customer"]) assert.equal(appIdentity({...A,role}).role,role);
  for(const value of [null,{},[],{...A,role:"super-admin"},{...A,id:""},{...A,id:" FX-A"},{...A,isActive:false},{...A,is_active:false}])assert.equal(appIdentity(value),null);
  assert.equal(matchesAppIdentity(B,appIdentity(A)),false);
});
test("old App scope and queued updater cannot mutate replacement or retire it",()=>{
  const {e,scope,h}=withActive(); e.queue(true);
  assert.equal(h.commitScope(scope,s=>({...s,user:{...A,name:"Old"}})),true);
  const b=e.replace(scope,B);e.flush();assertB(e);
  assert.equal(h.checkScope(scope),false);assert.equal(h.closeScope(scope,A),false);
  assert.equal(e.authority.owns(b),true);assert.equal(e.calls.includes("clear"),false);
});
test("logout is synchronous local fence, one old-bearer report, no delayed second clear",async()=>{
  const {e,scope,h}=withActive();const old=h.handleLogout();assert.equal(e.authority.owns(scope),false);
  assert.equal(e.state(),null);assert.equal(e.read().token,null);
  assert.deepEqual(e.calls,["logout-report:FX-TOKEN-FX-A","clear"]);
  const b=e.activate(B);await old;await h.handleLogout();assertB(e);assert.equal(e.authority.owns(b),true);
  assert.equal(e.calls.filter(x=>x==="clear").length,1);
});
test("stored fence loss retires old UI; no old scope repaints on storage ABA",()=>{
  const {e,scope,h}=withActive();e.setStored(B);e.setStored(A);
  assert.equal(h.checkScope(scope),false);assert.equal(e.state(),null);
  assert.equal(e.authority.owns(scope),false);
});
test("verified boot requires real-mocked server identity and full current profile even recent stored login",async()=>{
  const e=environment();e.setStored(A);
  const attempt=e.authority.begin(0);const h=e.render(null);
  await h.adoptVerifiedSession(attempt);
  assert.deepEqual(e.calls,["verify","profile","write"]);
  assert.equal(e.state().user.id,"FX-A");assert.equal(e.authority.isCurrent(e.state().scope),true);
});
test("mismatching verify identity/role cannot reach profile or render",async()=>{
  for(const wrong of [B,{...A,role:"staff"}]){
    const e=environment();e.setStored(A);e.API.auth.verify=e.invoke("verify",{user:wrong});
    const attempt=e.authority.begin(0);await e.render(null).adoptVerifiedSession(attempt);
    assert.equal(e.state(),null);assert.deepEqual(e.calls,["verify","clear"]);
  }
});
test("mismatching or inactive actual profile cannot be adopted",async()=>{
  for(const wrong of [B,{...A,isActive:false},{...A,role:"staff"}]){
    const e=environment();e.setStored(A);e.API.users.getById=e.invoke("profile",wrong);
    await e.render(null).adoptVerifiedSession(e.authority.begin(0));
    assert.equal(e.state(),null);assert.deepEqual(e.calls,["verify","profile","clear"]);
  }
});
test("recent stored profile cannot bypass failing verify and partial pair cannot call server",async()=>{
  const e=environment();e.setStored(A);e.API.auth.verify=e.invoke("verify",()=>Promise.reject(denied));
  await e.render(null).adoptVerifiedSession(e.authority.begin(0));assert.deepEqual(e.calls,["verify","clear"]);assert.equal(e.state(),null);
  const f=environment();f.setStored(A,"");await f.render(null).adoptVerifiedSession(f.authority.begin(0));assert.deepEqual(f.calls,[]);assert.equal(f.read().user.id,A.id);
});
test("account-wide revocation denies before stored write",async()=>{
  const e=environment();e.setStored(A);e.API.users.getById=e.invoke("profile",{...A,deviceRevocationTs:"2035-01-01T00:00:00Z"});
  await e.render(null).adoptVerifiedSession(e.authority.begin(0));assert.equal(e.state(),null);assert.deepEqual(e.calls,["verify","profile","clear"]);
});
test("fresh login callback must match stored identity; valid callback verifies before render",async()=>{
  let e=environment();e.setStored(A);await e.render(null).handleLogin(B);assert.equal(e.state(),null);assert.deepEqual(e.calls,["clear"]);
  e=environment();e.setStored(A);await e.render(null).handleLogin(A);assert.equal(e.state().user.id,A.id);assert.deepEqual(e.calls,["verify","profile","write"]);
});
test("old guest render callback rejected after navigation",async()=>{
  const e=environment(),h=e.render(null);
  assert.equal(h.navigateGuest("register",0),true);
  e.setStored(A);await h.handleLogin(A);assert.equal(e.state(),null);assert.equal(e.calls.includes("verify"),false);
  // LoginPage writes before callback; full stale handoff/token adoption is not tested here.
});
for(const fail of [false,true]){
  test("retired bootstrap "+(fail?"failure":"success")+" cannot clear or update new scope",async()=>{
    const e=environment();e.setStored(A);const d=deferred();e.API.auth.verify=e.invoke("verify",()=>d.promise);
    const h=e.render(null),attempt=e.authority.begin(0);const old=h.adoptVerifiedSession(attempt);
    assert.equal(e.authority.navigate(0),1);e.activate(B);
    fail?d.reject(denied):d.resolve({user:A});await old;assertB(e);
    assert.deepEqual(e.calls,["verify"]);
  });
}
test("storage write failure and same-token role mismatch fail closed without adopting",async()=>{
  const authority=createAppSessionFence();const attempt=authority.begin(0);let stored={token:"FX-T",user:A,loginTime:"1"};
  await assert.rejects(verifyAppSession(authority,attempt,{read:()=>stored,capture:()=>()=>true,verify:async()=>({user:A}),profile:async()=>({...A,name:"FX-new"}),write:()=>{}}),/verification required/);
});
for(const method of ["fetchAppointments","fetchNotifications","refreshUserProfile"]){
  for(const failure of [false,true]){
    test(method+" late "+(failure?"401":"success")+" cannot clear/paint replacement",async()=>{
      const {e,scope,h}=withActive(),d=deferred();
      if(method==="fetchAppointments")e.API.appointments.getAll=e.invoke("all",()=>d.promise);
      if(method==="fetchNotifications")e.API.notifications.getByUserId=e.invoke("getNotifications",()=>d.promise);
      if(method==="refreshUserProfile")e.API.users.getById=e.invoke("profile",()=>d.promise);
      const pending=h[method](scope);e.replace(scope,B);
      if(failure)d.reject(denied);else d.resolve(method==="fetchAppointments"?[APT]:method==="fetchNotifications"?[NOTIF]:A);
      await pending;assertB(e);assert.equal(e.calls.includes("clear"),false);assert.equal(e.calls.includes("write"),false);assert.equal(e.toasts.length,0);
    });
  }
}
test("current numeric 401 logs out; unrelated 403 keeps session",async()=>{
  for(const [error,expected] of [[denied,false],[forbidden,true]]){
    const {e,scope,h}=withActive();e.API.appointments.getAll=e.invoke("all",()=>Promise.reject(error));await h.fetchAppointments(scope);
    assert.equal(e.authority.owns(scope),expected);assert.equal(e.state()!==null,expected);
  }
});
test("barber lookup late rejection does not start old fallback or notify",async()=>{
  const {e,scope,h}=withActive(BARBER),d=deferred();e.API.barbers.getByUserId=e.invoke("barber",()=>d.promise);
  const pending=h.fetchAppointments(scope);e.replace(scope,B);d.reject(Error("fixture lookup"));
  await pending;assertB(e);assert.deepEqual(e.calls,["barber"]);
});
test("same-scope appointment/notification success commits scoped rows",async()=>{
  const {e,scope,h}=withActive();
  e.API.appointments.getAll=e.invoke("all",[APT]);e.API.notifications.getByUserId=e.invoke("getNotifications",[NOTIF]);
  await h.fetchAppointments(scope);await h.fetchNotifications(scope);
  assert.equal(e.state().appointments[0].id,APT.id);assert.equal(e.state().notifications[0].id,NOTIF.id);
});
test("profile callback cannot forge identity or role; same-scope reads authoritative profile",async()=>{
  let {e,scope,h}=withActive();h.handleUserUpdate(B);assert.equal(e.state(),null);assert.equal(e.calls.includes("write"),false);
  ({e,scope,h}=withActive());const d=deferred();e.API.users.getById=e.invoke("profile",()=>d.promise);
  h.handleUserUpdate({...A,name:"Untrusted display"});assert.equal(e.state().user.name,A.name);e.replace(scope,B);d.resolve(A);await turn();assertB(e);assert.equal(e.calls.includes("write"),false);
});
test("appointment creation late result rejects without repaint or telemetry",async()=>{
  const {e,scope,h}=withActive(),d=deferred();e.API.appointments.create=e.invoke("create",()=>d.promise);
  const p=h.handleAddAppointment(APT);e.replace(scope,B);d.resolve(APT);await assert.rejects(p,/Session changed/);
  assertB(e);assert.deepEqual(e.calls,["create"]);assert.equal(e.toasts.length,0);
});
test("current appointment creation preserves result, scoped optimistic row and guarded report",async()=>{
  const {e,h}=withActive();const result=await h.handleAddAppointment(APT);assert.equal(result.id,APT.id);
  assert.equal(e.state().appointments[0].id,APT.id);assert.deepEqual(e.calls,["create","appointment-report"]);
});
test("multi-appointment update cannot dispatch second request or revert after switch",async()=>{
  const {e,scope,h}=withActive(),d=deferred();e.API.appointments.update=e.invoke("update",()=>d.promise);
  const p=h.handleUpdateAppointments([APT,APT2]);e.replace(scope,B);d.resolve({});await assert.rejects(p,/Session changed/);
  assertB(e);assert.deepEqual(e.calls,["update"]);
});
for(const [method,apiMethod,arg] of [["handleAddNotification","create",NOTIF],["handleMarkNotificationAsRead","markAsRead","FX-N1"],["handleMarkAllNotificationsAsRead","markAllAsRead","FX-A"],["handleDeleteNotification","delete","FX-N1"],["handleClearAllNotifications","clearAll","FX-A"]]){
  for(const failure of [false,true]){
    test(method+" retired "+(failure?"401":"success")+" continuation denied",async()=>{
      const {e,scope,h}=withActive(),d=deferred();e.API.notifications[apiMethod]=e.invoke("notification-mutation",()=>d.promise);
      const p=h[method](arg);e.replace(scope,B);failure?d.reject(denied):d.resolve(NOTIF);
      await p;assertB(e);assert.deepEqual(e.calls,["notification-mutation"]);assert.equal(e.toasts.length,0);
    });
  }
}
test("delayed refresh and pending poll cannot act after retirement",async()=>{
  const {e,scope}=withActive();const d=deferred();e.API.users.getById=e.invoke("profile",()=>d.promise);
  // Render registered boot, initial and poll effects. Invoke only the two active effects.
  e.render();const cleanup1=e.effects.at(-2)(),cleanup2=e.effects.at(-1)();
  const delay=[...e.timers.values()].find(x=>x.type==="delay"),poll=[...e.timers.values()].find(x=>x.type==="poll");
  const p=poll.fn();e.replace(scope,B);delay.fn();d.resolve({...A,isActive:false});await p;
  cleanup1();cleanup2();assertB(e);assert.deepEqual(e.calls,["all","profile"]);assert.equal(e.timers.size,0);assert.equal(e.toasts.length,0);
});
function telemetry(opts={}) {
  const calls=[];let live=true;const check=()=>live;
  const context=vm.createContext({
    createAuditLog:()=>{calls.push("audit");return opts.audit?.promise??Promise.resolve();},
    createDirectNotification:(data,guard)=>{calls.push("direct:"+data.user_id);assert.ok(!guard||guard());return opts.direct?.promise??Promise.resolve(true);},
    API:{notifications:{create:x=>{calls.push("fallback:"+x.userId);return Promise.resolve();}}},
    console:{error:()=>{},warn:()=>{}},
  },{codeGeneration:{strings:false,wasm:false}});
  vm.runInContext(auditCode,context,{timeout:1000});
  const args=[A.id,A.role,A.name,A.email,APT.id,{service:"FX",barber:"FX",barberId:BARBER.id,date:"2030-01-01",time:"09:00",price:1}];
  return {calls,check,retire:()=>{live=false;},h:context.handlers,args};
}
test("appointment audit chain cannot start admin/barber notifications after late audit",async()=>{
  const d=deferred(),e=telemetry({audit:d});const p=e.h.logAppointmentCreated(...e.args,e.check);
  e.retire();d.resolve();await p;assert.deepEqual(e.calls,["audit"]);
});
test("late direct failure does not start fallback or barber report",async()=>{
  const d=deferred(),e=telemetry({direct:d});const p=e.h.logAppointmentCreated(...e.args,e.check);await turn();
  assert.deepEqual(e.calls,["audit","direct:admin"]);e.retire();d.reject(Error("fixture direct fail"));await p;assert.deepEqual(e.calls,["audit","direct:admin"]);
});
test("late direct success does not start subsequent barber report",async()=>{
  const d=deferred(),e=telemetry({direct:d});const p=e.h.logAppointmentCreated(...e.args,e.check);await turn();
  e.retire();d.resolve(true);await p;assert.deepEqual(e.calls,["audit","direct:admin"]);
});
test("telemetry live/default caller controls preserve normal direct and failure fallback",async()=>{
  const e=telemetry();await e.h.logAppointmentCreated(...e.args);assert.deepEqual(e.calls,["audit","direct:admin","direct:FX-C"]);
  const d=deferred(),f=telemetry({direct:d});const p=f.h.logAppointmentCreated(...f.args,f.check);await turn();d.reject(Error("fixture failure"));await p;
  assert.deepEqual(f.calls,["audit","direct:admin","fallback:admin","direct:FX-C","fallback:FX-C"]);
});
function directFixture() {
  const calls=[],admin=deferred(),insert=deferred();let live=true;
  const supabase={from(table){calls.push("from:"+table);return table==="users"?{select(){return {eq(){calls.push("admin-read");return admin.promise;}};}}:{insert(payload){calls.push("insert:"+payload.length);return insert.promise;}};}};
  const context=vm.createContext({supabase,console:{error:()=>{},warn:()=>{}}},{codeGeneration:{strings:false,wasm:false}});
  vm.runInContext(directCode,context,{timeout:1000});
  return {h:context.handlers,calls,admin,insert,check:()=>live,retire:()=>{live=false;}};
}
test("direct admin list old success cannot dispatch later insert",async()=>{
  const e=directFixture();const p=e.h.createDirectNotification({user_id:"admin",type:"fixture",actor_id:A.id},e.check);
  e.retire();e.admin.resolve({data:[{id:"FX-ADMIN"}],error:null});assert.equal(await p,null);
  assert.deepEqual(e.calls,["from:users","admin-read"]);
});
test("old direct admin rejection and old insert rejection remain no fallback signal",async()=>{
  let e=directFixture(),p=e.h.createDirectNotification({user_id:"admin",type:"fixture"},e.check);
  e.retire();e.admin.reject(Error("stale list"));assert.equal(await p,null);assert.deepEqual(e.calls,["from:users","admin-read"]);
  e=directFixture();p=e.h.createDirectNotification({user_id:BARBER.id,type:"fixture"},e.check);e.retire();e.insert.reject(Error("stale insert"));assert.equal(await p,null);assert.deepEqual(e.calls,["from:notifications","insert:1"]);
});
test("direct default live caller still batches unique admin targets, excluding actor",async()=>{
  const e=directFixture(),p=e.h.createDirectNotification({user_id:"admin",actor_id:A.id,type:"fixture"});
  e.admin.resolve({data:[{id:A.id},{id:"FX-ADMIN"},{id:"FX-ADMIN"}],error:null});await turn();
  e.insert.resolve({error:null});assert.equal(await p,true);assert.deepEqual(e.calls,["from:users","admin-read","from:notifications","insert:1"]);
});
test("App render binds role dashboards and chatbot to scope sequence; no recent timestamp bypass",()=>{
  assert.equal((src.match(/key=\{activeScope\?\.sequence\}/g)||[]).length,4);
  assert.ok(src.includes("key={guestRevision}"));
  assert.ok(!src.includes("isRecentLogin") && !src.includes("setCurrentUser(") && !src.includes("__isLoggingOut"));
});

test("pre-login or detached scope cannot claim pending after a later scope",async()=>{
  const e=environment();const d=deferred();e.setStored(A);
  e.API.users.getById=e.invoke("profile",()=>d.promise);
  const h=e.render(null),old=h.adoptVerifiedSession(e.authority.begin(0));await turn();
  assert.deepEqual(e.calls,["verify","profile"]);
  e.authority.detach();e.activate(B);d.resolve(A);await old;assertB(e);
  assert.deepEqual(e.calls,["verify","profile"]);
});
test("direct helper and entire telemetry chain reject retired scope before first dispatch",async()=>{
  const a=telemetry();a.retire();await a.h.logAppointmentCreated(...a.args,a.check);assert.deepEqual(a.calls,[]);
  const d=directFixture();d.retire();assert.equal(await d.h.createDirectNotification({user_id:"admin"},d.check),null);assert.deepEqual(d.calls,[]);
});
test("ordinary missing session does not call provider or create an App scope",async()=>{
  const e=environment();await e.render(null).adoptVerifiedSession(e.authority.begin(0));
  assert.equal(e.state(),null);assert.equal(e.loading(),false);assert.deepEqual(e.calls,[]);
});
test("verified attempt whose storage changes before profile call is rejected without writing",async()=>{
  const e=environment(),d=deferred();e.setStored(A);e.API.auth.verify=e.invoke("verify",()=>d.promise);
  const p=e.render(null).adoptVerifiedSession(e.authority.begin(0));e.setStored(B);d.resolve({user:A});await p;
  assert.equal(e.state(),null);assert.equal(e.read().user.id,B.id);assert.deepEqual(e.calls,["verify"]);
});

test("explicit current local backend mode has no hosted verification fallback",async()=>{
  const e=environment();e.setStored(A);const h=e.render(null,true);
  await h.adoptVerifiedSession(e.authority.begin(0));assert.equal(e.state(),null);assert.deepEqual(e.calls,["clear"]);
  const f=environment();f.setStored(A);await f.render(null,true).handleLogin(A);assert.equal(f.state(),null);assert.deepEqual(f.calls,["clear"]);
});

// Regression: storage can move before React adopts the new session, even to
// exactly the same user, role and bearer string under a new generation.
for (const replacement of [A,B]) {
  test("old logout preserves unadopted login for "+replacement.id,async()=>{
    const {e,scope,h}=withActive();e.setStored(replacement);
    await h.handleLogout();assert.equal(e.state(),null);assert.equal(e.authority.owns(scope),false);
    assert.equal(e.read().user.id,replacement.id);assert.deepEqual(e.calls,[]);
    const a=e.authority.begin(e.authority.guestRevision());assert.ok(a);await e.render(null).adoptVerifiedSession(a);
    assert.equal(e.state().user.id,replacement.id);assert.deepEqual(e.calls,["verify","profile","write"]);
  });
  test("failed old profile handoff leaves stored "+replacement.id+" untouched",async()=>{
    const e=environment(),d=deferred();e.setStored(A);e.API.users.getById=e.invoke("profile",()=>d.promise);
    const h=e.render(null),p=h.handleLogin(A);await turn();e.setStored(replacement);d.reject(denied);await p;
    assert.equal(e.state(),null);assert.equal(e.loading(),false);assert.equal(e.read().user.id,replacement.id);
    assert.deepEqual(e.calls,["verify","profile"]);assert.deepEqual(e.toasts,[]);
  });
}
test("a guest page without a pending storage lease cannot clear a newly written login",()=>{
  const e=environment(),h=e.render(null);e.setStored(B);
  assert.equal(h.navigateGuest("login",0),true);assert.equal(e.read().user.id,B.id);assert.deepEqual(e.calls,[]);
});
for(const changed of [false,true]){
  test("guest navigation cancels boot and clears only still-owned storage: replacement="+changed,async()=>{
    const e=environment(),d=deferred();e.setStored(A);e.API.auth.verify=e.invoke("verify",()=>d.promise);
    const h=e.render(null),a=e.authority.begin(0),p=h.adoptVerifiedSession(a);
    if(changed)e.setStored(B);
    assert.equal(h.navigateGuest("register",0),true);d.resolve({user:A});await p;
    assert.equal(e.state(),null);assert.equal(e.authority.isPending(a),false);
    assert.equal(e.read().user?.id??null,changed?B.id:null);assert.deepEqual(e.calls,changed?["verify"]:["verify","clear"]);
  });
}
test("logout rechecks storage ownership after synchronous reporting side effects",async()=>{
  const {e,scope,h}=withActive(),push=e.calls.push.bind(e.calls);
  e.calls.push=(...items)=>{const result=push(...items);if(items.some(x=>x.startsWith("logout-report:"))) e.setStored(B);return result;};
  await h.handleLogout();assert.equal(e.state(),null);assert.equal(e.authority.owns(scope),false);
  assert.equal(e.read().user.id,B.id);assert.deepEqual(e.calls.slice(),["logout-report:FX-TOKEN-FX-A"]);
});
test("retired or duplicate attempt cannot bind a different storage lease",()=>{
  const a=createAppSessionFence(),first=a.begin(0),yes=()=>true,no=()=>false;
  assert.equal(a.bindPendingStorage(first,yes),true);assert.equal(a.bindPendingStorage(first,no),false);
  assert.equal(a.pendingStorage(),yes);a.cancel(first);assert.equal(a.pendingStorage(),null);
  const next=a.begin(0);assert.equal(a.bindPendingStorage(first,no),false);assert.equal(a.bindPendingStorage(next,null),true);
  assert.equal(a.bindPendingStorage(next,yes),false);assert.equal(a.pendingStorage(),null);
});

for (const token of [null, ""]) {
  test("stored profile with " + (token === null ? "missing" : "empty") + " bearer cannot be adopted or cleared", async () => {
    const e=environment();e.setStored(A,token);await e.render(null).handleLogin(A);
    assert.equal(e.state(),null);assert.equal(e.loading(),false);assert.equal(e.read().token,token);
    assert.equal(e.read().user.id,A.id);assert.deepEqual(e.calls,[]);assert.deepEqual(e.toasts,[]);
  });
}

test("appointment ambiguous transport failure preserves original error and tells customer to check history/contact shop without a retry",async()=>{
 const {e,scope,h}=withActive();const unknown=new Error("fictional transport result missing");
 e.API.appointments.create=e.invoke("create",()=>Promise.reject(unknown));
 await assert.rejects(h.handleAddAppointment(APT),err=>err===unknown);
 assert.deepEqual(e.calls,["create"]);assert.equal(e.state().appointments.length,0);assert.equal(e.authority.owns(scope),true);
 assert.deepEqual(e.toasts,["We could not confirm whether an appointment was created. Check your appointment history or contact the shop."]);
 assert.doesNotMatch(e.toasts.join(" "),/try again|choose another time|book again|was not created/i);
});
test("appointment malformed response after dispatch does not invite retransmission or assume no appointment",async()=>{
 const {e,scope,h}=withActive();e.API.appointments.create=e.invoke("create",null);
 await assert.rejects(h.handleAddAppointment(APT),err=>err?.name==="TypeError");
 assert.deepEqual(e.calls,["create"]);assert.equal(e.state().appointments.length,0);assert.equal(e.authority.owns(scope),true);
 assert.deepEqual(e.toasts,["We could not confirm whether an appointment was created. Check your appointment history or contact the shop."]);
});
test("appointment rejection after session replacement never displays uncertainty about old account in the new account",async()=>{
 const {e,scope,h}=withActive(),d=deferred();e.API.appointments.create=e.invoke("create",()=>d.promise);
 const p=h.handleAddAppointment(APT);const b=e.replace(scope,B);d.reject(Error("fictional lost response"));
 await assert.rejects(p,/Session changed/);assertB(e);assert.equal(e.authority.owns(b),true);assert.deepEqual(e.calls,["create"]);assert.deepEqual(e.toasts,[]);
});
test("appointment explicit 401 still retires only the same scoped session rather than changing auth wording",async()=>{
 const {e,scope,h}=withActive();e.API.appointments.create=e.invoke("create",()=>Promise.reject(denied));
 await assert.rejects(h.handleAddAppointment(APT),/Session changed/);assert.equal(e.authority.owns(scope),false);assert.equal(e.state(),null);
 assert.deepEqual(e.toasts,["Session Expired"]);assert.deepEqual(e.calls,["create","clear"]);
});
test("appointment unrelated 403 remains scoped and the original error is returned without exposing provider message or suggesting repeat",async()=>{
 const {e,scope,h}=withActive();e.API.appointments.create=e.invoke("create",()=>Promise.reject(forbidden));
 await assert.rejects(h.handleAddAppointment(APT),err=>err===forbidden);assert.equal(e.authority.owns(scope),true);
 assert.deepEqual(e.calls,["create"]);assert.deepEqual(e.toasts,["We could not confirm whether an appointment was created. Check your appointment history or contact the shop."]);
});
