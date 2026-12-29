import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";

// Run only the exact pure display projection; baseline witness executes the existing
// amount IIFE up to (not including) its JSX return. No React, proof fetch or payment code.
const source=readFileSync(new URL("../src/features/barber/BarberScheduleCalendar.tsx",import.meta.url),"utf8").replace(/\r\n/g,"\n");
const panel=source.slice(source.indexOf("{/* Payment Information */}"),source.indexOf("{/* Loyalty Points */}"));
const candidate=source.includes("function calendarPaymentReadout(");
function view(row){
 if(candidate){
  const start=source.indexOf("function calendarRecordedAmount("),end=source.indexOf("export function BarberScheduleCalendar(",start);
  assert.ok(start>=0&&end>start);
  const ctx=vm.createContext({row},{codeGeneration:{strings:false,wasm:false}});
  vm.runInContext(stripTypeScriptTypes(source.slice(start,end)+"\nglobalThis.result=calendarPaymentReadout(row);",{mode:"strip"}),ctx,{timeout:1000});
  return {...JSON.parse(JSON.stringify(ctx.result)),neutral:!(/text-green-|bg-green-/.test(panel))};
 }
 let result={total:"₱"+row?.price,deposit:"Not shown",balance:"Not shown",status:row?.paymentStatus??"Not shown",neutral:true};
 if(row?.downPaymentPaid){
  const marker="{selectedAppointment.downPaymentPaid && (() => {";
  const start=source.indexOf(marker)+marker.length,end=source.indexOf("return (",start);
  assert.ok(start>=marker.length&&end>start);
  const ctx=vm.createContext({selectedAppointment:row},{codeGeneration:{strings:false,wasm:false}});
  vm.runInContext(stripTypeScriptTypes(source.slice(start,end)+"\nglobalThis.result={dp,rem};",{mode:"strip"}),ctx,{timeout:1000});
  result.deposit="₱"+ctx.result.dp.toFixed(2);result.balance=ctx.result.rem>0?"₱"+ctx.result.rem.toFixed(2):"Not shown";result.neutral=!(/text-green-|bg-green-/.test(panel));
 }
 return result;
}
const pending={price:200,total_amount:200,down_payment:100,remaining_amount:100,paymentStatus:"pending",payment_status:"pending",downPaymentPaid:true};
test("pending contractual amount is not green/received (old red witness)",()=>{
 const x=view(pending);assert.equal(x.deposit,"₱100.00");assert.equal(x.balance,"₱100.00");assert.equal(x.neutral,true);assert.equal(x.status,"Pending (recorded)");
});
test("paid flag alone cannot fabricate half-price down payment or balance (old red witness)",()=>{
 const x=view({price:200,total_amount:200,downPaymentPaid:true,paymentStatus:"pending"});assert.equal(x.deposit,"Not recorded");assert.equal(x.balance,"Not recorded");assert.equal(x.status,"Not recorded");
});
test("explicit zero deposit is recorded zero, never fallback or inferred balance (old red witness)",()=>{
 const x=view({...pending,down_payment:0,remaining_amount:undefined});assert.equal(x.deposit,"₱0.00");assert.equal(x.balance,"Not recorded");
});
test("raw requested amount is displayed independently of derived paid flag",()=>{
 const x=view({...pending,downPaymentPaid:false});assert.equal(x.deposit,"₱100.00");assert.equal(x.balance,"₱100.00");assert.equal(x.neutral,true);
});
test("explicit recorded paid/verified/partial/refunded/rejected status remains visible without settlement claim",()=>{
 for(const [raw,ui,label] of [["paid","verified","Paid"],["verified","verified","Verified"],["partial","pending","Partial"],["refunded","rejected","Refunded"],["rejected","rejected","Rejected"],["pending","pending","Pending"]]){
  const x=view({...pending,payment_status:raw,paymentStatus:ui});assert.equal(x.status,label+" (recorded)");assert.equal(x.neutral,true);assert.equal(x.deposit,"₱100.00");
 }
 assert.equal(view({...pending,payment_status:"paid",paymentStatus:undefined}).status,"Paid (recorded)");
 assert.equal(view({...pending,payment_status:"paid",paymentStatus:"paid"}).status,"Paid (recorded)");
});
test("missing source status never relies on App-derived default or other UI status",()=>{
 for(const ui of ["pending","verified","rejected"]){const x=view({...pending,payment_status:undefined,paymentStatus:ui});assert.equal(x.status,"Not recorded");assert.equal(x.neutral,true);}
 assert.equal(view({...pending,payment_status:null}).status,"Not recorded");
});
test("unknown or conflicting explicit status is reported honestly",()=>{
 for(const status of ["","PAID","unknown",42,{}])assert.equal(view({...pending,payment_status:status}).status,"Unrecognized status");
 for(const [raw,ui] of [["paid","rejected"],["partial","verified"],["refunded","pending"],["verified","pending"],["pending","verified"],["paid",null]])assert.equal(view({...pending,payment_status:raw,paymentStatus:ui}).status,"Inconsistent status");
});
test("invalid or non-cent amounts are not formatted as payment or fallback",()=>{
 for(const value of [undefined,null,-1,NaN,Infinity,"100",true,{},1.234,Number.MAX_SAFE_INTEGER]){
  const x=view({...pending,total_amount:value,down_payment:value,remaining_amount:value});assert.deepEqual([x.total,x.deposit,x.balance],["Not recorded","Not recorded","Not recorded"]);
 }
});
test("recorded valid fractional/zero amount remains exact and distinct from missing",()=>{
 const x=view({...pending,total_amount:120.01,down_payment:60.01,remaining_amount:60});assert.deepEqual([x.total,x.deposit,x.balance],["₱120.01","₱60.01","₱60.00"]);
 const y=view({...pending,total_amount:0,down_payment:0,remaining_amount:0});assert.deepEqual([y.total,y.deposit,y.balance],["₱0.00","₱0.00","₱0.00"]);
});
test("recorded scheduled balance stays exact rather than computed from total minus deposit",()=>{
 const x=view({...pending,total_amount:200,down_payment:25,remaining_amount:45,remainingBalance:175});assert.deepEqual([x.total,x.deposit,x.balance],["₱200.00","₱25.00","₱45.00"]);
 assert.equal(view({...pending,remaining_amount:undefined,remainingBalance:100}).balance,"Not recorded");
 assert.equal(view({...pending,total_amount:undefined,price:200}).total,"Not recorded");
});
test("proof presence/verification metadata and paid predicate do not manufacture amount or status",()=>{
 const x=view({price:200,downPaymentPaid:true,paymentProof:"fictional-proof-reference",paymentVerifiedAt:"fictional-time",paymentVerifiedBy:"fictional-actor",paymentStatus:"verified"});assert.deepEqual([x.total,x.deposit,x.balance,x.status],["Not recorded","Not recorded","Not recorded","Not recorded"]);
});
test("null selection safe and immutable input",()=>{
 assert.deepEqual(view(null),{total:"Not recorded",deposit:"Not recorded",balance:"Not recorded",status:"Not recorded",neutral:true});
 const row=Object.freeze({...pending});view(row);assert.deepEqual(row,pending);
});
test("actual panel uses recorded labels and neutral style; existing proof, click and close preserved",()=>{
 assert.match(panel,/Requested deposit \(recorded\)/);assert.match(panel,/Scheduled balance \(recorded\)/);assert.match(panel,/Payment status \(recorded\)/);
 assert.match(panel,/not confirmation of funds received, refunded, or settled/);assert.doesNotMatch(panel,/downPaymentPaid|remainingBalance|price\s*\*\s*0\.5|text-green-|bg-green-|Remaining Balance/);
 assert.match(source,/const paymentReadout = calendarPaymentReadout\(selectedAppointment\);/);
 for(const name of ["total","deposit","balance","status"])assert.ok(panel.includes("{paymentReadout."+name+"}"));
 assert.match(source,/onEventClick=\{\(apt\) => \{\s*setSelectedAppointment\(apt\);\s*setIsDetailsOpen\(true\);\s*\}\}/);
 assert.match(source,/selectedAppointment\.paymentProof &&/);assert.match(source,/src=\{selectedAppointment\.paymentProof\}/);
 assert.match(source,/onClick=\{\(\) => setIsDetailsOpen\(false\)\}/);
 assert.doesNotMatch(source,/\bAPI\.|fetch\(|\bpayments\.(create|update|delete)\b/);
});
