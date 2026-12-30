import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFileSync} from 'node:fs';import {stripTypeScriptTypes} from 'node:module';
import {sortAuditLogs} from '../src/utils/auditLogSorting.ts';
import {matchesAuditStatus} from '../src/utils/auditLogStatus.ts';
import {convertToCSV} from '../src/utils/exportUtils.ts';

const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const ui=read('../src/features/admin/AuditLogs.tsx');
const authText=read('../src/utils/authStorage.ts');
const strip=s=>stripTypeScriptTypes(s,{mode:'strip'});
function section(a,b){assert.equal(ui.split(a).length,2,a);const i=ui.indexOf(a),j=ui.indexOf(b,i+a.length);assert.ok(j>i,b);return ui.slice(i,j);}
const request=strip(section('  // One active request owns each loaded snapshot.','  const activeLoad ='));
const view=strip(section('  const activeLoad =','  useEffect(() => {\n    setCurrentPage(1);'));
const handler=strip(section('  const handleExportCSV = () => {','  // Calculate stats'));
const authCode=strip(authText.replace(/^export /gm,''))+'\nglobalThis.auth={setAuthSession,clearAuthSession,getStoredAuthToken,captureStoredAuthRequestFence};';
const memory=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)};};
let nonce=0;
function realm(login=true){
 const window={sessionStorage:memory(),localStorage:memory(),crypto:{randomUUID:()=>`00000000-0000-0000-0000-${String(++nonce).padStart(12,'0')}`}};
 const ctx=vm.createContext({window},{codeGeneration:{strings:false,wasm:false}});
 vm.runInContext(authCode,ctx,{timeout:1000});
 const a=ctx.auth;
 if(login)a.setAuthSession({id:'FX-A',role:'admin',branchId:'FX-B'},'FX-TOKEN');
 return a;
}
const deferred=()=>{let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j});return {resolve,reject,promise};};
const tick=async()=>{for(let i=0;i<20;i++)await Promise.resolve()};
const row=(id,extra={})=>({id,userId:'FX-actor',userName:'Alex Moreno',userRole:'barber',action:'appointment_completed',entityType:'booking',description:'Fictional event',status:'success',createdAt:'2027-01-01T03:00:00Z',...extra});
const plain=v=>JSON.parse(JSON.stringify(v));
function lifecycle(auth,initial={status:'loading'}){
 let load=initial;const calls=[],writes=[],pages=[];
 function effect(getAll,isActive=true){
  let cleanup;
  const c=vm.createContext({isActive,getStoredAuthToken:auth.getStoredAuthToken,captureStoredAuthRequestFence:auth.captureStoredAuthRequestFence,
   setLoad(v){load=v;writes.push(v.status);},setCurrentPage(v){pages.push(v);},useEffect(fn){cleanup=fn();},API:{auditLogs:{getAll(){calls.push('getAll');return getAll();}}}},
   {codeGeneration:{strings:false,wasm:false}});
  vm.runInContext(request,c,{timeout:1000});return ()=>cleanup();
 }
 return {effect,load:()=>load,calls,writes,pages};
}
function render(load,{isActive=true,searchTerm='',filterStatus='all',sortDirection='desc',sinkThrows=false}={}){
 const exports=[],messages=[];
 const c=vm.createContext({load,isActive,searchTerm,filterStatus,sortDirection,sortAuditLogs,matchesAuditStatus,
  toast:{error:m=>messages.push(['error',m]),info:m=>messages.push(['info',m]),success:m=>messages.push(['success',m])},
  exportToCSV(rows,headers,name){if(sinkThrows)throw Error('FX download request failure');exports.push({rows:plain(rows),headers:plain(headers),name,csv:convertToCSV(rows,headers)});}},
  {codeGeneration:{strings:false,wasm:false}});
 vm.runInContext(view+handler+'\nglobalThis.out={activeLoad,logs,isLoading,loadError,filteredLogs,sortedLogs,getActorDisplay,handleExportCSV};',c,{timeout:1000});
 return {...c.out,exports,messages};
}
test('one exact active fetch and no prior or placeholder snapshot; accepted empty distinct from error',async()=>{
 const auth=realm(),f=lifecycle(auth),d=deferred();f.effect(()=>d.promise);
 assert.deepEqual(f.calls,['getAll']);const pending=render(f.load());assert.equal(pending.activeLoad,null);assert.equal(pending.isLoading,true);
 pending.handleExportCSV();assert.equal(pending.exports.length,0);assert.equal(pending.messages[0][0],'error');
 d.resolve([]);await tick();const ready=render(f.load());assert.ok(ready.activeLoad);assert.equal(ready.logs.length,0);assert.equal(ready.loadError,false);assert.deepEqual(f.pages,[1]);
 ready.handleExportCSV();assert.equal(ready.exports.length,0);assert.equal(ready.messages[0][0],'error');assert.match(ready.messages[0][1],/No loaded audit logs match/);
});
test('inactive or tokenless actual auth does not make an audit request or export',async()=>{
 const inactive=lifecycle(realm());inactive.effect(async()=>[row('FX-1')],false);
 assert.equal(inactive.calls.length,0);assert.equal(inactive.load().status,'error');assert.equal(render(inactive.load(),{isActive:false}).activeLoad,null);
 const noToken=lifecycle(realm(false));noToken.effect(async()=>[row('FX-1')]);await tick();
 assert.equal(noToken.calls.length,0);const result=render(noToken.load());assert.equal(result.activeLoad,null);assert.equal(result.loadError,true);
 result.handleExportCSV();assert.equal(result.exports.length,0);assert.equal(result.messages[0][0],'error');
});
test('effect cleanup retires old fulfilled and rejected requests; only latest mounted active result survives',async()=>{
 for(const rejectOld of [false,true]){
  const auth=realm(),f=lifecycle(auth),old=deferred(),next=deferred();
  const stop=f.effect(()=>old.promise);stop();
  f.effect(()=>next.promise);assert.deepEqual(f.calls,['getAll','getAll']);
  next.resolve([row('FX-new')]);await tick();const before=f.writes.length;
  if(rejectOld)old.reject(Error('FX-old'));else old.resolve([row('FX-old')]);
  await tick();assert.equal(f.writes.length,before);assert.equal(render(f.load()).logs[0].id,'FX-new');
 }
});
test('same-bearer auth clear/re-login while loading retires response and no stale info or export',async()=>{
 const auth=realm(),f=lifecycle(auth),d=deferred();f.effect(()=>d.promise);
 auth.clearAuthSession();auth.setAuthSession({id:'FX-A',role:'admin',branchId:'FX-B'},'FX-TOKEN');
 d.resolve([row('FX-old')]);await tick();const r=render(f.load());
 assert.equal(r.activeLoad,null);assert.equal(r.loadError,true);r.handleExportCSV();assert.equal(r.exports.length,0);
 assert.ok(r.messages.every(x=>x[0]==='error'));
});
test('successful snapshot becomes immediately stale on real auth-storage clear even if same token is reissued; captured handler held',async()=>{
 const auth=realm(),f=lifecycle(auth);f.effect(async()=>[row('FX-old')]);await tick();
 const loaded=f.load(),captured=render(loaded);assert.ok(captured.activeLoad);
 auth.clearAuthSession();auth.setAuthSession({id:'FX-A',role:'admin',branchId:'FX-B'},'FX-TOKEN');
 assert.equal(captured.activeLoad.isCurrent(),false);captured.handleExportCSV();assert.equal(captured.exports.length,0);
 const rerender=render(loaded);assert.equal(rerender.activeLoad,null);assert.equal(rerender.logs.length,0);
});
test('refresh or failed request cannot reuse prior rows or an old captured handler',async()=>{
 const auth=realm(),f=lifecycle(auth);const stop=f.effect(async()=>[row('FX-old')]);await tick();
 const captured=render(f.load());stop();const d=deferred();f.effect(()=>d.promise);
 assert.equal(render(f.load()).isLoading,true);captured.handleExportCSV();assert.equal(captured.exports.length,0);
 d.reject(Error('fictional load failure'));await tick();const failed=render(f.load());
 assert.equal(failed.activeLoad,null);assert.equal(failed.loadError,true);failed.handleExportCSV();assert.equal(failed.exports.length,0);
});
test('malformed non-array, null row, array row and sparse array hold whole load, never pretend empty',async()=>{
 for(const input of [null,{},[null],[[row('FX-1')]],new Array(1)]){
  const f=lifecycle(realm());f.effect(async()=>input);await tick();const r=render(f.load());
  assert.equal(r.activeLoad,null);assert.equal(r.loadError,true);r.handleExportCSV();assert.equal(r.exports.length,0);
 }
});
test('real filtered/sorted loaded export keeps actor names, statuses and descriptions, scope and qualified initiation; no raw ID columns or successful save claim',async()=>{
 const rows=[row('FX-R1',{userName:'Ana María',createdAt:'2027-01-01T01:00:00Z',status:'failed',description:'First detail'}),row('FX-R2',{userName:'Ana María',createdAt:'2027-01-01T02:00:00Z',status:'error',details:{description:'=FX literal'}}),row('FX-R3',{userName:'Alex Moreno',status:'success'})];
 const f=lifecycle(realm());f.effect(async()=>rows);await tick();const r=render(f.load(),{searchTerm:'Ana',filterStatus:'error',sortDirection:'asc'});
 assert.equal(r.filteredLogs.length,2);assert.equal(r.sortedLogs[0].id,'FX-R1');r.handleExportCSV();
 assert.equal(r.exports.length,1);const x=r.exports[0];assert.deepEqual(x.headers,['Timestamp','User','Role','Action','Entity Type','Description','Status','Scope']);
 assert.equal(x.name,'supremo-barber-audit-logs-loaded');assert.equal(x.rows.length,2);assert.equal(x.rows[0].User,'Ana María');assert.equal(x.rows[0].Status,'Failed');assert.equal(x.rows[0].Description,'First detail');assert.equal(x.rows[1].Status,'Error');assert.match(x.csv,/"'=FX literal"/);
 assert.match(x.csv,/2 of 3 rows loaded/);assert.match(x.csv,/Full history and branch coverage are unverified/);assert.match(x.csv,/not proof of committed actions/);
 assert.doesNotMatch(x.csv,/FX-R[123]|FX-actor/);assert.equal(r.messages.length,1);assert.equal(r.messages[0][0],'info');assert.match(r.messages[0][1],/CSV export requested for 2 loaded matching audit logs/);assert.doesNotMatch(r.messages[0][1],/success|saved/i);
 const noResult=render(f.load(),{searchTerm:'FX impossible'});noResult.handleExportCSV();assert.equal(noResult.exports.length,0);
});
test('current session retires during projection; guard immediately before CSV sink and no false success',async()=>{
 const auth=realm(),x=row('FX-R1');let flip=false;
 Object.defineProperty(x,'description',{get(){if(flip)auth.clearAuthSession();return 'FX detail';},enumerable:true});
 const f=lifecycle(auth);f.effect(async()=>[x]);await tick();const r=render(f.load());flip=true;
 r.handleExportCSV();assert.equal(r.exports.length,0);assert.equal(r.messages.length,0);
});
test('projection or download request error does not claim saved export, valid later handled load remains possible',async()=>{
 const f=lifecycle(realm());f.effect(async()=>[row('FX-bad',{status:null})]);await tick();const r=render(f.load());r.handleExportCSV();assert.equal(r.exports.length,0);assert.deepEqual(r.messages,[['error','Could not request the loaded audit CSV.']]);
 const ok=lifecycle(realm());ok.effect(async()=>[row('FX-ok')]);await tick();const fail=render(ok.load(),{sinkThrows:true});fail.handleExportCSV();assert.equal(fail.exports.length,0);assert.equal(fail.messages[0][0],'error');
 const current=render(ok.load());current.handleExportCSV();assert.equal(current.exports.length,1);assert.equal(current.messages[0][0],'info');
});
test('actual source has one active fetch, inert unavailable/empty export, loaded labels not false 0 or success, and bounded actor display policy',()=>{
 assert.equal((ui.match(/API\.auditLogs\.getAll\(/g)||[]).length,1);
 assert.match(ui,/if \(isActive\) void fetchLogs\(\);[\s\S]*?mounted = false[\s\S]*?\[isActive\]/);
 assert.match(ui,/disabled=\{!activeLoad \|\| sortedLogs.length === 0\}/);assert.match(ui,/activeLoad \? totalLogs : '—'/);
 assert.match(ui,/full history and branch coverage are unverified/);assert.match(ui,/\{activeLoad && \(\s*<Pagination/);assert.match(ui,/\{activeLoad && logs.length === 0/);assert.match(ui,/No audit logs were returned in this load/);
 assert.doesNotMatch(handler,/toast\.success|exported.*success/i);
 // Raw IDs remain internal; this is display/search only, not backend redaction.
 assert.match(ui,/\{getActorDisplay\(log\)\}/);
 assert.doesNotMatch(view,/log\.id\?\.toLowerCase\(\)/);
 assert.doesNotMatch(ui,/log\.userName \|\| log\.userEmail \|\| log\.userId/);
 assert.match(ui,/key=\{\x60audit-log-\$\{log\.id \|\| index\}\x60\}/);
});

test('deactivation clears prior snapshot and hides pagination/empty state; reactivation refreshes and resets page only for accepted load',async()=>{
 const auth=realm(),f=lifecycle(auth);const stop=f.effect(async()=>[row('FX-loaded')]);await tick();
 assert.equal(f.load().status,'ready');const historical=render(f.load());stop();
 const inactiveStop=f.effect(async()=>{throw Error('must not fetch inactive');},false);
 assert.equal(f.load().status,'error');assert.equal(f.calls.length,1);assert.equal(render(f.load(),{isActive:false}).activeLoad,null);
 historical.handleExportCSV();assert.equal(historical.exports.length,0);
 inactiveStop();const d=deferred();f.effect(()=>d.promise);assert.deepEqual(f.pages,[1]);assert.equal(render(f.load()).isLoading,true);
 d.resolve([row('FX-new')]);await tick();assert.deepEqual(f.pages,[1,1]);assert.equal(render(f.load()).logs[0].id,'FX-new');
});

test('actor label preserves existing visible names and emails, and never falls back to raw actor IDs',async()=>{
 const rows=[row('FX-hidden-record-1',{userName:'Ana María',userEmail:'ana@example.invalid',userId:'FX-hidden-actor-1'}),
  row('FX-hidden-record-2',{userName:'   ',userEmail:'visible@example.invalid',userId:'FX-hidden-actor-2'}),
  row('FX-hidden-record-3',{userName:'',userEmail:'   ',userId:'FX-hidden-actor-3'}),
  row('FX-hidden-record-4',{userName:null,userEmail:null,userId:'FX-hidden-actor-4'}),
  row('FX-hidden-record-5',{userName:undefined,userEmail:undefined,userId:'FX-hidden-actor-5'})];
 const f=lifecycle(realm());f.effect(async()=>rows);await tick();const r=render(f.load());
 assert.deepEqual(rows.map(x=>r.getActorDisplay(x)),['Ana María','visible@example.invalid','Unavailable actor','Unavailable actor','Unavailable actor']);
 assert.equal(r.logs.length,5);
});
test('hidden record and actor identifiers alone do not match search; visible name, email, action, description and type remain searchable',async()=>{
 const rows=[row('FX-private-record-01',{userName:'Visible Alice',userEmail:'visible@example.invalid',userId:'FX-private-actor-01'}),
  row('FX-private-record-02',{userName:null,userEmail:null,userId:'FX-private-actor-02',description:'Public detail'})];
 const f=lifecycle(realm());f.effect(async()=>rows);await tick();
 for(const searchTerm of ['FX-private-record-01','FX-private-actor-01','FX-private-record-02','FX-private-actor-02'])assert.equal(render(f.load(),{searchTerm}).filteredLogs.length,0);
 for(const searchTerm of ['Visible Alice','visible@example.invalid'])assert.equal(render(f.load(),{searchTerm}).filteredLogs.length,1);
 for(const searchTerm of ['appointment_completed','booking'])assert.equal(render(f.load(),{searchTerm}).filteredLogs.length,2);
 assert.equal(render(f.load(),{searchTerm:'Public detail'}).filteredLogs.length,1);
 const full=render(f.load());full.handleExportCSV();
 assert.equal(full.exports[0].rows[0].User,'Visible Alice');assert.equal(full.exports[0].rows[1].User,'Unavailable actor');
 assert.doesNotMatch(full.exports[0].csv,/FX-private-record|FX-private-actor/);
});
