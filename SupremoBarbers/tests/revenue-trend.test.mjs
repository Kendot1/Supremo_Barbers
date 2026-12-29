import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { stripTypeScriptTypes } from "node:module";
import { buildRevenuePeriodCards, buildRevenueTrend as buildTrend, revenueTrendExclusions } from "../src/utils/revenueTrend.ts";

const buildRevenueTrend=(appointments,period,now,source="local")=>buildTrend(appointments,period,now,source);

const now=new Date("2026-12-31T16:00:00Z"); // Jan 1, 2027 midnight in Manila.
let sequence=0;
function row(date,time,price=100,other={}){
  return {id:`FX-private-${++sequence}`,date,time,price,status:"completed",...other};
}
const points=r=>Object.fromEntries(r.points.map(p=>[p.id,p.revenue]));
const total=r=>r.points.reduce((sum,p)=>sum+p.revenue,0);

test("midnight Manila changes today while UTC is still December 31; real hours including 00 and 23",()=>{
  const rows=[row("2026-12-31","23:59",1000),row("2027-01-01","00:00",25),row("2027-01-01","01:29",30),row("2027-01-01","23:59",50),row("2027-01-02","00:00",10000)];
  const before=buildRevenueTrend(rows,"day",new Date("2026-12-31T15:59:59.999Z"));
  assert.equal(before.points.at(0).id,"2026-12-31T00");assert.equal(total(before),1000);
  const trend=buildRevenueTrend(rows,"day",now),p=points(trend);
  assert.equal(trend.points.length,24);assert.equal(trend.points[0].day,"00:00");assert.equal(trend.points.at(-1).day,"23:00");
  assert.equal(p["2027-01-01T00"],25);assert.equal(p["2027-01-01T01"],30);assert.equal(p["2027-01-01T23"],50);assert.equal(total(trend),105);
  assert.equal(trend.unknownTimes,0);assert.equal(trend.unknownDates,0);
});
test("actual AM/PM, 24h, alias-only and agreed aliases group using the canonical schedule parser",()=>{
  const rows=[row("2027-01-01","12:00 AM",5),row("2027-01-01","12:15 PM",6),row("2027-01-01","7:05 PM",8),
    row("2027-01-01","19:50",10),row(undefined,undefined,11,{appointment_date:"2027-01-01",appointment_time:"19:20"}),
    row("2027-01-01","8:00 AM",12,{appointment_date:"2027-01-01",appointment_time:"08:00"})];
  const result=buildRevenueTrend(rows,"day",now),p=points(result);
  assert.equal(p["2027-01-01T00"],5);assert.equal(p["2027-01-01T12"],6);assert.equal(p["2027-01-01T19"],29);assert.equal(p["2027-01-01T08"],12);
  assert.equal(total(result),52);
});
test("unverified or conflicting schedule dates excluded, never fallback to today/created_at",()=>{
  const rows=[
    row(undefined,"10:00",1,{created_at:"2027-01-01T01:00:00Z"}),
    row("2027-01-01T10:00:00+08:00","10:00",2),
    row("2027-02-30","10:00",3),
    row("2027-01-01","10:00",4,{appointment_date:"2026-12-31"}),
    row("2027-01-01","10:00",5,{appointment_date:"2027-01-99"}),
    row("2027-01-01","10:00",6,{appointment_date:""}),
  ];
  const trend=buildRevenueTrend(rows,"day",now);
  assert.equal(trend.unknownDates,5);assert.equal(total(trend),6);
  assert.match(revenueTrendExclusions(trend),/5 loaded completed appointments with unverified dates/);
  assert.equal(trend.unknownTimes,0);
});
test("unverified, seconds-only, timestamp/timezone or conflicting times are never fabricated as hours",()=>{
  const rows=[
    row("2027-01-01",undefined,1,{created_at:"2027-01-01T01:00:00Z"}),
    row("2027-01-01","24:00",2),row("2027-01-01","7:60 PM",3),
    row("2027-01-01","08:00:00",4),row("2027-01-01","08:00Z",5),
    row("2027-01-01","08:00",6,{appointment_time:"09:00"}),
    row("2026-12-31",null,7),
  ];
  const trend=buildRevenueTrend(rows,"day",now); assert.equal(trend.unknownTimes,6);
  assert.equal(total(trend),0);assert.match(revenueTrendExclusions(trend),/6 in the selected day with unverified scheduled times/);
  assert.match(revenueTrendExclusions(trend),/A zero total may mean no eligible loaded records or eligible loaded values of zero; it is not evidence of no business activity/);
});
test("date-only periods legitimately include unverified-time completed rows with verified civil dates",()=>{
  const rows=[row("2027-01-01",null,200),row("2026-12-31","wrong",50),row("2026-12-31","13:00",25,{appointment_time:"11:00"})];
  const week=buildRevenueTrend(rows,"week",now);
  assert.equal(total(week),275);assert.equal(week.unknownTimes,0);
  assert.doesNotMatch(revenueTrendExclusions(week),/in the selected day with unverified scheduled times/);
});
test("strict rolling seven Manila days chronological across new year, excluding old and future",()=>{
  const rows=[row("2026-12-25","10:00",1000),row("2026-12-26","10:00",3),row("2026-12-27","10:00",7),row("2026-12-31","10:00",9),row("2027-01-01","10:00",11),row("2027-01-02","10:00",2000)];
  const r=buildRevenueTrend(rows,"week",now);
  assert.deepEqual(r.points.map(p=>p.id),["2026-12-26","2026-12-27","2026-12-28","2026-12-29","2026-12-30","2026-12-31","2027-01-01"]);
  assert.deepEqual(r.points.map(p=>p.revenue),[3,7,0,0,0,9,11]);assert.match(r.windowLabel,/2026-12-26 to 2027-01-01/);
  assert.equal(r.points[0].day,"Sat Dec 26");assert.equal(r.points.at(-1).day,"Fri Jan 1");
});
test("rolling thirty Manila dates has exact inclusive boundary over February leap day",()=>{
  const leap=new Date("2028-03-01T01:00:00Z");
  const rows=[row("2028-01-31","10:00",500),row("2028-02-01","10:00",5),row("2028-02-29","10:00",9),row("2028-03-01","10:00",11),row("2028-03-02","10:00",500)];
  const r=buildRevenueTrend(rows,"month",leap);
  assert.equal(r.points.length,30);assert.equal(r.points[0].id,"2028-02-01");assert.equal(r.points.at(-1).id,"2028-03-01");assert.equal(points(r)["2028-02-29"],9);assert.equal(total(r),25);
});
test("actual rolling 12 calendar-months include explicit year+month and never combine same month across years",()=>{
  const rows=[row("2025-12-31","10:00",3000),row("2026-01-01","10:00",2000),row("2026-02-01","10:00",5),row("2026-12-31","10:00",44),
    row("2027-01-01","10:00",13),row("2027-01-02","10:00",1000),row("2027-02-01","10:00",3000)];
  const r=buildRevenueTrend(rows,"year",now),p=points(r);
  assert.equal(r.points.length,12);assert.equal(r.points[0].id,"2026-02");assert.equal(r.points.at(-1).id,"2027-01");
  assert.equal(r.points[0].day,"Feb 2026");assert.equal(r.points.at(-1).day,"Jan 2027");
  assert.equal(p["2026-02"],5);assert.equal(p["2026-12"],44);assert.equal(p["2027-01"],13);
  assert.equal(total(r),62);assert.match(r.windowLabel,/Last 12 Manila calendar months/);
});
test("year rolling month remains unique through Manila Dec 31 to Jan 1 change",()=>{
  const t=buildRevenueTrend([],"year",new Date("2026-12-31T15:59:59.999Z")),u=buildRevenueTrend([],"year",now);
  assert.equal(t.points[0].id,"2026-01");assert.equal(t.points.at(-1).id,"2026-12");
  assert.equal(u.points[0].id,"2026-02");assert.equal(u.points.at(-1).id,"2027-01");
  assert.equal(new Set(t.points.map(p=>p.id)).size,12);assert.equal(new Set(u.points.map(p=>p.id)).size,12);
});
test("loaded completed only; original numeric amount precedence and zero retained, no payment status reinterpretation",()=>{
  const rows=[
    row("2027-01-01","08:00",100,{total_amount:250,paymentStatus:"pending"}),
    row("2027-01-01","08:20",0,{total_amount:50,paymentStatus:"rejected"}),
    row("2027-01-01","08:30",0),
    row("2027-01-01","08:30",10,{status:"pending",paymentStatus:"verified"}),
    row("2027-01-01","08:30",15,{status:"cancelled",paymentStatus:"verified"}),
    row("2027-01-01","08:30",-3,{payment_status:"verified"})
  ];
  const r=buildRevenueTrend(rows,"day",now);
  assert.equal(points(r)["2027-01-01T08"],150);
  assert.equal(r.unknownAmounts,1);assert.equal(total(r),150);
});
test("invalid amounts omitted and counted rather than fabricated; explicit zero and fallback legitimate",()=>{
  const rows=[
    row("2027-01-01","08:00",12,{price:undefined,total_amount:undefined}),
    row("2027-01-01","08:00","100"),
    row("2027-01-01","08:00",Infinity),
    row("2027-01-01","08:00",NaN),
    row("2027-01-01","08:00",0),
    row("2027-01-01","08:00",7,{price:undefined,total_amount:7}),
    row("2027-01-01","08:00",9,{price:undefined,total_amount:0})
  ];
  const r=buildRevenueTrend(rows,"day",now);
  assert.equal(r.unknownAmounts,4);assert.equal(total(r),7);
  assert.match(revenueTrendExclusions(r),/4 in otherwise eligible chart buckets with unverified amounts/);
});
test("unknown counters are nonoverlapping, dates across loaded completed; amounts only eligible window",()=>{
  const rows=[
    row(undefined,undefined,0,{price:undefined,total_amount:undefined}),
    row("2027-01-01",undefined,0,{price:undefined,total_amount:undefined}),
    row("2027-01-01","09:00",0,{price:undefined,total_amount:undefined}),
    row("2026-12-31","09:00",0,{price:undefined,total_amount:undefined}),
    row(undefined,undefined,10,{status:"pending"})
  ];
  const day=buildRevenueTrend(rows,"day",now);assert.deepEqual([day.unknownDates,day.unknownTimes,day.unknownAmounts],[1,1,1]);
  const week=buildRevenueTrend(rows,"week",now);assert.deepEqual([week.unknownDates,week.unknownTimes,week.unknownAmounts],[1,0,3]);
});
test("invalid clock or unsupported period withholds chart, not all-zero fabricated series",()=>{
  for (const [p,d] of [["day",new Date(NaN)],["invalid",now]]){
    const r=buildRevenueTrend([row("2027-01-01","09:00")],p,d);assert.equal(r.available,false);assert.deepEqual(r.points,[]);assert.equal(revenueTrendExclusions(r),"No chart is available.");
  }
});
test("pure deterministic series, no input mutations, no raw identity/leak in chart point IDs or exclusion message",()=>{
  const rows=Object.freeze([Object.freeze(row("2027-01-01","09:30",17,{customer_name:"FX-sensitive name"}))]);
  for(const p of ["day","week","month","year"]){
    const a=buildRevenueTrend(rows,p,now),b=buildRevenueTrend(rows,p,now);
    assert.deepEqual(a,b);assert.doesNotMatch(JSON.stringify(a)+revenueTrendExclusions(a),/FX-private|FX-sensitive|customer_name/);
  }
});
test("chart source uses loaded raw appointments, clock and actual helper, no random assignment or fake paid claims",()=>{
  const ui=readFileSync(new URL("../src/features/admin/RevenueModule.tsx",import.meta.url),"utf8");
  const a=ui.indexOf("  // This trend is by"),b=ui.indexOf("  // Calculate top services data",a);assert.ok(a>=0&&b>a);
  const code=ui.slice(a,b);assert.match(ui,/const chartNow = useManilaAppointmentClock\(\)/);
  assert.match(code,/buildRevenueTrend\(appointments, timeFilter, new Date\(chartNow\), activeReport\?\.page.source.kind\)/);
  assert.doesNotMatch(ui,/Math\.random\(\)|dailyRevenueData/);
  assert.match(ui,/LineChart data=\{revenueTrend.points\}/);
  assert.match(ui,/Received display values only, not verified service prices, settled payments or a complete history/);
  assert.match(ui,/\{revenueTrend.available \? \(/);
  assert.match(ui,/revenueTrendExclusions\(revenueTrend\)/);
  const ctx=vm.createContext({useMemo:fn=>fn(),appointments:[row("2027-01-01","22:30",20)],timeFilter:"day",chartNow:now.getTime(),activeReport:{page:{source:{kind:"first-page"}}},buildRevenueTrend:buildTrend},{codeGeneration:{strings:false,wasm:false}});
  vm.runInContext(code+"globalThis.observed=revenueTrend;",ctx,{timeout:1000});
  assert.equal(points(ctx.observed)["2027-01-01T22"],20);
});

test("hosted and local received amount validation agree with report scope, including co-present aliases",()=>{
  const invalid=[row("2027-01-01","10:00",-1),row("2027-01-01","10:00",99,{total_amount:"not numeric"}),row("2027-01-01","10:00",0,{total_amount:null}),row("2027-01-01","10:00",20,{total_amount:-5})];
  for(const source of ["first-page","local"]){
    const r=buildTrend(invalid,"day",now,source);
    assert.equal(total(r),0);assert.equal(r.unknownAmounts,4);
  }
  const mixed=[row("2027-01-01","10:00",0,{total_amount:25}),row("2027-01-01","10:00",0,{price:undefined,total_amount:30}),row("2027-01-01","10:00",0,{totalAmount:125})];
  const hosted=buildTrend(mixed,"day",now,"first-page"),local=buildTrend(mixed,"day",now,"local");
  assert.equal(total(hosted),0);assert.equal(hosted.unknownAmounts,2);
  assert.equal(total(local),55);assert.equal(local.unknownAmounts,0);
});
test("missing or unclassified source holds the chart without fabricating all-zero values",()=>{
  for(const source of [undefined,null,"unknown"]){
    const r=buildTrend([row("2027-01-01","10:00",100)],"day",now,source);
    assert.equal(r.available,false);assert.deepEqual(r.points,[]);assert.match(r.windowLabel,/source unavailable/);
  }
});
test("actual chart source and memo follow the active report, hosted zero limitation is visible",()=>{
  const ui=readFileSync(new URL("../src/features/admin/RevenueModule.tsx",import.meta.url),"utf8");
  assert.match(ui,/\[appointments, timeFilter, chartNow, activeReport\?\.page.source.kind\]/);
  assert.match(ui,/The hosted response may default a missing service price to zero/);
  assert.match(ui,/if \(!activeReport\).*?No report or total is available/s);
  const a=ui.indexOf("  // This trend is by"),b=ui.indexOf("  // Calculate top services data",a),code=ui.slice(a,b);
  for(const [activeReport,expected,available] of [[null,0,false],[{page:{source:{kind:"local"}}},25,true],[{page:{source:{kind:"first-page"}}},0,true]]){
    const ctx=vm.createContext({useMemo:fn=>fn(),appointments:activeReport?[row("2027-01-01","10:00",0,{total_amount:25})]:[],timeFilter:"day",chartNow:now.getTime(),activeReport,buildRevenueTrend:buildTrend},{codeGeneration:{strings:false,wasm:false}});
    vm.runInContext(code+"globalThis.observed=revenueTrend;",ctx,{timeout:1000});
    assert.equal(total(ctx.observed),expected);assert.equal(ctx.observed.available,available);
  }
});

test("Manila date cards and daily chart agree across UTC new-year midnight when hours known",()=>{
  const rows=[row("2026-12-31","23:00",100),row("2027-01-01","09:00",25),row("2027-01-02","10:00",1000)];
  const previous=new Date("2026-12-31T15:59:59.999Z"),current=new Date("2026-12-31T16:00:00Z");
  for(const [at,expected] of [[previous,100],[current,25]]){
    const card=buildRevenuePeriodCards(rows,at,"first-page");
    assert.equal(card.available,true);assert.equal(card.dailyRevenue,expected);
    assert.equal(card.dailyRevenue,total(buildTrend(rows,"day",at,"first-page")));
  }
  const after=buildRevenuePeriodCards(rows,current,"first-page");
  assert.equal(after.monthlyRevenue,25);assert.equal(after.totalTransactions,1);assert.equal(after.dailyGrowth,-75);assert.equal(after.monthlyGrowth,-75);
});
test("calendar month-to-date matches final monthly chart bucket, excludes later dates and other years, uses prior full month",()=>{
  const at=new Date("2027-01-15T12:00:00Z");
  const rows=[row("2027-01-01","09:00",25),row("2027-01-02","09:00",35),row("2027-01-16","09:00",900),row("2026-12-01","09:00",20),row("2026-12-31","09:00",20),row("2026-01-01","09:00",1000)];
  const card=buildRevenuePeriodCards(rows,at,"first-page"),year=buildTrend(rows,"year",at,"first-page");
  assert.equal(card.monthlyRevenue,60);assert.equal(card.monthlyRevenue,year.points.at(-1).revenue);
  assert.equal(card.monthlyGrowth,50);assert.equal(card.totalTransactions,2);assert.equal(card.transactionGrowth,0);
  assert.equal(card.dailyRevenue,0);assert.equal(card.dailyGrowth,null);
});
test("leap-day date cards include valid scheduled dates without known hours; chart counts hourly exclusions",()=>{
  const at=new Date("2028-02-29T12:00:00Z");
  const rows=[row("2028-02-29","10:00",5),row("2028-02-29",undefined,0,{total_amount:20}),row("2028-02-28","bad",15),row("2028-01-31","10:00",20),row("2028-03-01","10:00",1000)];
  const card=buildRevenuePeriodCards(rows,at,"local"),day=buildTrend(rows,"day",at,"local"),year=buildTrend(rows,"year",at,"local");
  assert.equal(card.dailyRevenue,25);assert.equal(total(day),5);assert.equal(day.unknownTimes,1);
  assert.equal(card.monthlyRevenue,40);assert.equal(year.points.at(-1).revenue,40);assert.equal(card.totalTransactions,3);assert.equal(card.dailyGrowth,67);assert.equal(card.monthlyGrowth,100);
});
test("valid received zero remains available, absent prior comparison and invalid clock/source/record hold truthfully",()=>{
  const zero=[row("2027-01-01","10:00",0,{totalAmount:100})], valid=buildRevenuePeriodCards(zero,now,"first-page");
  assert.equal(valid.available,true);assert.equal(valid.dailyRevenue,0);assert.equal(valid.monthlyRevenue,0);assert.equal(valid.totalTransactions,1);
  assert.deepEqual([valid.dailyGrowth,valid.monthlyGrowth,valid.transactionGrowth],[null,null,null]);
  for(const [rows,at,source] of [[zero,new Date(NaN),"first-page"],[zero,now,undefined],[[row("2027-01-01","10:00",-1)],now,"local"],[[row("2027-01-99","10:00",25)],now,"first-page"],[[row("2027-01-01","10:00",0,{total_amount:1})],now,"first-page"]]){
    const value=buildRevenuePeriodCards(rows,at,source);assert.equal(value.available,false);assert.equal(value.dailyGrowth,null);
  }
});
test("card amount and count include only completed validated rows and protect nonfinite totals and derived growth",()=>{
  const rows=[row("2027-01-01","10:00",42),row("2027-01-01","10:00",99,{status:"pending"}),row("2027-01-01","10:00",5,{status:"cancelled"})];
  const a=buildRevenuePeriodCards(rows,now,"first-page");assert.equal(a.dailyRevenue,42);assert.equal(a.totalTransactions,1);
  const overflow=buildRevenuePeriodCards([row("2027-01-01","10:00",Number.MAX_VALUE),row("2027-01-01","11:00",Number.MAX_VALUE)],now,"first-page");assert.equal(overflow.available,false);
  const tiny=buildRevenuePeriodCards([row("2026-12-31","10:00",Number.MIN_VALUE),row("2027-01-01","10:00",1)],now,"first-page");assert.equal(tiny.available,true);assert.equal(tiny.dailyGrowth,null);assert.equal(tiny.monthlyGrowth,null);
});
test("actual card memo re-evaluates at clock-only rollover; UI explicitly distinguishes loaded date cards from hourly exclusions",()=>{
  const ui=readFileSync(new URL("../src/features/admin/RevenueModule.tsx",import.meta.url),"utf8");
  const a=ui.indexOf("  // Calculate analytics from real transactions with growth rates"),b=ui.indexOf("  // This trend is by",a);assert.ok(a>=0&&b>a);
  const code=ui.slice(a,b);assert.match(code,/buildRevenuePeriodCards\(\s*appointments, new Date\(chartNow\), activeReport\?\.page.source.kind/);
  assert.match(code,/\[appointments, transactions, chartNow, activeReport\?\.page.source.kind\]/);
  const rows=[row("2026-12-31","22:00",100,{serviceName:"FX Old"}),row("2027-01-01","01:00",25,{serviceName:"FX New"})];
  let deps,value;
  const ctx=vm.createContext({appointments:rows,transactions:rows,chartNow:Date.parse("2026-12-31T15:59:59.999Z"),activeReport:{page:{source:{kind:"first-page"}}},buildRevenuePeriodCards,
    useMemo(fn,next){if(deps&&deps.every((d,i)=>d===next[i]))return value;deps=next;value=fn();return value;}},{codeGeneration:{strings:false,wasm:false}});
  const render=()=>vm.runInContext("(function(){"+stripTypeScriptTypes(code,{mode:"strip"})+"return analytics;})()",ctx,{timeout:1000});
  assert.equal(render().dailyRevenue,100);ctx.chartNow=Date.parse("2026-12-31T16:00:00Z");const a2=render();assert.equal(a2.dailyRevenue,25);assert.equal(a2.topService,"FX Old");
  assert.match(ui,/Today \(Manila\)/);assert.match(ui,/Month to date \(Manila\)/);
  assert.match(ui,/Date cards use Manila dates, including unverified scheduled hours; the hourly chart omits those hours/);
  assert.match(ui,/analytics\.available \? .*analytics.dailyRevenue/);assert.match(ui,/analytics.dailyGrowth === null \? "—"/);
});
