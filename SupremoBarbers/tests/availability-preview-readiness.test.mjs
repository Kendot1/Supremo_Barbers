import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { bookingCivilDate, isFutureManilaSlot, isWithinManilaBookingDateRange, manilaBookingDateBounds } from "../src/utils/bookingSlotWindow.ts";
import { isActiveAppointmentStatus, isTerminalAppointmentStatus, parseDateOnly, parseTimeToMinutes } from "../src/utils/appointmentRules.ts";

// Execute actual non-JSX body with deterministic test hooks and deferred mock reads.
const source=readFileSync(new URL("../src/features/booking/RealTimeSlotAvailability.tsx",import.meta.url),"utf8").replace(/\r\n/g,"\n");
const start=source.includes("function occupancyRowMatchesDate(")?source.indexOf("function occupancyRowMatchesDate("):source.indexOf("export function RealTimeSlotAvailability(");
const end=source.indexOf("\n  if (isLoading) {\n    return (",start);
assert.ok(start>=0&&end>start);
const head=source.slice(start,end).replace("export function RealTimeSlotAvailability(","function RealTimeSlotAvailability(");
const fixtureBody=stripTypeScriptTypes(head+"\nreturn {timeSlots,selectedDate,selectedBarber,barbers,appointments,isLoading,isRefreshing,isFetchingAppointments,availabilityReady:typeof availabilityReady==='undefined'?null:availabilityReady,readUnavailable:typeof readUnavailable==='undefined'?null:readUnavailable,rosterStatus:typeof rosterStatus==='undefined'?null:rosterStatus,occupancy:typeof occupancy==='undefined'?null:occupancy,handleDateSelect,handleRefresh,fetchAppointments,setSelectedBarber};\n}\nglobalThis.Component=RealTimeSlotAvailability;\n",{mode:"strip"});
const A="2027-01-04",B="2027-01-05",C="2027-01-06",NOW=Date.parse("2027-01-04T00:00:00Z");
const shop=[{id:"barber-a",name:"Fictional A",status:"active"},{id:"barber-b",name:"Fictional B",status:"active"}];
const schedule=[1,2,3,4,5,6].map(dayOfWeek=>({dayOfWeek,isAvailable:true,startTime:"09:00",endTime:"10:00"}));
const defaults=Array.from({length:7},(_,dayOfWeek)=>({dayOfWeek,isAvailable:dayOfWeek!==0,startTime:"09:00",endTime:"17:00"}));
const booked=(date=A,id="barber-a",status="verified")=>({id:"synthetic-appointment-"+id,barberId:id,barber:id,date,time:"9:00 AM",duration:30,status});
function f(){
 let clock=NOW,idx=0,dirty=true,active=true,view,pending=[],updates=0;const hooks=[],effects=[];
 const calls={roster:[],schedule:[],occupancy:[],success:[],error:[]};
 function request(queue,args){let yes,no,settled=false;const promise=new Promise((a,b)=>{yes=a;no=b});const entry={args,resolve(value){assert.equal(settled,false);settled=true;yes(value);},reject(){assert.equal(settled,false);settled=true;no(new Error("fictional read rejected"));},get settled(){return settled}};queue.push(entry);return promise;}
 const ctx={
 Date:class extends Date {constructor(...a){super(...(a.length?a:[clock]));}static now(){return clock;}},
 API:{barbers:{getAll:()=>request(calls.roster,[]),getAvailability:(id)=>request(calls.schedule,[id])},appointments:{getAll:(filters)=>request(calls.occupancy,[JSON.parse(JSON.stringify(filters))])}},
 console:{error(){},warn(){},log(){}},toast:{error:v=>calls.error.push(String(v)),success:v=>calls.success.push(String(v))},
 bookingCivilDate,isFutureManilaSlot,isWithinManilaBookingDateRange,manilaBookingDateBounds,isActiveAppointmentStatus,isTerminalAppointmentStatus,parseDateOnly,parseTimeToMinutes,useManilaAppointmentClock:()=>clock,
 useState(init){const i=idx++;if(!(i in hooks))hooks[i]=typeof init==="function"?init():init;return [hooks[i],v=>{updates++;const next=typeof v==="function"?v(hooks[i]):v;if(!Object.is(next,hooks[i])){hooks[i]=next;dirty=true;}}];},
 useRef(init){const i=idx++;if(!(i in hooks))hooks[i]={current:init};return hooks[i];},
 useEffect(cb,deps){const i=idx++;const before=effects[i];if(!before||deps.length!==before.deps.length||deps.some((d,j)=>!Object.is(d,before.deps[j]))){const next={cb,deps,cleanup:before?.cleanup};effects[i]=next;pending.push(next);}}
 };
 vm.createContext(ctx,{codeGeneration:{strings:false,wasm:false}});vm.runInContext(fixtureBody,ctx,{timeout:1000});
 function render(){assert.ok(active);idx=0;dirty=false;view=ctx.Component();const run=pending;pending=[];for(const effect of run){effect.cleanup?.();effect.cleanup=effect.cb();}}
 async function flush(){for(let n=0;n<24;n++){await Promise.resolve();if(active&&dirty)render();}return view;}
 function strictReplay(){for(const effect of effects)effect?.cleanup?.();for(const effect of effects)if(effect)effect.cleanup=effect.cb();}
 function unmount(){active=false;for(const effect of effects)effect?.cleanup?.();}
 async function select(key){clock+=400;view.handleDateSelect(key===undefined?undefined:parseDateOnly(key));await flush();}
 function statuses(){return Array.from(view.timeSlots,s=>s.status);}
 function open(){return view.timeSlots.some(s=>s.status==="available"||s.status==="limited");}
 function pendingFor(queue){return queue.filter(x=>!x.settled);}
 async function resolveRoster(rows=shop,sched=schedule){for(const r of pendingFor(calls.roster))r.resolve(rows);await flush();for(const r of pendingFor(calls.schedule))r.resolve(sched);await flush();}
 async function finishOccupancy(rows=[]){for(const r of pendingFor(calls.occupancy))r.resolve(rows);await flush();}
 async function boot(rows=[],roster=shop,sched=schedule){render();await resolveRoster(roster,sched);await finishOccupancy(rows);return view;}
 return {calls,render,flush,select,strictReplay,unmount,statuses,open,boot,resolveRoster,finishOccupancy,pendingFor,setClock(value){clock=Date.parse(value);if(active)render();},get view(){return view;},get updates(){return updates;}};
}
function unknown(x){assert.equal(x.open(),false,"unknown must not show available/limited");assert.equal(x.view.timeSlots.length,0);assert.equal(x.view.availabilityReady,false);}
function dayCalls(x,key){assert.deepEqual(x.calls.occupancy.at(-1).args,[{dateFrom:key,dateTo:key}]);}
test("explicit occupancy rejection never creates open preview (old red witness)",async()=>{
 const x=f();x.render();await x.resolveRoster();for(const p of x.pendingFor(x.calls.occupancy))p.reject();await x.flush();
 assert.equal(x.open(),false);unknown(x);assert.equal(x.view.readUnavailable,true);
});
test("pending selected-date read immediately retires prior open slots",async()=>{
 const x=f();await x.boot();assert.equal(x.open(),true);await x.select(B);dayCalls(x,B);unknown(x);assert.equal(x.view.isFetchingAppointments,true);
 await x.finishOccupancy([booked(B,"barber-a"),booked(B,"barber-b")]);assert.deepEqual(x.statuses(),["booked","available"]);
});
test("late previous-date success cannot overwrite current busy result (old red witness)",async()=>{
 const x=f();await x.boot();await x.select(B);const old=x.calls.occupancy.at(-1);await x.select(C);const cur=x.calls.occupancy.at(-1);
 cur.resolve([booked(C,"barber-a"),booked(C,"barber-b")]);await x.flush();assert.equal(x.statuses()[0],"booked");
 old.resolve([]);await x.flush();assert.equal(x.statuses()[0],"booked");assert.equal(bookingCivilDate(x.view.selectedDate),C);
});
test("A-B-A retires first A success and B failure",async()=>{
 const x=f();await x.boot();await x.select(B);const b=x.calls.occupancy.at(-1);await x.select(A);const first=x.calls.occupancy.at(-1);await x.select(C);const c=x.calls.occupancy.at(-1);await x.select(A);const current=x.calls.occupancy.at(-1);
 current.resolve([booked(A,"barber-a"),booked(A,"barber-b")]);await x.flush();assert.equal(x.statuses()[0],"booked");
 first.resolve([]);b.reject();c.resolve([]);await x.flush();assert.equal(x.statuses()[0],"booked");assert.equal(x.view.readUnavailable,false);
});
test("current foreign-date row, conflicting aliases and malformed response hold",async()=>{
 for(const rows of [[booked(B)],[{...booked(),appointment_date:B}],[{...booked(),date:undefined}],[{...booked(),status:"unrecognized"}],{data:[]},[null]]){const x=f();await x.boot(rows);unknown(x);assert.equal(x.view.readUnavailable,true);}
});
test("matching legacy date alias and active/terminal statuses retain behavior",async()=>{
 const legacy={...booked(),date:undefined,appointment_date:A};const done={...booked(A,"barber-b","cancelled"),appointment_date:A};
 const x=f();await x.boot([legacy,done]);assert.deepEqual(x.statuses(),["limited","available"]);assert.equal(x.view.availabilityReady,true);
});
test("successful empty day is distinct from error; returned defaults remain estimates",async()=>{
 const x=f();await x.boot([],shop,defaults);assert.equal(x.view.availabilityReady,true);assert.equal(x.view.readUnavailable,false);assert.equal(x.statuses().length,16);assert.ok(x.statuses().every(s=>s==="available"));
});
test("explicit roster or schedule rejection cannot fabricate hours",async()=>{
 const x=f();x.render();for(const r of x.pendingFor(x.calls.roster))r.resolve(shop);await x.flush();x.calls.schedule[0].reject();x.calls.schedule[1].resolve(schedule);await x.flush();await x.finishOccupancy();unknown(x);assert.equal(x.view.readUnavailable,true);
 const y=f();y.render();y.calls.roster[0].reject();await y.finishOccupancy();unknown(y);assert.equal(y.view.readUnavailable,true);
});
test("empty or unusable returned schedule cannot invent component default hours",async()=>{
 for(const sched of [[],null,{},[{dayOfWeek:1,isAvailable:true,startTime:"25:00",endTime:"26:00"}],[{dayOfWeek:1,isAvailable:true,startTime:"10:00",endTime:"09:00"}],[schedule[0],schedule[0]]]){const x=f();await x.boot([],shop,sched);unknown(x);assert.equal(x.view.readUnavailable,true);}
});
test("explicit off, empty roster and filtered legitimate estimate remain distinct",async()=>{
 const x=f();await x.boot([]);x.view.setSelectedBarber("barber-a");await x.flush();assert.deepEqual(x.statuses(),["limited","limited"]);
 const y=f();await y.boot([],shop,[{dayOfWeek:1,isAvailable:false,startTime:"09:00",endTime:"10:00"}]);assert.equal(y.view.availabilityReady,true);assert.equal(y.view.timeSlots.length,0);assert.equal(y.view.readUnavailable,false);
 const z=f();await z.boot([],[]);assert.equal(z.view.availabilityReady,true);assert.equal(z.view.timeSlots.length,0);assert.equal(z.view.readUnavailable,false);
});
test("refresh with occupancy rejection never toasts success (old red witness)",async()=>{
 const x=f();await x.boot();const p=x.view.handleRefresh();await x.flush();await x.resolveRoster();for(const r of x.pendingFor(x.calls.occupancy))r.reject();await x.flush();await p;await x.flush();assert.equal(x.calls.success.length,0);assert.equal(x.calls.error.length,1);unknown(x);assert.equal(x.view.isRefreshing,false);
});
test("refresh roster failure with empty successful occupancy does not toast success",async()=>{
 const x=f();await x.boot();const p=x.view.handleRefresh();await x.flush();for(const r of x.pendingFor(x.calls.roster))r.reject();await x.finishOccupancy();await p;await x.flush();unknown(x);assert.equal(x.calls.success.length,0);assert.equal(x.calls.error.length,1);
});
test("retry after failure restores only current valid estimate with honest success",async()=>{
 const x=f();x.render();await x.resolveRoster();for(const r of x.pendingFor(x.calls.occupancy))r.reject();await x.flush();unknown(x);
 const retry=x.view.handleRefresh();await x.resolveRoster();await x.finishOccupancy();await retry;await x.flush();assert.equal(x.view.availabilityReady,true);assert.equal(x.open(),true);assert.equal(x.calls.success.length,1);assert.match(x.calls.success[0],/preview updated/);
});
test("date change clears spinner and suppresses obsolete refresh toast",async()=>{
 const x=f();await x.boot();const p=x.view.handleRefresh();await x.flush();const old=x.calls.occupancy.at(-1);await x.select(B);const cur=x.calls.occupancy.at(-1);assert.equal(x.view.isRefreshing,false);cur.resolve([booked(B)]);old.resolve([]);await x.resolveRoster();await p;await x.flush();assert.equal(x.calls.success.length,0);assert.equal(x.calls.error.length,0);assert.equal(x.statuses()[0],"limited");
});
test("newer same-date refresh owns result; superseded roster triggers no schedule reads",async()=>{
 const x=f();await x.boot();const first=x.view.handleRefresh();await x.flush();const oldR=x.calls.roster.at(-1),oldO=x.calls.occupancy.at(-1);const second=x.view.handleRefresh();await x.flush();const newR=x.calls.roster.at(-1),newO=x.calls.occupancy.at(-1);
 newR.resolve(shop);await x.flush();for(const s of x.pendingFor(x.calls.schedule))s.resolve(schedule);newO.resolve([booked()]);await x.flush();await second;await x.flush();const n=x.calls.schedule.length;oldR.resolve(shop);oldO.reject();await first;await x.flush();assert.equal(x.calls.schedule.length,n);assert.equal(x.statuses()[0],"limited");assert.equal(x.calls.success.length,1);assert.equal(x.calls.error.length,0);
});
test("stale same-date handler from before A-B-A cannot launch read or refresh",async()=>{
 const x=f();await x.boot();const old=x.view;await x.select(B);await x.select(A);await x.finishOccupancy();const n=x.calls.occupancy.length,r=x.calls.roster.length;
 await old.fetchAppointments(parseDateOnly(A));await old.handleRefresh();await x.flush();assert.equal(x.calls.occupancy.length,n);assert.equal(x.calls.roster.length,r);assert.equal(x.open(),true);
});
test("unmount retires pending reads and obsolete callbacks without state updates",async()=>{
 const x=f();await x.boot();const p=x.view.handleRefresh();await x.flush();const old=x.view,before=x.updates,n=x.calls.schedule.length;x.unmount();for(const r of x.pendingFor(x.calls.roster))r.resolve(shop);for(const r of x.pendingFor(x.calls.occupancy))r.resolve([]);await p;await x.flush();await old.handleRefresh();await old.fetchAppointments(parseDateOnly(A));old.handleDateSelect(parseDateOnly(B));assert.equal(x.updates,before);assert.equal(x.calls.schedule.length,n);assert.equal(x.calls.success.length,0);
});
test("strict-style effect cleanup replay cannot mark second mount ready from first reads",async()=>{
 const x=f();x.render();const oldR=x.calls.roster[0],oldO=x.calls.occupancy[0];x.strictReplay();await x.flush();const newR=x.calls.roster.at(-1),newO=x.calls.occupancy.at(-1);oldR.resolve(shop);oldO.resolve([]);await x.flush();unknown(x);assert.equal(x.view.isLoading,true);
 newR.resolve(shop);await x.flush();for(const p of x.pendingFor(x.calls.schedule))p.resolve(schedule);newO.resolve([booked()]);await x.flush();assert.equal(x.view.isLoading,false);assert.equal(x.statuses()[0],"limited");
});
test("same date avoids duplicate read; clearing date shows unknown and no refresh reads",async()=>{
 const x=f();await x.boot();const count=x.calls.occupancy.length;await x.select(A);assert.equal(x.calls.occupancy.length,count);await x.select(undefined);unknown(x);const n=x.calls.roster.length;await x.view.handleRefresh();await x.flush();assert.equal(x.calls.occupancy.length,count);assert.equal(x.calls.roster.length,n);
});
test("elapsed boundary retains elapsed start and later slot",async()=>{
 const x=f();await x.boot();x.setClock("2027-01-04T01:00:00Z");await x.flush();assert.deepEqual(x.statuses(),["elapsed","available"]);
});
test("actual JSX gates grid and counts, labels estimates and removes misleading booking prompt",()=>{
 assert.match(source,/availabilityReady \? timeSlots\.filter\(s => s\.status === "available"\)\.length : "—"/);
 assert.match(source,/availabilityReady \? timeSlots\.filter\(s => s\.status === "limited"\)\.length : "—"/);
 assert.match(source,/readUnavailable \? \(\s*<div[^>]+role="alert"/);
 assert.match(source,/No open or busy slots can be inferred from a failed read/);
 assert.match(source,/Schedule estimates from loaded data, not confirmed availability\. Confirm through Book\./);
 assert.doesNotMatch(source,/Click on any available slot to proceed with booking|Live availability based on/);
 assert.equal((source.match(/role="listitem"/g)||[]).length,3);
});

// Independent adjacency: actual supported API clock/identity contract, unknown active rows,
// declared working schedules and stale refresh selection. All values fictional.
test("independent valid 24h active occupancy uses supported canonical time and not midnight",async()=>{
 const x=f();await x.boot([{...booked(A,"barber-a"),time:"09:00"}]);
 assert.equal(x.view.availabilityReady,true);
 assert.deepEqual(x.statuses(),["limited","available"]);
});
test("independent active row missing both clock aliases cannot establish open preview",async()=>{
 const x=f();await x.boot([{...booked(),time:undefined}]);unknown(x);assert.equal(x.view.readUnavailable,true);
});
test("independent active row missing identity cannot establish open preview",async()=>{
 const x=f();await x.boot([{...booked(),barber:undefined,barberId:undefined}]);unknown(x);assert.equal(x.view.readUnavailable,true);
});
test("independent malformed nonstring clock must hold rather than throw in render",async()=>{
 const x=f();await x.boot([{...booked(),time:900}]);unknown(x);assert.equal(x.view.readUnavailable,true);
});
test("independent contradictory or nonfinite active duration must not become open",async()=>{
 for(const duration of [-30,NaN]){ const x=f();await x.boot([{...booked(),duration}]);unknown(x);assert.equal(x.view.readUnavailable,true);}
});
test("independent duplicate roster identity must not count as two available barbers",async()=>{
 const x=f();await x.boot([], [shop[0], {...shop[0],name:"Synthetic duplicate"}]);unknown(x);assert.equal(x.view.readUnavailable,true);
});
test("independent actual explicit API defaults and terminal row missing clock remain non-authoritative usable estimates",async()=>{
 const x=f();await x.boot([{...booked(A,"barber-a","cancelled"),barber:undefined,barberId:undefined,time:undefined}],shop,defaults);
 assert.equal(x.view.availabilityReady,true);assert.equal(x.statuses().length,16);assert.ok(x.statuses().every(s=>s==="available"));
});
test("independent explicit absent workday is not inferred and off row needs no working interval",async()=>{
 const x=f();await x.boot([],shop,[{dayOfWeek:2,isAvailable:false}]);assert.equal(x.view.availabilityReady,true);assert.equal(x.view.timeSlots.length,0);assert.equal(x.view.readUnavailable,false);
});
test("independent fractional/day type and invalid minute explicit schedules hold",async()=>{
 for(const sched of [[{...schedule[0],dayOfWeek:"1"}],[{...schedule[0],dayOfWeek:1.5}],[{...schedule[0],isAvailable:1}],[{...schedule[0],startTime:"09:60"}]]){const x=f();await x.boot([],shop,sched);unknown(x);assert.equal(x.view.readUnavailable,true);}
});
test("independent A-B-A refresh retired after second A and cannot erase current result or toast",async()=>{
 const x=f();await x.boot();const first=x.view.handleRefresh();await x.flush();const oldR=x.calls.roster.at(-1),oldO=x.calls.occupancy.at(-1);
 await x.select(B);const b=x.calls.occupancy.at(-1);await x.select(A);const cur=x.calls.occupancy.at(-1);
 cur.resolve([booked(A,"barber-a"),booked(A,"barber-b")]);b.reject();oldO.resolve([]);oldR.resolve(shop);await x.flush();for(const r of x.pendingFor(x.calls.schedule))r.resolve(schedule);await first;await x.flush();
 assert.equal(x.statuses()[0],"booked");assert.equal(x.view.readUnavailable,false);assert.equal(x.view.isRefreshing,false);assert.equal(x.calls.success.length,0);assert.equal(x.calls.error.length,0);
});

test("R1.1 equivalent 24-hour SQL, 12-hour aliases, duration and identity aliases bind same interval",async()=>{
 const x=f();await x.boot([{...booked(),barber:"Fictional A",barber_id:"barber-a",time:"09:00:00",appointment_time:"9:00 AM",service_duration:30}]);assert.equal(x.view.availabilityReady,true);assert.deepEqual(x.statuses(),["limited","available"]);
});
test("R1.1 canonical time rejects conflicting aliases, nonzero seconds, invalid hours and explicit malformed values",async()=>{
 for(const row of [{...booked(),time:"09:00",appointment_time:"09:30"},{...booked(),time:"09:00:01"},{...booked(),time:"24:00"},{...booked(),time:"09:60"},{...booked(),appointment_time:null},{...booked(),time:Infinity},{...booked(),time:""}]) {
  const x=f();await x.boot([row]);unknown(x);assert.equal(x.view.readUnavailable,true);
 }
});
test("R1.1 valid legacy time, duration and explicit barber aliases without display fields",async()=>{
 const x=f();await x.boot([{...booked(),time:undefined,appointment_time:"09:00",duration:undefined,service_duration:30,barber:undefined,barberId:undefined,barber_id:"barber-a"}]);assert.equal(x.view.availabilityReady,true);assert.deepEqual(x.statuses(),["limited","available"]);
});
test("R1.1 missing, zero, string, infinite and drifting active durations cannot imply a default open interval",async()=>{
 for(const row of [{...booked(),duration:undefined},{...booked(),duration:0},{...booked(),duration:"30"},{...booked(),duration:Infinity},{...booked(),service_duration:0},{...booked(),service_duration:45},{...booked(),service_duration:null}]){
  const x=f();await x.boot([row]);unknown(x);assert.equal(x.view.readUnavailable,true);
 }
});
test("R1.1 conflicting explicit IDs, known contradictory display and nonexistent roster identity hold",async()=>{
 for(const row of [{...booked(),barber_id:"barber-b"},{...booked(),barber:"barber-b"},{...booked(),barber:"Fictional B"},{...booked(),barberId:"barber-missing",barber:undefined},{...booked(),barberId:" barber-a "},{...booked(),barberId:900},{...booked(),barber:null},{...booked(),barberId:null}]){
  const x=f();await x.boot([row]);unknown(x);assert.equal(x.view.readUnavailable,true);
 }
});
test("R1.1 unique legacy label/ID bind; ambiguous legacy label holds; explicit ID disambiguates",async()=>{
 for(const hint of ["Fictional A","barber-a"]){const x=f();await x.boot([{...booked(),barberId:undefined,barber:hint}]);assert.deepEqual(x.statuses(),["limited","available"]);assert.equal(x.view.availabilityReady,true);}
 const same=[shop[0],{...shop[1],name:shop[0].name}];const y=f();await y.boot([{...booked(),barberId:undefined,barber:"Fictional A"}],same);unknown(y);
 const z=f();await z.boot([{...booked(),barber:"Fictional A"}],same);assert.deepEqual(z.statuses(),["limited","available"]);assert.equal(z.view.availabilityReady,true);
 const q=f();await q.boot([{...booked(),barber:"Previous display label"}]);assert.deepEqual(q.statuses(),["limited","available"]);assert.equal(q.view.availabilityReady,true);
});
test("R1.1 roster aliases accept matching or legacy ID, hold duplicate, contradictory, missing or malformed identity before schedules",async()=>{
 const x=f();await x.boot([booked()], [{...shop[0],_id:"barber-a"},{...shop[1],id:undefined,_id:"barber-b"}]);assert.deepEqual(x.statuses(),["limited","available"]);assert.deepEqual(x.calls.schedule.map(c=>c.args[0]),["barber-a","barber-b"]);
 for(const roster of [[shop[0],{...shop[1],id:undefined,_id:"barber-a"}],[{...shop[0],_id:"other"},shop[1]],[{...shop[0],id:undefined},shop[1]],[{...shop[0],id:7},shop[1]],[{...shop[0],name:""},shop[1]],[shop[0],null]]){const y=f();await y.boot([],roster);unknown(y);assert.equal(y.calls.schedule.length,0);}
});
test("R1.1 distinct occupied barber count prevents duplicate rows consuming another barber",async()=>{
 const existing=booked();const x=f();await x.boot([existing,{...existing,id:"fictional-second-row"}]);assert.deepEqual(x.statuses(),["limited","available"]);
 const y=f();await y.boot([existing,{...existing,id:"fictional-second-row"},booked(A,"barber-b")]);assert.deepEqual(y.statuses(),["booked","available"]);
});
test("R1.1 refresh cannot announce success on unresolvable active occupancy after both reads return",async()=>{
 const x=f();await x.boot([]);const refresh=x.view.handleRefresh();await x.flush();await x.resolveRoster();await x.finishOccupancy([{...booked(),barberId:"not-loaded",barber:undefined}]);await refresh;await x.flush();unknown(x);assert.equal(x.calls.success.length,0);assert.equal(x.calls.error.length,1);
});
test("R1.1 terminal noncontrolling malformed fields ignored; legitimate positive finite fractional duration preserves overlap",async()=>{
 const x=f();await x.boot([{...booked(A,"barber-a","completed"),time:900,duration:-30,barberId:undefined,barber:undefined}]);assert.deepEqual(x.statuses(),["available","available"]);
 const y=f();await y.boot([{...booked(),duration:30.5}]);assert.deepEqual(y.statuses(),["limited","limited"]);
});

test("read-only estimates have list semantics, no fake enabled buttons, preserve time/count/status",()=>{
 for(const period of ["morning","afternoon","evening"]){
  const a=source.indexOf("{"+period+".map((slot, index) => (");
  const b=source.indexOf("))}",a);const group=source.slice(a,b);
  assert.ok(a>=0&&b>a);assert.match(group,/role="listitem"/);
  assert.doesNotMatch(group,/<Button|<button|onClick=|tabIndex=|role="button"|disabled=|hover:bg|cursor-not-allowed/);
  assert.match(group,/slot.time/);assert.match(group,/slot.barbersAvailable/);assert.match(group,/slot.totalBarbers/);
  assert.match(group,/Open estimate/);assert.match(group,/Limited estimate/);assert.match(group,/Full/);assert.match(group,/Elapsed/);assert.match(group,/Closed/);
  assert.match(source,new RegExp('role="list" aria-label="'+period[0].toUpperCase()+period.slice(1)+' schedule estimates"'));
 }
});
test("any-barber empty state is an instruction; only real view-all action is interactive",()=>{
 const start=source.indexOf("timeSlots.length === 0 ? (");const end=source.indexOf("Morning Slots",start);
 const section=source.slice(start,end);assert.ok(start>=0&&end>start);
 assert.match(section,/selectedBarber !== "any" \? \(\s*<Button/);
 assert.match(section,/onClick=\{\(\) => setSelectedBarber\("any"\)\}/);
 assert.match(section,/View All Barbers/);assert.match(section,/Choose another date using the calendar/);
 assert.doesNotMatch(section,/Select Another Date/);assert.match(section,/role="status"/);
});
test("mounted customer preview and filter control retain actual accessible route",()=>{
 const mounted=readFileSync(new URL("../src/features/customer/CustomerWorkspace.tsx",import.meta.url),"utf8");
 const select=readFileSync(new URL("../src/components/ui/select.tsx",import.meta.url),"utf8");
 assert.match(mounted,/activeSection === "slots"[^\n]+<RealTimeSlotAvailability/);
 assert.match(source,/<SelectTrigger aria-label="Filter by barber"/);
 assert.match(select,/SelectPrimitive.Trigger/);assert.match(select,/\.\.\.props/);
});
