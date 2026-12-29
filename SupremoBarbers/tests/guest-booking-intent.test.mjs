import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { createAppSessionFence } from "../src/utils/appSessionFence.ts";

// Source-only callback and pure session-fence oracle. No App/React, provider,
// session storage, booking, payment, real account, API, DOM or browser.
const app = (await readFile(new URL("../src/App.tsx", import.meta.url),"utf8")).replace(/\r\n/g,"\n");
const customer = (await readFile(new URL("../src/features/customer/CustomerWorkspace.tsx", import.meta.url),"utf8")).replace(/\r\n/g,"\n");
const start = "  const navigateGuest = useCallback(";
const end = "  const handleLogin = useCallback(";
assert.equal(app.split(start).length,2);assert.equal(app.split(end).length,2);
const navSource = app.slice(app.indexOf(start),app.indexOf(end));
const land = app.match(/onServiceClick=\{(\(serviceId\) => \{[\s\S]*?\n\s*\})\}/);
assert.ok(land);assert.match(land[1],/navigateGuest\("register", guestRevision\)/);
const exactProp = name => {
 const re = new RegExp(name+'=\\{(\\(\\) => navigateGuest\\("[^"]+", guestRevision\\))\\}');
 const match=app.match(re);assert.ok(match,name);return match[1];
};
const back = exactProp("onBack");
const source = stripTypeScriptTypes(navSource + "\nglobalThis.handlers={navigateGuest,select:"+land[1]+",getStarted:"+exactProp("onGetStarted")+",signIn:"+exactProp("onLogin")+",terms:"+exactProp("onNavigateToTerms")+",privacy:"+exactProp("onNavigateToPrivacy")+",back:"+back+"};");
const effect = customer.match(/useEffect\(\(\) => \{\n\s*if \(preSelectedServiceId \|\| preSelectedSlot\) setActiveSection\("book"\);\n\s*\}, \[preSelectedServiceId, preSelectedSlot\]\);/);
assert.ok(effect,"exact customer selection effect");
function workspaceSection(single) {
 let section="overview";
 vm.runInNewContext(effect[0],{preSelectedServiceId:single,preSelectedSlot:null,useEffect:fn=>fn(),setActiveSection:v=>{section=v;}},{timeout:1000,contextCodeGeneration:{strings:false,wasm:false}});
 return section;
}
function mock(seed=null,multi=[]) {
 const authority=createAppSessionFence(), calls=[];
 let single=seed, many=[...multi], currentView="landingpage", rev=authority.guestRevision(), loading=false;
 function render(revision=rev) {
  const context=vm.createContext({
   authority,guestRevision:revision,useCallback:fn=>fn,
   setPreSelectedServiceId:v=>{calls.push(["single",v]);single=v;},
   setPreSelectedServiceIds:v=>{calls.push(["multi",[...v]]);many=[...v];},
   setCurrentView:v=>{currentView=v;},setGuestRevision:v=>{rev=v;},setIsLoading:v=>{loading=v;},
   clearOwnedAppStorage:owns=>{calls.push(["cleanup",owns?owns():false]);return false;},
  },{codeGeneration:{strings:false,wasm:false}});
  vm.runInContext(source,context,{timeout:1000});
  return context.handlers;
 }
 function activate(role="customer") {
  const attempt=authority.begin(rev);assert.ok(attempt);
  const id={id:"FX-" + role,role};
  const scope=authority.activate(attempt,id,()=>true);assert.ok(scope);return scope;
 }
 return {authority, render, activate, calls, single:()=>single,many:()=>many,view:()=>currentView,revision:()=>rev,loading:()=>loading};
}
test("abandoned service A then Back clears selection and previous multi intent",()=>{
 const m=mock();m.render().select("FX-SERVICE-A");assert.equal(m.single(),"FX-SERVICE-A");assert.equal(m.view(),"register");
 m.render().back();assert.equal(m.view(),"landingpage");assert.equal(m.single(),null);assert.deepEqual(m.many(),[]);
});
test("abandoned service A then generic auth and fictional customer workspace stays overview",()=>{
 const m=mock();m.render().select("FX-SERVICE-A");m.render().back();m.render().signIn();assert.equal(m.view(),"login");
 m.activate();assert.equal(m.single(),null);assert.equal(workspaceSection(m.single()),"overview");
});
test("all accepted unrelated guest destinations clear old select and multi fields",()=>{
 for(const [event,view] of [["getStarted","register"],["signIn","login"],["terms","terms"],["privacy","privacy"],["back","landingpage"]]){
  const m=mock("FX-OLD",["FX-MULTI"]);m.render()[event]();assert.equal(m.view(),view);assert.equal(m.single(),null,event);assert.deepEqual(m.many(),[],event);assert.equal(m.revision(),1);
 }
});
test("intended fresh service choice supersedes old single/multi and survives fictional customer auth handoff",()=>{
 const m=mock("FX-OLD",["FX-MULTI"]);m.render().select("FX-SERVICE-B");assert.equal(m.view(),"register");assert.equal(m.single(),"FX-SERVICE-B");assert.deepEqual(m.many(),[]);
 m.activate("customer");assert.equal(m.single(),"FX-SERVICE-B");assert.equal(workspaceSection(m.single()),"book");
});
test("old landing and auth callbacks cannot clear or overwrite fresh B",()=>{
 const m=mock();const staleLand=m.render();staleLand.select("FX-SERVICE-A");const staleAuth=m.render();staleAuth.back();m.render().select("FX-SERVICE-B");
 const calls=m.calls.length;staleLand.select("FX-OLD");staleAuth.back();staleLand.signIn();assert.equal(m.calls.length,calls);assert.equal(m.single(),"FX-SERVICE-B");assert.equal(m.view(),"register");
});
test("guard rejects stale active-role navigation without touching current intent",()=>{
 for(const role of ["customer","barber","admin","staff"]){
  const m=mock();const old=m.render();old.select("FX-SERVICE-B");const current=m.render();m.activate(role);
  const calls=m.calls.length;old.select("FX-OLD");current.back();current.signIn();assert.equal(m.calls.length,calls);assert.equal(m.single(),"FX-SERVICE-B");assert.deepEqual(m.many(),[]);
 }
});
test("pending fictional login cancellation retains exact previous cleanup authority; rejected stale callback no cleanup",()=>{
 const m=mock("FX-OLD",["FX-MULTI"]);const attempt=m.authority.begin(0);assert.ok(attempt);let leaseReads=0;
 const owns=()=>{leaseReads++;return true;};assert.equal(m.authority.bindPendingStorage(attempt,owns),true);
 const h=m.render();assert.equal(h.navigateGuest("terms",0),true);assert.equal(m.authority.isPending(attempt),false);assert.equal(leaseReads,1);assert.deepEqual(m.calls[0],["cleanup",true]);assert.equal(m.single(),null);assert.deepEqual(m.many(),[]);
 const n=m.calls.length;assert.equal(h.navigateGuest("privacy",0),false);assert.equal(m.calls.length,n);assert.equal(leaseReads,1);
});
test("only actual customer dashboard receives selection; local auth tab path and logout reset retained",()=>{
 const customerBranch=app.indexOf('if (currentUser.role === "customer") {');assert.ok(customerBranch>0);
 const dashboard=app.indexOf("const renderDashboard =");assert.ok(dashboard>0&&dashboard<customerBranch);
 const earlier=app.slice(dashboard,customerBranch),later=app.slice(customerBranch);
 assert.doesNotMatch(earlier,/preSelectedServiceId=|preSelectedServiceIds=/);assert.match(later,/preSelectedServiceId=\{preSelectedServiceId\}/);assert.match(later,/preSelectedServiceIds=\{preSelectedServiceIds\}/);
 assert.match(later,/onClearPreSelectedService=\{\(\) => \{ if \(checkScope\(activeScope\)\) setPreSelectedServiceId\(null\); \}\}/);
 assert.match(app,/defaultTab=\{\s*currentView === "register" \? "register" : "login"\s*\}/);
 assert.match(app,/if \(navigateGuest\("register", guestRevision\)\) setPreSelectedServiceId\(serviceId\);/);
 const close=app.slice(app.indexOf("  const closeScope ="),app.indexOf("  const checkScope ="));assert.match(close,/setPreSelectedServiceId\(null\);/);assert.match(close,/setPreSelectedServiceIds\(\[\]\);/);
});
