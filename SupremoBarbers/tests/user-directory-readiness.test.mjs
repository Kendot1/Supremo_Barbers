import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
import {stripTypeScriptTypes} from "node:module";
import {normalizeUserActiveStatus} from "../src/utils/userActiveStatus.ts";
import {convertToCSV} from "../src/utils/exportUtils.ts";
const source=await readFile(new URL("../src/features/admin/UserManagement.tsx",import.meta.url),"utf8");
const workspace=await readFile(new URL("../src/features/admin/AdminWorkspace.tsx",import.meta.url),"utf8");
const exported=source.indexOf("export function UserManagement() {");
const start=source.includes("// Only unambiguous ISO")?source.indexOf("// Only unambiguous ISO"):exported;
const end=source.indexOf("\n  return (\n    <>",exported);
assert.ok(start>=0&&end>exported);
const actual=source.slice(start,end).replace("export function","function");
const code=stripTypeScriptTypes(actual+"\nreturn {users,totalCustomers,activeCustomers,newCustomers,filteredUsers,sortedUsers,currentUsers,setSearchTerm,setUserSort,setCurrentPage,currentPage,setViewingUser,viewingUser,setNewUser,fetchUsers,handleAddUser,handleExportToCSV,directory:typeof directory==='undefined'?null:directory,unknownJoinDates:typeof unknownJoinDates==='undefined'?null:unknownJoinDates};\n}\nUserManagement",{mode:"strip"});
const NOW=Date.parse("2026-12-30T03:00:00Z"), DAY=86400000;
class FixedDate extends Date{constructor(...args){super(...(args.length?args:[NOW]));}static now(){return NOW;}}
const copy=x=>JSON.parse(JSON.stringify(x));
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
function customer(id,name,extra={}){return {id,name,email:id+"@example.invalid",role:"customer",isActive:true,...extra};}
function fixture(){
 let next=0,effects=[],cleanups=[];
 const slots=[],refs=[],reads=[],creates=[],exports=[],errors=[],successes=[];
 let exportThrows=false;
 const ctx=vm.createContext({
  Date:FixedDate,
  useState:initial=>{const i=next++;if(!(i in slots))slots[i]=initial;return [slots[i],v=>{slots[i]=typeof v==="function"?v(slots[i]):v;}];},
  useRef:initial=>{const i=next++;return refs[i]??(refs[i]={current:initial});},
  useEffect:fn=>{next++;effects.push(fn);},
  API:{users:{getAll:(...args)=>new Promise((resolve,reject)=>reads.push({args,resolve,reject})),create:payload=>new Promise((resolve,reject)=>creates.push({keys:Object.keys(payload).sort(),name:payload.name,role:payload.role,resolve,reject}))}},
  normalizeUserActiveStatus,
  toast:{error:v=>errors.push(v),success:v=>successes.push(v)},
  exportToCSV:(data,headers,name)=>{if(exportThrows)throw new Error("FX export fails");exports.push({rows:copy(data),headers:copy(headers),name,csv:convertToCSV(data,headers)});},
  console:{error:()=>{}},
 },{codeGeneration:{strings:false,wasm:false}});
 const make=vm.runInContext(code,ctx,{timeout:1000});
 const render=()=>{next=0;effects=[];return make();};
 const mount=()=>{render();cleanups=effects.map(fn=>fn());};
 const unmount=()=>{for(const cleanup of cleanups)if(typeof cleanup==="function")cleanup();};
 return {render,mount,unmount,reads,creates,exports,errors,successes,throwExport:()=>{exportThrows=true;},
 resolve:async(i,value)=>{reads[i].resolve(value);await flush();},reject:async(i)=>{reads[i].reject(new Error("FX unavailable"));await flush();}};
}
const ready=async(rows)=>{const f=fixture();f.mount();await f.resolve(0,rows);return f;};

test("RED witness missing join date not fabricated as today",async()=>{
 const f=await ready([customer("FX-A","A")]);
 assert.equal(f.render().users[0].joinDate,"Unavailable");
});
test("RED witness invalid, future and same-date fallback not counted as new customers",async()=>{
 const f=await ready([customer("FX-A","A",{createdAt:"2026-12-31T00:00:00Z"}),customer("FX-B","B",{createdAt:"2026-02-31T00:00:00Z"})]);
 assert.equal(f.render().newCustomers,0);
 assert.equal(f.render().users[0].joinDate,"Unavailable");
 assert.equal(f.render().users[1].joinDate,"Unavailable");
});
test("RED witness failed request is different from verified loaded empty and not a zero count",async()=>{
 const f=fixture();f.mount();await f.reject(0);
 assert.equal(f.render().directory?.status,"error");
 assert.equal(f.render().totalCustomers,null);
 const e=await ready([]);assert.equal(e.render().directory?.status,"ready");
 assert.equal(e.render().totalCustomers,0);
});

test("loaded counts only after returned list, preserving customer role and read-only active status",async()=>{
 const f=fixture();f.mount();assert.equal(f.render().directory.status,"loading");assert.equal(f.render().totalCustomers,null);assert.equal(f.render().activeCustomers,null);assert.equal(f.render().newCustomers,null);
 assert.deepEqual(f.reads[0].args,[]);
 f.render().handleExportToCSV();assert.equal(f.exports.length,0);
 await f.resolve(0,[customer("FX-A","A",{isActive:false}),{role:"barber",id:"FX-B"},customer("FX-C","C",{is_active:false}),customer("FX-D","D")]);
 const v=f.render();assert.equal(v.directory.status,"ready");assert.equal(v.totalCustomers,3);assert.equal(v.activeCustomers,1);assert.equal(v.unknownJoinDates,3);assert.equal(v.newCustomers,0);
});
test("strict calendar and timezone validation, actual alternate aliases and future dates",async()=>{
 const bad=["2026-02-30T11:00:00Z","2026-04-31","2026-00-01","2026-12-30T24:00:00Z","2026-12-29T03:00:00","2026-12-30T03:00:00.001Z","2027-01-01","not a date","2026-12-29T00:00:00+24:00","2026-12-29T00:00:00Z "];
 const rows=bad.map((d,i)=>customer("FX-BAD-"+i,"Bad "+i,{createdAt:d}));
 rows.push(customer("FX-CONFLICT","Conflict",{createdAt:"2026-12-20T00:00:00Z",created_at:"2026-12-21T00:00:00Z"}));
 rows.push(customer("FX-ALT","Alt",{created_at:"2026-12-28T10:00:00+08:00"}));
 rows.push(customer("FX-MATCH","Match",{createdAt:"2026-12-28T02:00:00Z",created_at:"2026-12-28T10:00:00+08:00"}));
 rows.push(customer("FX-DATE","Date",{createdAt:"2026-12-28"}));
 rows.push(customer("FX-FRAC","Fraction",{created_at:"2026-12-28 10:00:00.123456+08:00"}));
 const f=await ready(rows),v=f.render();
 assert.equal(v.unknownJoinDates,bad.length+1);
 assert.equal(v.newCustomers,4);
 for(const u of v.users.slice(0,bad.length+1)){assert.equal(u.joinedAt,null);assert.equal(u.joinDate,"Unavailable");}
 assert.equal(v.users.at(-4).joinedAt,Date.parse("2026-12-28T02:00:00Z"));
 assert.equal(v.users.at(-3).joinedAt,v.users.at(-4).joinedAt);
 assert.equal(v.users.at(-2).joinDate,"Dec 28, 2026");
 assert.equal(v.users.at(-1).joinedAt,Date.parse("2026-12-28T02:00:00.123Z"));
});
test("valid lower/upper boundaries and explicit known count on frozen loaded read time",async()=>{
 const f=await ready([customer("FX-LOW","Low",{createdAt:new Date(NOW-30*DAY).toISOString()}),
 customer("FX-OLD","Old",{createdAt:new Date(NOW-30*DAY-1).toISOString()}),
 customer("FX-UP","Up",{createdAt:new Date(NOW).toISOString()}),
 customer("FX-FUTURE","Future",{createdAt:new Date(NOW+1).toISOString()})]);
 const v=f.render();assert.equal(v.newCustomers,2);assert.equal(v.unknownJoinDates,1);assert.equal(v.directory.readAt,NOW);
});
test("legitimate id alias, stable name sorting and known dates newest first, unavailable last",async()=>{
 const f=await ready([{...customer("FX-1","Zora",{createdAt:"2026-12-27T00:00:00Z"}),id:undefined,_id:"FX-1"},
 customer("FX-2","Ada",{createdAt:"2026-12-28T00:00:00Z"}),customer("FX-3","Ada",{createdAt:"invalid"}),customer("FX-4","Zora",{createdAt:"2026-12-26T00:00:00Z"})]);
 assert.deepEqual(copy(f.render().sortedUsers.map(x=>x.id)),["FX-2","FX-3","FX-1","FX-4"]);
 f.render().setUserSort("name-desc");assert.deepEqual(copy(f.render().sortedUsers.map(x=>x.id)),["FX-1","FX-4","FX-2","FX-3"]);
 f.render().setUserSort("joined-desc");assert.deepEqual(copy(f.render().sortedUsers.map(x=>x.id)),["FX-2","FX-1","FX-4","FX-3"]);
 f.render().setSearchTerm("Dec 28");assert.deepEqual(copy(f.render().sortedUsers.map(x=>x.id)),["FX-2"]);
 f.render().setSearchTerm("Unavailable");assert.equal(f.render().sortedUsers.length,0);
 f.render().setSearchTerm("FX-1@example.invalid");assert.deepEqual(copy(f.render().sortedUsers.map(x=>x.id)),["FX-1"]);
});
test("malformed, duplicate and unverified list shape holds rather than partial or false empty",async()=>{
 for(const data of [null,{},[null],[{id:"FX",role:4}],[customer("","A")],[customer("FX","A",{email:null})],[customer("FX","A"),customer("FX","B")]]){
  const f=fixture();f.mount();await f.resolve(0,data);assert.equal(f.render().directory.status,"error");assert.equal(f.render().totalCustomers,null);f.render().handleExportToCSV();assert.equal(f.exports.length,0);
 }
});
test("refresh clears stale details and page; error, retry, verified empty are distinct",async()=>{
 const f=await ready([customer("FX-A","A")]);f.render().setViewingUser(f.render().users[0]);f.render().setCurrentPage(9);
 const p=f.render().fetchUsers();assert.equal(f.render().viewingUser,null);assert.equal(f.render().currentPage,1);assert.equal(f.render().totalCustomers,null);
 await f.reject(1);await p;assert.equal(f.render().directory.status,"error");
 const q=f.render().fetchUsers();await f.resolve(2,[]);await q;assert.equal(f.render().directory.status,"ready");assert.equal(f.render().totalCustomers,0);
});
test("stale success or error cannot retire newest result or export under old generation",async()=>{
 for(const fail of [false,true]){
  const f=fixture();f.mount();const p=f.render().fetchUsers();await f.resolve(1,[customer("FX-NEW","New")]);await p;
  const snapshot=copy(f.render().directory);
  if(fail)await f.reject(0);else await f.resolve(0,[customer("FX-OLD","Old")]);
  assert.deepEqual(copy(f.render().directory),snapshot);
 }
 const f=await ready([customer("FX-A","A")]),old=f.render();const p=old.fetchUsers();
 old.handleExportToCSV();assert.equal(f.exports.length,0);await f.resolve(1,[customer("FX-B","B")]);await p;
 old.handleExportToCSV();assert.equal(f.exports.length,0);f.render().handleExportToCSV();assert.equal(f.exports.length,1);
});
test("unmount and strict-style remount retire stale requests and old export",async()=>{
 const f=fixture();f.mount();f.unmount();f.mount();await f.resolve(1,[customer("FX-B","B")]);await f.resolve(0,[customer("FX-A","A")]);
 assert.deepEqual(copy(f.render().users.map(x=>x.id)),["FX-B"]);
 const old=f.render();f.unmount();await old.fetchUsers();old.handleExportToCSV();assert.equal(f.exports.length,0);assert.equal(f.reads.length,2);
});
test("mock add preserves exact payload shape and role; no fabricated optimistic row before or after creation response",async()=>{
 for(const success of [false,true]){
  const f=await ready([customer("FX-A","A")]);
  f.render().setNewUser({name:"FX Added",username:"FX-user",email:"fx-added@example.invalid",password:"FX synthetic only",role:"customer"});
  const p=f.render().handleAddUser();assert.equal(f.render().users.length,1);assert.equal(f.creates.length,1);
  assert.deepEqual(f.creates[0].keys,["email","name","password","phone","role","username"]);
  assert.equal(f.creates[0].name,"FX Added");assert.equal(f.creates[0].role,"customer");
  if(success)f.creates[0].resolve({});else f.creates[0].reject(new Error("FX rejected"));
  await p;assert.equal(f.render().directory.status,"loading");assert.equal(f.render().totalCustomers,null);
  await f.resolve(1,[customer("FX-A","A")]);
  assert.equal(f.render().totalCustomers,1);assert.deepEqual(copy(f.render().users.map(x=>x.id)),["FX-A"]);
 }
});
test("loaded sorted CSV preserves real dates and honest unavailable date; safe formula escaping; no ID field",async()=>{
 const f=await ready([customer("FX-A","Zora",{createdAt:"2026-12-28T00:00:00Z"}),customer("FX-B","=FX formula",{createdAt:null,isActive:false})]);
 f.render().setUserSort("joined-desc");f.render().handleExportToCSV();
 const e=f.exports[0];assert.equal(e.name,"customers-loaded");assert.deepEqual(e.rows.map(x=>x["Join Date"]),["Dec 28, 2026","Unavailable"]);
 assert.ok(e.csv.includes("\"'=FX formula\""));assert.ok(e.rows.every(x=>!Object.hasOwn(x,"ID")&&!Object.hasOwn(x,"id")));
 assert.match(f.successes.at(-1),/Prepared CSV for 2 loaded customers/);
 f.render().setSearchTerm("NO-MATCH");f.render().handleExportToCSV();assert.equal(f.exports.length,1);
 f.render().setSearchTerm("");f.throwExport();f.render().handleExportToCSV();assert.equal(f.exports.length,1);assert.match(f.errors.at(-1),/Could not prepare customer CSV/);
});
test("UI seams honest loaded counts, unknown coverage, retry, disabled export, date and visit scope",()=>{
 assert.match(source,/>Loaded Customers<\/span>/);assert.match(source,/>Loaded Active<\/span>/);assert.match(source,/>Known joins \(30 days\)<\/span>/);
 for(const v of ["totalCustomers","activeCustomers","newCustomers"])assert.ok(source.includes("{"+v+' ?? "—"}'));
 assert.match(source,/known recent joins/);assert.match(source,/Booking history is not provided here/);
 assert.match(source,/Customer list could not be loaded/);assert.match(source,/No customers in the loaded list/);assert.match(source,/No loaded customers match your filters/);
 assert.match(source,/disabled=\{!directoryReady \|\| filteredUsers\.length === 0\}/);
 assert.match(source,/Newest known join date/);assert.match(source,/Account status is read-only here\./);
 assert.doesNotMatch(source,/optimistic_|setUsers\(|new Date\(\)\.toLocaleDateString/);
 assert.doesNotMatch(source,/API\.users\.(?:suspend|unsuspend|delete)\s*\(/);
 assert.match(workspace,/Search loaded customer accounts and view available join dates and account status/);
 assert.doesNotMatch(workspace,/Search customer records, understand visit history/);
});


test("exact sub-millisecond upper bound and conflicting alias precision remain unavailable",async()=>{
 const f=await ready([customer("FX-FUTURE-NANO","Future",{createdAt:"2026-12-30T03:00:00.000000001Z"}),customer("FX-CONTRADICT","Conflict",{createdAt:"2026-12-29T03:00:00.123456Z",created_at:"2026-12-29T03:00:00.123457Z"}),customer("FX-EXACT","Boundary",{createdAt:"2026-12-30T03:00:00.000000000Z"})]);
 const v=f.render();assert.equal(v.newCustomers,1);assert.equal(v.unknownJoinDates,2);
 assert.equal(v.users[0].joinedAtSubMsNanoseconds,null);assert.equal(v.users[1].joinedAtSubMsNanoseconds,null);assert.equal(v.users[2].joinedAtSubMsNanoseconds,0);
});
test("equivalent zoned and padded fractional aliases agree without dropping precision",async()=>{
 const f=await ready([customer("FX-EQ","Equivalent",{createdAt:"2026-12-29T03:00:00.123456Z",created_at:"2026-12-29T11:00:00.123456000+0800"}),
 customer("FX-PAD","Padded",{createdAt:"2026-12-29T01:00:00.1Z",created_at:"2026-12-29T01:00:00.100000000+00:00"})]);
 const v=f.render();assert.equal(v.unknownJoinDates,0);assert.equal(v.newCustomers,2);
 assert.equal(v.users[0].joinedAt,Date.parse("2026-12-29T03:00:00.123Z"));assert.equal(v.users[0].joinedAtSubMsNanoseconds,456000);
 assert.equal(v.users[1].joinedAtSubMsNanoseconds,0);
});
test("newest known date sorts same millisecond by exact residual before stable names",async()=>{
 const f=await ready([customer("FX-OLD","Ada",{createdAt:"2026-12-29T03:00:00.123456000Z"}),customer("FX-NEW","Zora",{createdAt:"2026-12-29T03:00:00.123456001Z"}),customer("FX-NONE","A",{createdAt:null})]);
 f.render().setUserSort("joined-desc");assert.deepEqual(copy(f.render().sortedUsers.map(u=>u.id)),["FX-NEW","FX-OLD","FX-NONE"]);
});

test("customer-only labels match the existing role-fixed create form and do not promise staff/admin assignment",()=>{
 assert.match(source,/<span>Add Customer<\/span>/);
 assert.doesNotMatch(source,/<span>Add User<\/span>/);
 assert.match(source,/<DialogTitle>Add New Customer<\/DialogTitle>/);
 assert.match(source,/Create a customer account only\. This does not assign staff or admin permissions\./);
 assert.match(source,/Staff and admin role assignment is not available in this section\./);
 assert.match(source,/role: 'customer'/);
 assert.match(source,/role: userPayload\.role/);
 assert.match(source,/onClick=\{handleAddUser\}/);
 assert.match(workspace,/activeSection === "customers".*<UserManagement \/>/);
});
