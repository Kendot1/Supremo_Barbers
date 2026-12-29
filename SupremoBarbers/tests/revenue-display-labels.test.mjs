import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { revenueDisplayLabels } from '../src/utils/revenueDisplayLabels.ts';
import { sortRevenueRows } from '../src/utils/revenueExportSorting.ts';
import { convertToCSV } from '../src/utils/exportUtils.ts';

globalThis.fetch = () => { throw new Error('unexpected synthetic network'); };
const B = '11111111-1111-4111-8111-111111111111';
const S = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
const remote = { barberId:B, barber:'FX Barber',serviceId:S,service:'FX Service' };
const roster = [{id:B,name:'FX Barber', user_id:other}];

test('remote server projection uses joined display names and exposes no ID', () => {
  assert.deepEqual(revenueDisplayLabels(remote,roster),{barber:'FX Barber',serviceName:'FX Service'});
  assert.deepEqual(revenueDisplayLabels(remote,[]),{barber:'FX Barber',serviceName:'FX Service'});
});

test('local joined entities become strings rather than [object Object]', () => {
  const row = {barber_id:B,barber:{id:B,name:'FX Former Barber',phone:'FX private ignored'},service_id:S,service:{id:S,name:'FX Historical Service',price:100}};
  assert.deepEqual(revenueDisplayLabels(row,[]),{barber:'FX Former Barber',serviceName:'FX Historical Service'});
});

test('legacy identifier resolves only by known catalog, never returns raw ID',()=>{
  assert.deepEqual(revenueDisplayLabels({barber:B,barber_id:B,service_name:'FX Alias',service_id:S},roster),{barber:'FX Barber',serviceName:'FX Alias'});
  assert.deepEqual(revenueDisplayLabels({barber:B,barber_id:B,service:S,service_id:S},[]),{barber:'Unknown Barber',serviceName:'Unknown Service'});
});

test('known string-only display name is allowed but unbound raw value is not',()=>{
  assert.equal(revenueDisplayLabels({barber:'FX Barber'},roster).barber,'FX Barber');
  assert.equal(revenueDisplayLabels({barber:'FX-UNBOUND-ID'},roster).barber,'Unknown Barber');
  assert.equal(revenueDisplayLabels({service:'FX-UNBOUND-ID'},roster).serviceName,'Unknown Service');
});

test('explicit named legacy aliases are supported but raw ID aliases are hidden',()=>{
  assert.deepEqual(revenueDisplayLabels({barber_id:B,barber_name:'FX Barber Alias',service_id:S,service_name:'FX Service Alias'},[]),{barber:'FX Barber Alias',serviceName:'FX Service Alias'});
  assert.deepEqual(revenueDisplayLabels({barber_id:B,barber_name:B,service_id:S,service_name:S},[]),{barber:'Unknown Barber',serviceName:'Unknown Service'});
});

test('conflicting explicit and joined IDs cannot invent a label',()=>{
  assert.deepEqual(revenueDisplayLabels({barberId:B,barber_id:other,barber:'FX Wrong',serviceId:S,service:{id:other,name:'FX Wrong'}},roster),{barber:'Unknown Barber',serviceName:'Unknown Service'});
});

test('display names equal known identifiers or UUIDs stay hidden',()=>{
  assert.deepEqual(revenueDisplayLabels({...remote,barber:other,service:B},roster),{barber:'FX Barber',serviceName:'Unknown Service'});
  assert.deepEqual(revenueDisplayLabels({...remote,barber:B,service:S},[]),{barber:'Unknown Barber',serviceName:'Unknown Service'});
});

test('malformed shapes and missing join produce deterministic safe strings',()=>{
  for (const row of [null,{}, {barber:[],service:{}},{barberId:42,service_id:false},{barber:'Unknown',service:'Unknown',barberId:B,serviceId:S}]) {
    assert.deepEqual(revenueDisplayLabels(row,null),{barber:'Unknown Barber',serviceName:'Unknown Service'});
  }
});

test('duplicate catalog matches are not used as an arbitrary identity fallback',()=>{
  const duplicate=[{id:B,name:'FX A'},{id:B,name:'FX B'}];
  assert.equal(revenueDisplayLabels({barber_id:B,barber:B},duplicate).barber,'Unknown Barber');
});

test('projected labels support existing filtering/sorting and CSV without identifier or object fallback',()=>{
  const fake = [
    {id:'FX-APPOINTMENT-HIDDEN',barber:B,barber_id:B,service:S,service_id:S,date:'2031-01-02',price:100},
    {id:'FX-APPOINTMENT-HIDDEN-2',barber_id:B,barber:{id:B,name:'FX Barber'},service_id:S,service:{id:S,name:'FX Service'},date:'2031-01-03',price:200},
  ];
  const rows=fake.map((a)=>({id:a.id,...revenueDisplayLabels(a,[]),date:a.date,price:a.price}));
  assert.doesNotThrow(()=>rows.filter(r=>r.barber.toLowerCase().includes('fx')||r.serviceName.toLowerCase().includes('fx')));
  const sorted=sortRevenueRows(rows);
  assert.equal(sorted.reduce((sum,r)=>sum+r.price,0),300);
  const csv=convertToCSV(sorted.map(r=>({Service:r.serviceName,Barber:r.barber,Date:r.date,Amount:r.price})),['Service','Barber','Date','Amount']);
  assert.match(csv,/Unknown Service/);
  assert.match(csv,/FX Service/);
  assert.doesNotMatch(csv,/FX-APPOINTMENT-HIDDEN|\[object Object\]/);
  for (const id of [B,S]) assert.equal(csv.includes(id),false);
});

test('mounted RevenueModule uses the projection once for table/filter/detail/CSV, preserving counts and amounts',()=>{
  const s=readFileSync(new URL('../src/features/admin/RevenueModule.tsx',import.meta.url),'utf8');
  assert.equal((s.match(/\.\.\.revenueDisplayLabels\(a, barbers\)/g)||[]).length,1);
  assert.doesNotMatch(s,/getBarberName\(|return barberId|barberId:\s*a\.barber/);
  assert.match(s,/\.filter\(\(a\) => a\.status === "completed"\)/);
  assert.match(s,/price: a\.price \|\| a\.total_amount \|\| 0/);
  assert.match(s,/const headers = \["Service", "Barber", "Date", "Amount"\]/);
  assert.match(s,/Barber: txn\.barber/);
  assert.match(s,/Service: txn\.serviceName/);
  assert.match(s,/selectedTransaction\.barber/);
  assert.match(s,/selectedTransaction\.serviceName/);
});

// Non-UUID fixtures match the local identifier shape; no real data.
test('historical joined barber linked user identifiers are never shown even without a catalog entry',()=>{
  const user='FX-LOCAL-LINKED-USER';
  for (const field of ['user_id','userId']) {
    assert.equal(revenueDisplayLabels({barber_id:B,barber:{id:B,[field]:user,name:user}},[]).barber,'Unknown Barber');
  }
});
test('explicit row and customer identifiers, including joined aliases, cannot become labels',()=>{
  const row='FX-LOCAL-APPOINTMENT';
  const customer='FX-LOCAL-CUSTOMER';
  const user='FX-LOCAL-CUSTOMER-USER';
  const aliases=[{customer_id:customer},{customerId:customer},{customer:{id:customer}},
    {customer:{user_id:customer}},{customer:{userId:customer}}];
  for (const alias of aliases) {
    assert.deepEqual(revenueDisplayLabels({id:row,...alias,barber_id:B,barber:{id:B,name:row},
      service_id:S,service:{id:S,name:customer}},[]),{barber:'Unknown Barber',serviceName:'Unknown Service'});
  }
  assert.equal(revenueDisplayLabels({customer:{id:customer,user_id:user},...remote,service:user},[]).serviceName,'Unknown Service');
});
test('invisible format and control differences cannot expose a known identifier; ordinary labels remain unmodified',()=>{
  const b='FX-LOCAL-BARBER';
  const service='FX-LOCAL-SERVICE';
  for (const ch of ['\u200b','\u200d','\ufeff','\u0001','\u202e']) {
    assert.deepEqual(revenueDisplayLabels({barberId:b,barber:b+ch,serviceId:service,service:ch+service},[]),
      {barber:'Unknown Barber',serviceName:'Unknown Service'});
  }
  const ordinary='José\u200d Silva';
  assert.equal(revenueDisplayLabels({...remote,barber:ordinary},[]).barber,ordinary);
});

test('legacy Appointment.userId is a known identity when customer alias is absent',()=>{
  const legacy='FX-LEGACY-USER';
  assert.deepEqual(revenueDisplayLabels({...remote,userId:legacy,barber:legacy,service:legacy},[]),
    {barber:'Unknown Barber',serviceName:'Unknown Service'});
});
test('distinct legacy Appointment.userId and customer_id both remain forbidden identifiers',()=>{
  const legacy='FX-LEGACY-USER';
  const customer='FX-CURRENT-CUSTOMER';
  const got=revenueDisplayLabels({...remote,userId:legacy,customer_id:customer,barber_name:legacy,
    service_name:customer,barber:legacy,service:customer},[]);
  assert.deepEqual(got,{barber:'Unknown Barber',serviceName:'Unknown Service'});
});
test('default-ignorable marks outside Cc/Cf cannot disguise known identifiers; successful display text keeps marks',()=>{
  const b='FX-LOCAL-BARBER';
  const svc='FX-LOCAL-SERVICE';
  for (const ch of ['\u034f','\ufe0f','\u180b','\u115f']) {
    assert.match(ch,/\p{Default_Ignorable_Code_Point}/u);
    assert.deepEqual(revenueDisplayLabels({barberId:b,barber:b.slice(0,3)+ch+b.slice(3),serviceId:svc,service:ch+svc},[]),
      {barber:'Unknown Barber',serviceName:'Unknown Service'});
  }
  const ordinary='A\u0301lex\u200d';
  const variation='Care ❤️';
  assert.deepEqual(revenueDisplayLabels({...remote,barber:ordinary,service:variation},[]),{barber:ordinary,serviceName:variation});
});
