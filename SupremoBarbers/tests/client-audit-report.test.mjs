import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClientAuditReport, readClientAuditReportBody } from '../supabase/functions/server/clientAuditReport.ts';

// This suite constructs only in-memory synthetic Request objects. No fetch,
// Supabase client, server route, database, auth, or real account/payment.
globalThis.fetch = () => { throw new Error('unexpected network'); };
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const fx = (role='barber', extra={}) => ({id:A,name:'FX Barber',email:'fx@example.invalid',role,is_active:true,...extra});
const report = (actor, body) => buildClientAuditReport(actor, body);
const hold = (actor,body,code) => { const r=report(actor,body); assert.equal(r.ok,false); assert.equal(r.code,code); };
const row = (actor,body) => { const r=report(actor,body); assert.equal(r.ok,true); return r.row; };
const send = (body,headers={}) => readClientAuditReportBody(new Request('https://fixture.invalid/', {method:'POST',headers:{'content-type':'application/json',...headers},body}));
test('barber payment client report never claims admin, paid, authoritative target or stores raw proof',()=>{
  const r=row(fx(),{action:'payment_verified',entity_type:'appointment',entity_id:B,status:'success',
    details:{description:'FAKE PAID',amount:900,proofUrl:'https://proof.invalid/private',actor_id:B,created_at:'FX',password:'FX'}});
  assert.deepEqual([r.user_id,r.username,r.resource,r.entity_id,r.entity_type,r.status,r.action],[A,'FX Barber','barber',A,'user','warning','client_reported_payment_verified']);
  assert.deepEqual(Object.keys(r).sort(),['action','details','entity_id','entity_type','resource','status','user_id','username']);
  const out=JSON.stringify(r);
  for(const value of [B,'FAKE PAID','proof.invalid','password','created_at','900','fx@example.invalid'])assert.equal(out.includes(value),false);
  assert.equal(r.details.provenance,'client_reported_v1');
  assert.equal(r.details.verification,'unverified');
  assert.match(r.details.description,/No business outcome confirmed/);
});
test('verified active actor legacy matching hints accepted only as hints',()=>{
  const r=row(fx(),{action:'profile_updated',user_id:A.toUpperCase(),user_role:'barber',user_name:'FX Barber',
    user_email:'fx@example.invalid',entity_type:'user',entity_id:A,status:'success',details:{provenance:'authoritative'}});
  assert.equal(r.action,'client_reported_profile_updated');assert.equal(r.details.provenance,'client_reported_v1');
  assert.equal(r.status,'warning');assert.equal(r.entity_id,A);
});
test('all actor spoof hints and unknown top-level authority fields deny',()=>{
  for(const field of [{user_id:B},{user_name:'Admin'},{user_email:'other@example.invalid'},{user_role:'admin'},
    {user_role:'system'}]) hold(fx(),{action:'payment_approved',...field},'AUDIT_REPORT_ACTOR_MISMATCH');
  for(const field of [{created_at:'FX'},{actor_id:B},{resource:'admin'},{branch_id:B},{authoritative:true}])
    hold(fx(),{action:'payment_approved',...field},'AUDIT_REPORT_FIELDS');
  hold(fx(),JSON.parse('{"action":"payment_approved","__proto__":{}}'),'AUDIT_REPORT_FIELDS');
});
test('explicit active profile, stable UUID and known role required',()=>{
  for(const a of [null,fx('barber',{is_active:false}),fx('barber',{is_active:null}),fx('barber',{is_active:undefined}),fx('barber',{is_active:'true'}),fx('barber',{id:'someone'})])
    hold(a,{action:'payment_approved'},'AUDIT_REPORT_ACTIVE_ACTOR_REQUIRED');
  hold(fx('system'),{action:'payment_approved'},'AUDIT_REPORT_ROLE');
  hold(fx('unknown'),{action:'payment_approved'},'AUDIT_REPORT_ROLE');
  const r=row(fx('super_admin'),{action:'payment_approved'});
  assert.equal(r.resource,'super-admin');
});
test('report role is independent of business authorization and no privileged labels for customer/staff',()=>{
  hold(fx('customer'),{action:'payment_approved'},'AUDIT_REPORT_ACTION_ROLE');
  hold(fx('staff'),{action:'payment_approved'},'AUDIT_REPORT_ACTION_ROLE');
  hold(fx(),{action:'appointment_cancelled_by_admin'},'AUDIT_REPORT_ACTION_ROLE');
  hold(fx('admin'),{action:'appointment_cancelled_by_barber'},'AUDIT_REPORT_ACTION_ROLE');
  for(const action of ['appointment_approved','appointment_completed','appointment_cancelled_by_barber','appointment_rescheduled','payment_rejected'])
    assert.equal(row(fx(),{action}).status,'warning');
  assert.equal(row(fx('admin'),{action:'user_created'}).resource,'admin');
  assert.equal(row(fx('customer'),{action:'appointment_created'}).resource,'customer');
});
test('delete, fund reversal, settlement, arbitrary reports and security-failure claims prohibited',()=>{
  for(const action of ['user_deleted','barber_deleted','service_deleted','payment_refunded','payment_settled','login_failed','anything','constructor','__proto__','appointment_unknown'])
    hold(fx('admin'),{action},'AUDIT_REPORT_ACTION');
});
test('target hints cannot become entity association; self-target cross-account denied',()=>{
  hold(fx(),{action:'profile_updated',entity_id:B},'AUDIT_REPORT_ENTITY_HINT');
  hold(fx(),{action:'payment_verified',entity_type:'user'},'AUDIT_REPORT_ENTITY_HINT');
  hold(fx(),{action:'payment_verified',entity_id:'x'.repeat(129)},'AUDIT_REPORT_ENTITY_HINT');
  assert.equal(row(fx(),{action:'payment_verified',entity_type:'appointment',entity_id:B}).entity_id,A);
});
test('malformed status or details fail, arbitrary body values never change row status',()=>{
  for(const status of ['paid','failed',null,{},true])hold(fx(),{action:'payment_approved',status},'AUDIT_REPORT_STATUS_HINT');
  for(const details of [null,[],false,'raw',Object.fromEntries(Array.from({length:33},(_,i)=>['k'+i,i]))])
    hold(fx(),{action:'payment_approved',details},'AUDIT_REPORT_DETAILS');
  for(const status of ['success','error','warning'])assert.equal(row(fx(),{action:'payment_approved',status}).status,'warning');
});
test('unsafe server display name is not used; stable actor retained',()=>{
  const r=row(fx('barber',{name:'bad\nline'}),{action:'appointment_completed'});
  assert.equal(r.username,'Account');assert.equal(r.user_id,A);
});
test('bounded JSON accepts ordinary valid UTF-8 and pretty legacy object',async()=>{
  const q=await send(' { "action": "payment_approved", "details": {"nested":{"x":"FX"}} } ');
  assert.equal(q.ok,true);assert.equal(row(fx(),q.body).details.verification,'unverified');
});
test('detect literal and escape-equivalent duplicate top-level keys before report',async()=>{
  for(const raw of ['{"action":"payment_approved","action":"payment_rejected"}','{"user_id":"'+B+'","\\u0075ser_id":"'+A+'","action":"payment_approved"}'])
    assert.equal((await send(raw)).code,'AUDIT_REPORT_DUPLICATE_KEYS');
});
test('malformed syntax, invalid UTF8, BOM, empty and trailing text rejected',async()=>{
  for(const raw of ['{','{}{}','',new Uint8Array([0xef,0xbb,0xbf,0x7b,0x7d]),new Uint8Array([0x7b,0xff,0x7d])])
    assert.equal((await send(raw)).code,'AUDIT_REPORT_BODY');
});
test('body cap enforced on declared size and actual streamed bytes; length mismatch denied',async()=>{
  assert.equal((await send('{}',{'content-length':'8193'})).code,'AUDIT_REPORT_TOO_LARGE');
  assert.equal((await send(new Uint8Array(8193))).code,'AUDIT_REPORT_TOO_LARGE');
  assert.equal((await send('{}',{'content-length':'3'})).code,'AUDIT_REPORT_BODY');
  assert.equal((await send('{}',{'content-length':'-1'})).code,'AUDIT_REPORT_BODY');
  assert.equal((await send('{}',{'content-type':'text/plain'})).code,'AUDIT_REPORT_CONTENT_TYPE');
});
test('bounded validator distinguishes top-level action from nested strings and escaped punctuation',async()=>{
  const q=await send(JSON.stringify({action:'profile_updated',details:{action:'payment_approved',text:'}, "action": "foo"',nested:{user_id:B}}}));
  assert.equal(q.ok,true);const r=row(fx(),q.body);assert.equal(r.action,'client_reported_profile_updated');assert.equal(JSON.stringify(r).includes(B),false);
});
