import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { REVENUE_REPORT_LIMIT, readRevenueReportFirstPage, readLocalRevenueReport,
  loadRevenueReport, revenueReportScope } from "../src/utils/revenueReportCoverage.ts";
import { sortRevenueRows } from "../src/utils/revenueExportSorting.ts";
import { convertToCSV, formatDateForExport, formatCurrencyForExport } from "../src/utils/exportUtils.ts";

const root = new URL("../", import.meta.url);
const read = p => readFileSync(new URL(p,root),"utf8");
const api = read("src/services/api.service.ts");
const revenue = read("src/features/admin/RevenueModule.tsx");
const from = (s,a,b) => {
  assert.equal(s.split(a).length,2,a);
  const i=s.indexOf(a),j=s.indexOf(b,i+a.length); assert.ok(j>i,b); return s.slice(i,j);
};
const strip = source => stripTypeScriptTypes(source,{mode:"strip"});
const plain = v => JSON.parse(JSON.stringify(v));
const completed = id => ({id,status:"completed",date:"2026-12-02",price:125});
const response = (total, rows=Array.from({length:Math.min(total,100)},(_,i)=>completed(`FX-APT-${i}`))) =>
  ({success:true,data:rows,pagination:{page:1,limit:100,total,totalPages:Math.ceil(total/100),hasMore:total>100}});
const hold=/Revenue report coverage could not be verified/;
const deferred=()=> { let resolve,reject; const promise=new Promise((r,j)=>{resolve=r;reject=j});return {promise,resolve,reject}; };
const tick=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};

test("server first 100 of 167 retains exact reported total and clearly omitted pages",()=>{
  const rows=response(167), result=readRevenueReportFirstPage(rows);
  assert.equal(result.appointments.length,100);
  assert.equal(result.appointments,rows.data);
  assert.deepEqual(result.source,{kind:"first-page",reportedTotal:167,hasMore:true});
  const scope=revenueReportScope(result);
  assert.match(scope,/100 appointments loaded from first page \(limit 100\); server reported 167 appointments/);
  assert.match(scope,/Additional pages reported but not loaded/);
  assert.match(scope,/Full history and branch coverage are unverified/);
  assert.match(scope,/not verified settled payments/);
  assert.doesNotMatch(scope,/FX-APT/);
});
test("reported complete first page at 0, 1, 99 and 100 does not claim history or branch completeness",()=>{
  for(const n of [0,1,99,100]){
    const result=readRevenueReportFirstPage(response(n));
    assert.equal(result.appointments.length,n);
    assert.match(revenueReportScope(result),/No additional pages reported. Full history and branch coverage are unverified/);
    assert.equal(result.source.reportedTotal,n);
  }
});
test("server count error masked as zero, too few, too many or invalid rows are not complete/usable reports",()=>{
  for (const [n,actual] of [[0,[completed("FX")]],[4,[]],[101,[completed("FX")]],[0,new Array(1)],[1,[]],[1,[completed("FX"),{id:"FX2",status:"pending"}]]]) {
    assert.throws(()=>readRevenueReportFirstPage(response(n,actual)),hold);
  }
});
test("unsafe totals, mismatched page/limit/page count/hasMore and nontrue success all HOLD",()=>{
  for(const change of [{page:2},{page:"1"},{limit:101},{limit:"100"},{total:-1},{total:1.5},{total:"1"},{total:Infinity},{total:Number.MAX_SAFE_INTEGER+1},{totalPages:2},{hasMore:"false"},{hasMore:true}]){
    const raw=response(1);Object.assign(raw.pagination,change);assert.throws(()=>readRevenueReportFirstPage(raw),hold);
  }
  for(const success of [false,1,"true",null,undefined])assert.throws(()=>readRevenueReportFirstPage({...response(1),success}),hold);
  for(const required of [null,[],{},response(1).data,{success:true,data:[],pagination:null}])assert.throws(()=>readRevenueReportFirstPage(required),hold);
});
test("duplicate identities case variants and malformed rows HOLD rather than double-count",()=>{
  for(const rows of [
    [completed("FX-A"),completed("FX-A")],
    [completed("FX-A"),completed("fx-a")],
    [completed("")],[completed(" FX-A ")],
    [{id:"FX-A"}],[{id:"FX-A",status:null}],[null],[[]], [Object.create(null)]
  ]) assert.throws(()=>readRevenueReportFirstPage(response(rows.length,rows)),hold);
});
test("mixed appointment statuses are retained; count refers to appointments not completed transactions",()=>{
  const raw=response(3,[completed("FX-1"),{id:"FX-2",status:"pending"},{id:"FX-3",status:"cancelled"}]);
  const result=readRevenueReportFirstPage(raw);
  assert.equal(result.appointments.filter(row=>row.status==="completed").length,1);
  assert.match(revenueReportScope(result),/3 appointments loaded/);
});
test("local fallback retains whole local list without imposing remote page limit or claiming server coverage",()=>{
  const rows=response(237,Array.from({length:237},(_,i)=>completed(`FX-LOCAL-${i}`))).data;
  const result=readLocalRevenueReport(rows);
  assert.equal(result.appointments,rows);
  assert.match(revenueReportScope(result),/Local data: 237 appointments loaded/);
  assert.doesNotMatch(revenueReportScope(result),/server reported/);
  assert.match(revenueReportScope(result),/Full history and branch coverage are unverified/);
  assert.throws(()=>readLocalRevenueReport([completed("FX"),{id:"FX",status:"pending"}]),hold);
});
test("empty report remains a valid separate state from failed requests",async()=>{
  const loaded=await loadRevenueReport(async()=>readRevenueReportFirstPage(response(0)),async()=>[],()=>true);
  assert.equal(loaded.page.appointments.length,0);
  await assert.rejects(loadRevenueReport(async()=>{throw Error("FX network unavailable")},async()=>[],()=>true),/FX network unavailable/);
  await assert.rejects(loadRevenueReport(async()=>readRevenueReportFirstPage(response(0)),async()=>null,()=>true),hold);
});
test("retired before start makes no API calls",async()=>{
  let calls=0;const got=await loadRevenueReport(async()=>++calls,async()=>++calls,()=>false);
  assert.equal(got,null);assert.equal(calls,0);
});
test("retired after either deferred API result never publishes the combined old report",async()=>{
  for(const first of ["page","barbers"]){
    const page=deferred(),barbers=deferred();let current=true;
    const load=loadRevenueReport(()=>page.promise,()=>barbers.promise,()=>current);
    if(first==="page")page.resolve(readRevenueReportFirstPage(response(1)));else barbers.resolve([]);
    await tick();current=false;
    if(first==="page")barbers.resolve([]);else page.resolve(readRevenueReportFirstPage(response(1)));
    assert.equal(await load,null);
  }
});
test("late error from retired request is discarded instead of becoming current failure",async()=>{
  let current=true;const page=deferred();
  const pending=loadRevenueReport(()=>page.promise,async()=>[],()=>current);
  current=false;page.reject(new Error("old fictional error"));
  assert.equal(await pending,null);
});
test("actual combined closure stays false after session retirement",async()=>{
  let current=true;const r=await loadRevenueReport(async()=>readRevenueReportFirstPage(response(2)),async()=>[],()=>current);
  assert.ok(r.isCurrent());current=false;assert.ok(!r.isCurrent());
});

const apiCode=strip(from(api,"function allowsAnonymousRequest(","// ==================== API EXPORTS")+
  "\nconst appointments = {\n"+from(api,"    getAll: async (filters?: any) => {","    getById: async (id: string) => {")+"};\nglobalThis.handles={appointments,apiCall};");
function apiFixture({local=false,raw=response(102),token="FX-token",fetchError=null,status=200,localRows=[completed("FX-local")],delayed=null}={}){
  const requests=[], localCalls=[];
  let current=true;
  const c=vm.createContext({
    USE_LOCAL_BACKEND:local,LocalBackend:{appointments:{getAll:()=>{localCalls.push("getAll");return localRows}}},
    getAuthToken:()=>token,captureStoredAuthRequestFence:()=>()=>current,
    REVENUE_REPORT_LIMIT,readRevenueReportFirstPage,readLocalRevenueReport,
    AbortController,AbortSignal,URLSearchParams,API_BASE_URL:"https://example.invalid",
    publicAnonKey:"FX-anon",setTimeout:()=>1,clearTimeout:()=>{},
    process:{env:{}},console:{error:()=>{}},
    fetch:async (url,options)=>{
      requests.push({url,method:options.method??"GET",authorization:options.headers.Authorization});
      if(fetchError)throw fetchError;
      return {ok:status===200,status,statusText:"FX error",text:async()=>delayed?delayed.promise:JSON.stringify(raw),json:async()=>({error:"fictional API failure"})};
    },
  },{codeGeneration:{strings:false,wasm:false}});
  vm.runInContext(apiCode,c,{timeout:1000});
  return {handles:c.handles,requests,localCalls,retire:()=>{current=false;}};
}
test("actual API report method makes exactly one authenticated first-page fictional request",async()=>{
  const f=apiFixture(),r=await f.handles.appointments.getRevenueReportPage();
  assert.equal(r.appointments.length,100);assert.equal(r.source.reportedTotal,102);
  assert.deepEqual(f.requests,[{url:"https://example.invalid/appointments?page=1&limit=100",method:"GET",authorization:"Bearer FX-token"}]);
});
test("unrelated actual getAll retains previous array/default and filters behavior",async()=>{
  const f=apiFixture(),rows=await f.handles.appointments.getAll({status:"completed",page:"2",limit:"10"});
  assert.equal(rows.length,100);assert.equal(rows.pagination,undefined);
  assert.equal(f.requests[0].url,"https://example.invalid/appointments?status=completed&page=2&limit=10");
});
test("actual generic API unwraps default unrelated response including explicit override",async()=>{
  const f=apiFixture({raw:{success:true,data:{value:"FX"}}});
  assert.equal((await f.handles.apiCall("/other",undefined,true,"FX-override")).value,"FX");
  assert.equal(f.requests[0].authorization,"Bearer FX-override");
});
test("actual API rejects missing/invalid coverage, error and missing authentication",async()=>{
  for(const options of [{raw:{success:true,data:[]}},{raw:{...response(1),success:false}},{raw:{...response(2),pagination:{page:1,limit:100,total:0,totalPages:0,hasMore:false}}}]){
    await assert.rejects(apiFixture(options).handles.appointments.getRevenueReportPage(),hold);
  }
  await assert.rejects(apiFixture({fetchError:new Error("FX offline")}).handles.appointments.getRevenueReportPage(),/FX offline/);
  await assert.rejects(apiFixture({status:503}).handles.appointments.getRevenueReportPage(),/fictional API failure/);
  const f=apiFixture({token:null});await assert.rejects(f.handles.appointments.getRevenueReportPage(),/Authentication required/);assert.equal(f.requests.length,0);
});
test("API body settling after old session retires is rejected by existing fence",async()=>{
  const d=deferred(), f=apiFixture({delayed:d}); const pending=f.handles.appointments.getRevenueReportPage();
  await tick(); f.retire(); d.resolve(JSON.stringify(response(1)));
  await assert.rejects(pending,e=>e.code==="SESSION_CHANGED");
});
test("actual local API path stays local, including legacy getAll",async()=>{
  const f=apiFixture({local:true});
  const r=await f.handles.appointments.getRevenueReportPage();assert.equal(r.source.kind,"local");assert.equal(r.appointments.length,1);
  assert.equal((await f.handles.appointments.getAll()).length,1);
  assert.deepEqual(f.localCalls,["getAll","getAll"]);assert.equal(f.requests.length,0);
});

// Execute actual non-JSX handler and UI filter slice with closed fictional sinks.
const filterSource=from(revenue,"  const filteredTransactions = transactions.filter","  useEffect(() => {\n    setCurrentPage(1);");
const exportSource=from(revenue,"  const handleExportRevenue = () => {","  if (isLoadingData) {");
const rowFixture=[
  {id:"FX-T1",serviceName:"FX Haircut",barber:"FX Alex",date:"2026-12-02",price:300},
  {id:"FX-T2",serviceName:"FX Color",barber:"FX Kim",date:"2026-12-03",price:550},
  {id:"FX-T3",serviceName:"FX Haircut",barber:"FX Alex",date:"2026-12-01",price:200},
];
function handlerFixture({report=readRevenueReportFirstPage(response(105)),current=()=>true,searchQuery="",filterBarber="all",filterPriceRange="all",transactions=rowFixture}={}){
  const exports=[],error=[],success=[];
  const ctx=vm.createContext({
    transactions,searchQuery,filterBarber,filterPriceRange,sortRevenueRows,
    activeReport:report?{page:report,isCurrent:current}:null,revenueReportScope,
    formatDateForExport,formatCurrencyForExport,
    parseLocalDate:value=>new Date(value+"T00:00:00"),
    toast:{error:v=>error.push(v),info:v=>success.push(v)},
    exportToCSV:(rows,headers,name,isCurrent)=>{
      assert.strictEqual(typeof isCurrent,"function");
      if(!isCurrent())return "retired";
      exports.push({rows:plain(rows),headers:plain(headers),name,csv:convertToCSV(rows,headers)});
      return "requested";
    },
  },{codeGeneration:{strings:false,wasm:false}});
  vm.runInContext(strip(filterSource+exportSource+"\nglobalThis.run=handleExportRevenue;"),ctx,{timeout:1000});
  return {run:ctx.run,exports,error,success};
}
test("actual export handler keeps valid report loaded data and deterministic sorted filters; summary labels are qualified",()=>{
  const f=handlerFixture({filterBarber:"FX Alex",searchQuery:"Haircut"});f.run();
  assert.equal(f.exports.length,1);const ex=f.exports[0];
  assert.deepEqual(ex.headers,["Service","Barber","Date","Amount"]);
  assert.equal(ex.name,"supremo-barber-revenue-loaded");
  assert.equal(ex.rows.length,3);
  assert.equal(ex.rows[0].Amount,"₱200.00");
  assert.equal(ex.rows[1].Amount,"₱300.00");
  assert.equal(ex.rows[2].Amount,"₱500.00");
  assert.equal(ex.rows[2].Barber,"TOTAL (loaded filtered records)");
  assert.match(ex.rows[2].Service,/100 appointments loaded.*server reported 105 appointments/);
  assert.match(ex.csv,/Additional pages reported but not loaded/);
  assert.match(ex.csv,/not verified settled payments/);
  assert.doesNotMatch(ex.csv,/FX-T[123]/);
  assert.match(f.success[0],/CSV export requested for 2 loaded completed appointments\. Check your browser downloads\./);
});
test("filtered count/subtotal never becomes unfiltered server total; no-match is not an export",()=>{
  let f=handlerFixture({filterPriceRange:"high"});f.run();assert.equal(f.exports[0].rows.length,2);assert.equal(f.exports[0].rows[1].Amount,"₱550.00");
  f=handlerFixture({searchQuery:"FX not present"});f.run();assert.equal(f.exports.length,0);assert.equal(f.error[0],"No revenue data to export");
});
test("no report or stale report never reaches CSV sink; retired during formatting also held",()=>{
  for(const opt of [{report:null},{current:()=>false}]){
    const f=handlerFixture(opt);f.run();assert.equal(f.exports.length,0);assert.match(f.error[0],/Revenue data unavailable/);
  }
  let checks=0;const f=handlerFixture({current:()=>++checks===1});f.run();assert.equal(f.exports.length,0);assert.equal(f.success.length,0);
});
test("local loaded-only CSV stays usable and visibly distinct",()=>{
  const f=handlerFixture({report:readLocalRevenueReport([completed("FX-local")])});f.run();
  assert.equal(f.exports.length,1);assert.match(f.exports[0].csv,/Local data: 1 appointments loaded/);assert.doesNotMatch(f.exports[0].csv,/server reported/);
});
test("CSV formula safety remains at sink and scope wording is in actual UI and CSV",()=>{
  const f=handlerFixture({transactions:[{...rowFixture[0],serviceName:"=FX"}]});f.run();
  assert.match(f.exports[0].csv,/"'=FX"/);
  assert.match(revenue,/revenueReportScope\(activeReport.page\).*Analytics and CSV reflect only loaded records/);
  assert.match(revenue,/CSV uses the search, barber and price filters below; the analytics period changes the chart only/);
  assert.match(revenue,/if \(!activeReport\).*?No report or total is available\./s);
  assert.match(revenue,/aria-label="Export loaded appointment amounts as CSV"/);
  assert.match(revenue,/Loaded filtered total:/);
  assert.doesNotMatch(revenue,/API\.appointments\.getAll\(\)/);
  assert.match(revenue,/API\.appointments\.getRevenueReportPage/);
});

const lifecycleSource=from(revenue,"  // Hold the exact page coverage and data together.","  // Convert completed appointments");
function lifecycleFixture({getPage, getBarbers, token="FX-token"}){
  let generation=0,storedToken=token,report=null,loading=true,cleanup=null;
  const toasts=[],calls=[];
  const ctx=vm.createContext({
    useState:()=>[report,v=>{report=v;calls.push("setReport");}],
    useEffect:fn=>{cleanup=fn();},
    setIsLoadingData:v=>{loading=v;calls.push("setLoading");},
    getStoredAuthToken:()=>storedToken,
    captureStoredAuthRequestFence:t=>{const born=generation;return ()=>born===generation&&storedToken===t;},
    loadRevenueReport,API:{appointments:{getRevenueReportPage:getPage},barbers:{getAll:getBarbers}},
    toast:{error:v=>toasts.push(v)},
  },{codeGeneration:{strings:false,wasm:false}});
  vm.runInContext(strip(lifecycleSource),ctx,{timeout:1000});
  return {
    unmount:()=>cleanup(),replace:t=>{generation++;storedToken=t;},calls,toasts,
    report:()=>report,loading:()=>loading,
  };
}
test("actual Revenue effect accepts verified first-page and empty data, separates active failure",async()=>{
  let f=lifecycleFixture({getPage:async()=>readRevenueReportFirstPage(response(3)),getBarbers:async()=>[]});
  await tick();assert.equal(f.loading(),false);assert.equal(f.report().page.appointments.length,3);assert.ok(f.report().isCurrent());assert.equal(f.toasts.length,0);
  f=lifecycleFixture({getPage:async()=>readRevenueReportFirstPage(response(0)),getBarbers:async()=>[]});
  await tick();assert.equal(f.report().page.appointments.length,0);assert.equal(f.toasts.length,0);
  f=lifecycleFixture({getPage:async()=>{throw Error("FX failure")},getBarbers:async()=>[]});
  await tick();assert.equal(f.loading(),false);assert.equal(f.report(),null);assert.deepEqual(f.toasts,["Failed to load revenue data"]);
});
test("actual Revenue effect discards old generation even if replacement reuses bearer",async()=>{
  for(const reject of [false,true]){
    const d=deferred();const f=lifecycleFixture({getPage:()=>d.promise,getBarbers:async()=>[]});
    f.replace("FX-token");
    if(reject)d.reject(new Error("FX retired error"));else d.resolve(readRevenueReportFirstPage(response(1)));
    await tick();assert.equal(f.report(),null);assert.equal(f.toasts.length,0);assert.equal(f.loading(),false);
  }
});
test("actual Revenue effect never commits after unmount and delivered data retains fence for CSV",async()=>{
  const d=deferred();let f=lifecycleFixture({getPage:()=>d.promise,getBarbers:async()=>[]});
  f.unmount(); const before=f.calls.length;d.resolve(readRevenueReportFirstPage(response(1)));
  await tick();assert.equal(f.calls.length,before);assert.equal(f.report(),null);
  f=lifecycleFixture({getPage:async()=>readRevenueReportFirstPage(response(1)),getBarbers:async()=>[]});
  await tick();const delivered=f.report();assert.ok(delivered.isCurrent());f.replace("FX-token");assert.equal(delivered.isCurrent(),false);
});
test("local-mode report effect remains usable with no stored token and no invented server completeness",async()=>{
  const f=lifecycleFixture({token:null,getPage:async()=>readLocalRevenueReport([completed("FX-L")]),getBarbers:async()=>[]});
  await tick();assert.equal(f.report().page.source.kind,"local");assert.ok(f.report().isCurrent());f.replace("FX-new");assert.equal(f.report().isCurrent(),false);
});

test("completed hosted rows require explicit nonnegative finite numeric price; camel totalAmount cannot substitute",()=>{
  for(const price of [undefined,null,"125",NaN,Infinity,-1,{},true]){
    const row={...completed("FX-invalid"),price,totalAmount:125};
    assert.throws(()=>readRevenueReportFirstPage(response(1,[row])),hold);
  }
  for(const amount of [0,125]){
    const row={...completed("FX-valid"),price:amount,totalAmount:175};
    assert.equal(readRevenueReportFirstPage(response(1,[row])).appointments[0].price,amount);
  }
  // The exact hosted source has no snake total_amount; never let an
  // unsupported extra field turn an explicit zero into another amount.
  assert.throws(()=>readRevenueReportFirstPage(response(1,[{...completed("FX-extra"),price:0,total_amount:175}])),hold);
});
test("local completed monetary aliases must be explicit numeric nonnegative, legacy zero supported",()=>{
  for(const row of [
    {...completed("FX-invalid"),price:undefined,total_amount:undefined},
    {...completed("FX-invalid"),price:null,total_amount:125},
    {...completed("FX-invalid"),price:"125",total_amount:125},
    {...completed("FX-invalid"),price:125,total_amount:"125"},
    {...completed("FX-invalid"),price:undefined,total_amount:-1}
  ])assert.throws(()=>readLocalRevenueReport([row]),hold);
  for(const amount of [0,175]){
    const row={id:"FX-legacy",status:"completed",appointment_date:"2026-12-02",total_amount:amount};
    assert.equal(readLocalRevenueReport([row]).appointments[0],row);
  }
  const both={...completed("FX-both"),total_amount:175};
  assert.equal(readLocalRevenueReport([both]).appointments[0],both);
});
test("completed rows require canonical explicit date or known valid legacy date alias; conflicts and impossible dates HOLD",()=>{
  for(const row of [
    {...completed("FX-date"),date:undefined,appointment_date:undefined},
    {...completed("FX-date"),date:"2026-02-29"},
    {...completed("FX-date"),date:"2026-12-02T00:00:00Z"},
    {...completed("FX-date"),date:" 2026-12-02"},
    {...completed("FX-date"),appointment_date:"2026-12-03"},
    {...completed("FX-date"),appointment_date:"not a date"},
    {...completed("FX-date"),date:12345}
  ]){
    assert.throws(()=>readRevenueReportFirstPage(response(1,[row])),hold);
    assert.throws(()=>readLocalRevenueReport([row]),hold);
  }
  const valid={...completed("FX-date"),date:undefined,appointment_date:"2028-02-29"};
  assert.equal(readLocalRevenueReport([valid]).appointments[0],valid);
  const remote={...completed("FX-date"),date:"2028-02-29",appointment_date:"2028-02-29"};
  assert.equal(readRevenueReportFirstPage(response(1,[remote])).appointments[0],remote);
});
test("one malformed completed row holds the whole report; pending/cancelled can lack revenue fields, overflow holds",()=>{
  const rows=[completed("FX-OK"),{id:"FX-pending",status:"pending"}, {id:"FX-cancelled",status:"cancelled"}, {id:"FX-malformed",status:"completed",price:125}];
  assert.throws(()=>readRevenueReportFirstPage(response(4,rows)),hold);
  assert.throws(()=>readLocalRevenueReport(rows),hold);
  const valid=rows.slice(0,3);
  assert.equal(readRevenueReportFirstPage(response(3,valid)).appointments.length,3);
  assert.equal(readLocalRevenueReport(valid).appointments.length,3);
  const overflow=[{...completed("FX-A"),price:Number.MAX_VALUE},{...completed("FX-B"),price:Number.MAX_VALUE}];
  assert.throws(()=>readRevenueReportFirstPage(response(2,overflow)),hold);
  assert.throws(()=>readLocalRevenueReport(overflow),hold);
});
test("actual report API rejects malformed completed row before UI and lifecycle cannot produce stale or false-zero export",async()=>{
  const raw=response(1,[{id:"FX-occupancy",status:"completed",date:"2026-12-02"}]);
  const api=apiFixture({raw});await assert.rejects(api.handles.appointments.getRevenueReportPage(),hold);
  const ui=lifecycleFixture({getPage:()=>api.handles.appointments.getRevenueReportPage(),getBarbers:async()=>[]});
  await tick();assert.equal(ui.report(),null);assert.equal(ui.loading(),false);assert.deepEqual(ui.toasts,["Failed to load revenue data"]);
  const f=handlerFixture({report:null});f.run();assert.equal(f.exports.length,0);
});
