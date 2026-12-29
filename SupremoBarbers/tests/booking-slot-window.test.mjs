import test from "node:test";
import assert from "node:assert/strict";
import { bookingCivilDate, bookingStartError, findNextManilaBookingSlot, isFutureManilaSlot, isWithinManilaBookingDateRange, manilaBookingDateBounds } from "../src/utils/bookingSlotWindow.ts";
import { parseDateOnly } from "../src/utils/appointmentRules.ts";
const day = value => parseDateOnly(value);
const now = new Date("2026-10-14T10:00:00.000Z");
const times = ["09:00 AM", "06:00 PM", "06:30 PM", "07:00 PM"];
test("elapsed/equal starts unavailable, later start and tomorrow eligible", () => {
  assert.equal(isFutureManilaSlot(day("2026-10-14"), "17:59", now), false);
  assert.notEqual(bookingStartError(day("2026-10-14"), "18:00", now), null);
  assert.equal(bookingStartError(day("2026-10-14"), "18:01", now), null);
  assert.equal(bookingStartError(day("2026-10-15"), "09:00", now), null);
  assert.notEqual(bookingStartError(day("2026-10-14"), "25:00", now), null);
});
test("old suggestion picked elapsed slot; new helper selects first future unoccupied", () => {
  const occupied = (_date,time) => time === "06:30 PM";
  assert.equal(times.find(time => !occupied("2026-10-14",time)), "09:00 AM");
  const result = findNextManilaBookingSlot(times, now, occupied);
  assert.equal(bookingCivilDate(result?.date),"2026-10-14");
  assert.equal(result?.time,"07:00 PM");
});
test("after closing, tomorrow or null; never fabricate a slot", () => {
  const late=new Date("2026-10-14T11:00:00.000Z");
  const result=findNextManilaBookingSlot(times,late,()=>false);
  assert.equal(bookingCivilDate(result?.date),"2026-10-15");
  assert.equal(result?.time,"09:00 AM");
  assert.equal(findNextManilaBookingSlot(times,late,()=>true),null);
  assert.equal(findNextManilaBookingSlot([],late,()=>false),null);
});
test("Manila midnight and inclusive horizon independent of browser zone", () => {
  const before=new Date("2026-10-14T15:59:59.900Z"),after=new Date("2026-10-14T16:00:00.000Z");
  assert.equal(bookingCivilDate(manilaBookingDateBounds(before)?.today),"2026-10-14");
  assert.equal(bookingCivilDate(manilaBookingDateBounds(after)?.today),"2026-10-15");
  assert.equal(isWithinManilaBookingDateRange(day("2026-10-14"),after),false);
  assert.equal(isWithinManilaBookingDateRange(day("2026-11-14"),after),true);
  assert.equal(isWithinManilaBookingDateRange(day("2026-11-15"),after),false);
  assert.notEqual(bookingStartError(day("2026-10-15"),"00:00",after),null);
  assert.equal(bookingStartError(day("2026-10-15"),"00:01",after),null);
});
test("stale selection fails fresh submission check at boundary", () => {
  const selected=day("2026-10-14"),before=new Date("2026-10-14T09:59:59Z");
  assert.equal(bookingStartError(selected,"18:00",before),null);
  assert.notEqual(bookingStartError(selected,"18:00",now),null);
});
test("Sunday and invalid/missing date/time/clock fail closed", () => {
  assert.notEqual(bookingStartError(day("2026-10-18"),"09:00",now),null);
  assert.notEqual(bookingStartError(undefined,"09:00",now),null);
  assert.notEqual(bookingStartError(day("2026-10-15"),"",now),null);
  assert.notEqual(bookingStartError(day("2026-10-15"),"09:00",new Date(NaN)),null);
  assert.equal(findNextManilaBookingSlot(times,new Date(NaN),()=>false),null);
});

// Exact mounted-flow handlers tested with stubbed state, clock and providers.
// This does not import React, render JSX, or exercise actual network/payment/files.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { isActiveAppointmentStatus } from "../src/utils/appointmentRules.ts";

const bookingFlowSource = readFileSync(new URL("../src/features/booking/BookingFlow.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const startMarker = "  // BEGIN MOUNTED PAYMENT RECOVERY HANDLERS\n";
const endMarker = "  // END MOUNTED PAYMENT RECOVERY HANDLERS\n";
assert.equal(bookingFlowSource.split(startMarker).length, 2);
assert.equal(bookingFlowSource.split(endMarker).length, 2);
let handlerSource = bookingFlowSource.split(startMarker)[1].split(endMarker)[0];
for (const [typed, js] of [
  ["const paymentAttemptProblem = (now: Date) =>", "const paymentAttemptProblem = (now) =>"],
  ["const ensureFreshBookingStart = (): boolean =>", "const ensureFreshBookingStart = () =>"],
  ["const newAppointment: any =", "const newAppointment ="]
]) {
  assert.equal(handlerSource.split(typed).length, 2);
  handlerSource = handlerSource.replace(typed, js);
}
function fixture() {
  let clock = Date.parse("2026-10-14T09:59:59Z");
  const calls = { upload: 0, appointment: 0, payment: 0, complete: 0, qrOpen: 0, clearProof: 0, errors: [] };
  const state = {
    appointmentClock: clock, selectedDate: day("2026-10-14"), selectedTime: "18:00",
    selectedBarber: { id: "fictional-barber", name: "Fictional Barber" },
    selectedServices: [{ id: "fictional-service-1", name: "Fictional cut", price: 200, duration: 30 }],
    selectedService: null, appointments: [], user: { id: "fictional-user", name: "Fictional User" },
    uploadedProof: null, uploadedProofUrl: null, pendingProofFile: null,
    showConfirmDialog: false, showQRPayment: false, showFinalConfirmation: false,
    paymentRecovery: null, staleSelectionNotice: null, step: 3,
    isUploadingProof: false, isSubmittingBooking: false,
    paymentAttemptRef: { current: null }, paymentRecoveryRef: { current: null },
    attemptSequenceRef: { current: 0 }, bookingWritesStartedRef: { current: false },
    bookingSubmissionActiveRef: { current: false },
  };
  const ctx = { ...state, bookingCivilDate, bookingStartError, parseDateOnly, isActiveAppointmentStatus,
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : [clock])); } static now() { return clock; } },
    FormData: class { append() {} },
    toast: { error: value => calls.errors.push(String(value)), success() {} },
    console: { error() {} },
    useEffect: callback => { ctx.effect = callback; },
    timeToMinutes: value => { const [h,m] = value.split(":").map(Number); return h * 60 + m; },
    minutesToTime: value => String(Math.floor(value / 60)).padStart(2,"0") + ":" + String(value % 60).padStart(2,"0"),
    onAddAppointment: async apt => { calls.appointment++; return { ...apt, id: "fictional-appointment" }; },
    onBookingComplete: () => { calls.complete++; },
    API: { uploadImage: async () => { calls.upload++; return { url: "fictional://proof" }; },
      payments: { create: async payload => { calls.payment++; return { ...payload, id: "fictional-payment-"+calls.payment }; } } },
  };
  const setters = ["SelectedDate","SelectedTime","SelectedBarber","SelectedServices","SelectedService",
    "UploadedProof","UploadedProofUrl","PendingProofFile","ShowConfirmDialog","ShowQRPayment","ShowFinalConfirmation",
    "PaymentRecovery","StaleSelectionNotice","Step","IsUploadingProof","IsSubmittingBooking"];
  for (const name of setters) ctx["set"+name] = value => {
    const key = name[0].toLowerCase() + name.slice(1);
    if (key === "showQRPayment" && value) calls.qrOpen++;
    if (["uploadedProof","uploadedProofUrl","pendingProofFile"].includes(key) && value === null && ctx[key] !== null) calls.clearProof++;
    ctx[key] = value;
  };
  vm.createContext(ctx, { codeGeneration: { strings: false, wasm: false } });
  vm.runInContext(handlerSource + "\nObject.assign(globalThis,{handlers:{handleContinueToPayment,handleProceedToPayment,handleLeavePaymentReview,handleCancelPayment,handlePaymentClockChange,handleConfirmBooking,handleRemoveProof,ensureFreshBookingStart,returnToAvailableTimes}});", ctx, { timeout: 1000 });
  const moveClock = value => { clock = Date.parse(value); ctx.appointmentClock = clock; };
  return { ctx, calls, h: ctx.handlers, moveClock };
}
const selectedProof = f => { f.ctx.pendingProofFile = { fictional: "proof-file" }; f.ctx.uploadedProof = "fictional-proof-preview"; };
const noWrites = f => { assert.equal(f.calls.appointment, 0); assert.equal(f.calls.payment, 0); assert.equal(f.calls.complete, 0); };
test("exact pre-payment stale handler returns safely with no recovery or writes", () => {
  const f=fixture(); f.moveClock("2026-10-14T10:00:00Z"); f.h.handleContinueToPayment();
  assert.equal(f.ctx.step,3); assert.equal(f.ctx.selectedTime,""); assert.equal(f.ctx.paymentRecoveryRef.current,null);
  assert.match(f.ctx.staleSelectionNotice,/choose a future time/); assert.equal(f.calls.qrOpen,0);
  assert.equal(f.calls.upload,0); noWrites(f);
});
test("exact Step 4 QR exposure and minute effect preserve original local attempt", () => {
  const f=fixture(); f.h.handleContinueToPayment(); assert.equal(f.ctx.step,4);
  const attempt=f.ctx.paymentAttemptRef.current; assert.equal(attempt.dateKey,"2026-10-14");assert.equal(attempt.time,"18:00");
  assert.equal(attempt.total,200); assert.equal(attempt.downPayment,100); assert.equal(attempt.attemptId,"local-attempt-1");
  f.moveClock("2026-10-14T10:00:00Z"); f.ctx.effect();
  assert.equal(f.ctx.paymentRecoveryRef.current.attempt,attempt);assert.equal(f.ctx.paymentRecoveryRef.current.bookingWritesStarted,false);
  assert.equal(f.ctx.selectedTime,"");assert.equal(f.calls.qrOpen,0);noWrites(f);
});
test("exact open QR then stale before upload latches recovery; stale cancel/remove cannot discard proof", async () => {
  const f=fixture(); f.h.handleContinueToPayment(); f.h.handleProceedToPayment(); selectedProof(f);
  const proof=f.ctx.pendingProofFile; const attempt=f.ctx.paymentAttemptRef.current;
  f.moveClock("2026-10-14T10:00:00Z"); await f.h.handleConfirmBooking();
  assert.equal(f.ctx.paymentRecoveryRef.current.attempt,attempt); assert.equal(f.ctx.showQRPayment,false);
  f.h.handleCancelPayment(); f.h.handleRemoveProof(); assert.equal(f.ctx.pendingProofFile,proof);
  assert.equal(f.ctx.uploadedProof,"fictional-proof-preview");assert.equal(f.calls.clearProof,0);
  assert.equal(f.calls.upload,0);noWrites(f);
});
test("exact awaited upload expiry preserves old proof context, later eligible slot cannot reopen QR or write", async () => {
  const f=fixture(); f.h.handleContinueToPayment(); f.h.handleProceedToPayment(); selectedProof(f);
  const original=f.ctx.paymentAttemptRef.current; const proof=f.ctx.pendingProofFile;
  f.ctx.API.uploadImage=async () => { f.calls.upload++;f.moveClock("2026-10-14T10:00:00Z");return {url:"fictional://original-proof"}; };
  await f.h.handleConfirmBooking();
  assert.equal(f.calls.upload,1);noWrites(f);assert.equal(f.ctx.paymentRecoveryRef.current.attempt,original);
  assert.equal(f.ctx.uploadedProofUrl,"fictional://original-proof");assert.equal(f.ctx.pendingProofFile,proof);
  // Simulate subsequent render/actions with new date/time/service and stale callback attempts.
  f.ctx.selectedTime="19:00";f.ctx.selectedServices=[{id:"fictional-service-2",name:"Other service",price:800,duration:60}];
  assert.equal(bookingStartError(f.ctx.selectedDate,f.ctx.selectedTime,new Date("2026-10-14T10:00:00Z")),null);
  f.h.handleContinueToPayment();f.h.handleProceedToPayment();await f.h.handleConfirmBooking();f.h.handleCancelPayment();f.h.handleRemoveProof();
  assert.equal(f.calls.qrOpen,1);assert.equal(f.calls.upload,1);noWrites(f);assert.equal(f.calls.clearProof,0);
  assert.equal(f.ctx.uploadedProofUrl,"fictional://original-proof");
  assert.equal(f.ctx.paymentRecoveryRef.current.attempt.services[0].id,"fictional-service-1");
  assert.equal(f.ctx.paymentRecoveryRef.current.attempt.total,200);assert.equal(f.ctx.paymentRecoveryRef.current.attempt.downPayment,100);
  assert.equal(f.ctx.paymentRecoveryRef.current.attempt.attemptId,"local-attempt-1");
});
test("exact valid cancel preserves proof; changed bound service or time enters recovery even before expiry", async () => {
  const f=fixture();f.h.handleContinueToPayment();f.h.handleProceedToPayment();selectedProof(f);
  const attempt=f.ctx.paymentAttemptRef.current; const proof=f.ctx.pendingProofFile; f.h.handleCancelPayment();
  f.h.handleLeavePaymentReview(); assert.equal(f.ctx.step,3);
  assert.equal(f.ctx.paymentRecoveryRef.current,null);assert.equal(f.ctx.pendingProofFile,proof);
  f.ctx.selectedServices=[{id:"different",name:"Different",price:900,duration:30}];
  f.h.handleProceedToPayment();await f.h.handleConfirmBooking();
  assert.equal(f.ctx.paymentRecoveryRef.current.attempt,attempt);assert.equal(f.calls.qrOpen,1);assert.equal(f.calls.upload,0);noWrites(f);
});
test("exact current positive path retains original flow and clears only completed attempt", async () => {
  const f=fixture();f.h.handleContinueToPayment();f.h.handleProceedToPayment();selectedProof(f);
  await f.h.handleConfirmBooking();
  assert.equal(f.calls.upload,1);assert.equal(f.calls.appointment,1);assert.equal(f.calls.payment,1);assert.equal(f.calls.complete,1);
  assert.equal(f.ctx.paymentAttemptRef.current,null);assert.equal(f.ctx.paymentRecoveryRef.current,null);
  assert.equal(f.ctx.bookingWritesStartedRef.current,false);assert.equal(f.ctx.bookingSubmissionActiveRef.current,false);
});
test("exact write-started error recovery does not claim booking absent; hold UI excludes ordinary QR", async () => {
  const f=fixture();f.h.handleContinueToPayment();f.h.handleProceedToPayment();selectedProof(f);
  f.ctx.onAddAppointment=async () => {f.calls.appointment++;throw Error("fictional uncertain result");};
  await f.h.handleConfirmBooking();
  assert.equal(f.ctx.paymentRecoveryRef.current.bookingWritesStarted,true);assert.equal(f.calls.payment,0);
  await f.h.handleConfirmBooking();assert.equal(f.calls.appointment,1);assert.equal(f.calls.upload,1);
  const ui=bookingFlowSource.split("  if (paymentRecovery) {")[1].split('  return (\n    <div className="space-y-6">')[0];
  assert.match(ui,/Booking creation status is not verified/);assert.match(ui,/Booking was not created for this attempt/);
  assert.match(ui,/Do not pay or upload proof again/);assert.match(ui,/contact the shop/);
  assert.match(ui,/recovery across reloads is not guaranteed/);assert.doesNotMatch(ui,/<AlertDialog|<img|handleConfirmBooking|handleProceedToPayment/);
});

// The stored proof/attempt must survive uncertainty; a partial record is not a
// completed booking. These use only fictional callbacks, no real payments.
for (const [label,respond] of [
  ["rejected", () => { throw Error("fictional rejected acknowledgement"); }],
  ["missing", () => null], ["empty ID",v=>({...v,id:""})],
  ["wrong appointment",v=>({...v,id:"fictional-payment",appointment_id:"fictional-other"})],
  ["wrong amount",v=>({...v,id:"fictional-payment",amount:v.amount+1})],
  ["wrong proof",v=>({...v,id:"fictional-payment",proof_url:"fictional-other-proof"})],
  ["wrong method",v=>({...v,id:"fictional-payment",payment_method:"other"})]
]) test("payment acknowledgement "+label+" retains proof and latches reconciliation",async()=>{
  const f=fixture();f.h.handleContinueToPayment();f.h.handleProceedToPayment();selectedProof(f);
  const proof=f.ctx.pendingProofFile,attempt=f.ctx.paymentAttemptRef.current;
  f.ctx.API.payments.create=async v=>{f.calls.payment++;return respond(v);};
  await f.h.handleConfirmBooking();const recover=f.ctx.paymentRecoveryRef.current;
  assert.equal(recover?.recordUnconfirmed,true);assert.equal(recover.bookingWritesStarted,true);assert.equal(recover.attempt,attempt);
  assert.equal(f.ctx.pendingProofFile,proof);await f.h.handleConfirmBooking();f.h.handleProceedToPayment();f.h.handleCancelPayment();f.h.handleRemoveProof();
  assert.equal(f.ctx.pendingProofFile,proof);assert.equal(f.calls.upload,1);assert.equal(f.calls.appointment,1);assert.equal(f.calls.payment,1);assert.equal(f.calls.complete,0);assert.equal(f.calls.qrOpen,1);
});
test("unidentified appointment acknowledgement never submits a payment",async()=>{
 const f=fixture();f.h.handleContinueToPayment();f.h.handleProceedToPayment();selectedProof(f);
 f.ctx.onAddAppointment=async()=>{f.calls.appointment++;return {};};await f.h.handleConfirmBooking();
 assert.equal(f.ctx.paymentRecoveryRef.current.recordUnconfirmed,true);assert.equal(f.calls.appointment,1);assert.equal(f.calls.payment,0);assert.equal(f.calls.complete,0);
});
test("unusable uploaded-proof reference stops before any appointment",async()=>{
 const f=fixture();f.h.handleContinueToPayment();f.h.handleProceedToPayment();selectedProof(f);
 f.ctx.API.uploadImage=async()=>{f.calls.upload++;return {url:" "};};await f.h.handleConfirmBooking();
 assert.equal(f.ctx.paymentRecoveryRef.current.recordUnconfirmed,true);assert.equal(f.ctx.paymentRecoveryRef.current.bookingWritesStarted,false);noWrites(f);
});

const twoServices = f => {
  f.ctx.selectedServices = [...f.ctx.selectedServices,
    {id:"fictional-service-2",name:"Fictional trim",price:80,duration:30}];
  f.h.handleContinueToPayment();f.h.handleProceedToPayment();selectedProof(f);
  f.ctx.onAddAppointment=async apt => ({...apt,id:"fictional-ap-"+(++f.calls.appointment)});
};
const waitAt = async fn => { for(let i=0;i<20&&!fn();i++)await Promise.resolve(); assert.ok(fn()); };
test("first pending record serializes multi-service writes and repeated clicks; rejection is a terminal held outcome",async()=>{
 const f=fixture();twoServices(f);const proof=f.ctx.pendingProofFile;let reject;
 f.ctx.API.payments.create=async()=>{f.calls.payment++;return new Promise((_,no)=>{reject=no;});};
 const p=f.h.handleConfirmBooking();await waitAt(()=>Boolean(reject));await f.h.handleConfirmBooking();
 f.h.handleProceedToPayment();assert.equal(f.calls.appointment,1);assert.equal(f.calls.payment,1);
 reject(Error("fictional uncertain record"));await p;await f.h.handleConfirmBooking();f.h.handleRemoveProof();
 assert.equal(f.ctx.paymentRecoveryRef.current.recordUnconfirmed,true);assert.equal(f.ctx.paymentRecoveryRef.current.attempt.total,280);
 assert.equal(f.ctx.pendingProofFile,proof);assert.equal(f.calls.appointment,1);assert.equal(f.calls.payment,1);assert.equal(f.calls.upload,1);assert.equal(f.calls.complete,0);
});
test("second service record rejects after first success: preserve the whole attempt instead of claiming either settlement or total failure",async()=>{
 const f=fixture();twoServices(f);const attempt=f.ctx.paymentAttemptRef.current,proof=f.ctx.pendingProofFile;const order=[];
 f.ctx.onAddAppointment=async apt=>{order.push("appointment:"+apt.service_id);return {...apt,id:"fictional-ap-"+(++f.calls.appointment)};};
 f.ctx.API.payments.create=async v=>{order.push("pay:"+v.appointment_id);if(++f.calls.payment===2)throw Error("fixture second reject");return {...v,id:"fictional-pay-1"};};
 await f.h.handleConfirmBooking();assert.deepEqual(order,["appointment:fictional-service-1","pay:fictional-ap-1","appointment:fictional-service-2","pay:fictional-ap-2"]);
 assert.equal(f.ctx.paymentRecoveryRef.current.attempt,attempt);assert.equal(attempt.downPayment,140);assert.equal(f.ctx.pendingProofFile,proof);assert.equal(f.calls.complete,0);
 await f.h.handleConfirmBooking();assert.equal(order.length,4);assert.equal(f.calls.upload,1);
});
test("a later service never starts if the slot expires while the first payment record is being acknowledged",async()=>{
 const f=fixture();twoServices(f);let finish,firstPayload;
 f.ctx.API.payments.create=async v=>{f.calls.payment++;firstPayload=v;return new Promise(resolve=>{finish=resolve;});};
 const p=f.h.handleConfirmBooking();await waitAt(()=>Boolean(finish));f.moveClock("2026-10-14T10:00:00Z");finish({...firstPayload,id:"fictional-pay-1"});await p;
 assert.equal(f.ctx.paymentRecoveryRef.current.bookingWritesStarted,true);assert.equal(f.calls.payment,1);assert.equal(f.calls.appointment,1);assert.equal(f.calls.complete,0);
});
test("reused appointment or payment ID in a two-service flow cannot lead to blanket success",async()=>{
 for(const reuse of ["appointment","payment"]){
  const f=fixture();twoServices(f);f.ctx.onAddAppointment=async apt=>{f.calls.appointment++;return {...apt,id:"fictional-ap-"+(reuse==="appointment"?1:f.calls.appointment)};};
  f.ctx.API.payments.create=async v=>{f.calls.payment++;return {...v,id:"fictional-pay-"+(reuse==="payment"?1:f.calls.payment)};};
  await f.h.handleConfirmBooking();assert.equal(f.ctx.paymentRecoveryRef.current.recordUnconfirmed,true);assert.equal(f.calls.complete,0);assert.equal(f.calls.upload,1);
  assert.equal(f.calls.payment,reuse==="appointment"?1:2);
 }
});

test("receipt mismatch for customer, barber, civil date, total, sub-cent amount, or nonpending status holds before payment",async()=>{
 for (const override of [
  {customer_id:"FX-OTHER"},{barber_id:"FX-OTHER"},{appointment_date:"2026-10-15"},
  {total_amount:200.01,down_payment:100},{down_payment:100.001},
  {remaining_amount:100.01},{status:"confirmed"},{payment_status:"verified"},
  {service_duration:31},{appointment_time:"18:00:01"}
 ]) {
  const f=fixture();f.h.handleContinueToPayment();f.h.handleProceedToPayment();selectedProof(f);
  const proof=f.ctx.pendingProofFile,attempt=f.ctx.paymentAttemptRef.current;
  f.ctx.onAddAppointment=async apt=>{f.calls.appointment++;return {...apt,id:"FX-AP",...override};};
  await f.h.handleConfirmBooking();assert.equal(f.ctx.paymentRecoveryRef.current?.attempt,attempt);
  assert.equal(f.ctx.pendingProofFile,proof);assert.equal(f.calls.payment,0);assert.equal(f.calls.complete,0);
 }
});
test("equivalent SQL zero-second time and local 12-hour form accept the selected minute",async()=>{
 for (const appointment_time of ["18:00:00","06:00 PM","6:00 PM"]) {
  const f=fixture();f.h.handleContinueToPayment();f.h.handleProceedToPayment();selectedProof(f);
  f.ctx.onAddAppointment=async apt=>{f.calls.appointment++;return {...apt,id:"FX-AP",appointment_time};};
  await f.h.handleConfirmBooking();assert.equal(f.calls.payment,1);assert.equal(f.calls.complete,1);
 }
});
test("frozen multi-service cents agree with server per-row rounding, not rounded batch",async()=>{
 const f=fixture();f.ctx.selectedServices=[{...f.ctx.selectedServices[0],price:120.01},{id:"FX-B",name:"Fictional B",price:20.01,duration:30}];
 f.h.handleContinueToPayment();f.h.handleProceedToPayment();selectedProof(f);
 const attempt=f.ctx.paymentAttemptRef.current;assert.equal(attempt.total,140.02);assert.equal(attempt.downPayment,70.02);
 const amounts=[],remainders=[];f.ctx.onAddAppointment=async apt=>{remainders.push(apt.remaining_amount);return {...apt,id:"FX-AP-"+(++f.calls.appointment)};};
 f.ctx.API.payments.create=async v=>{amounts.push(v.amount);return {...v,id:"FX-P-"+(++f.calls.payment)};};
 await f.h.handleConfirmBooking();assert.deepEqual(amounts,[60.01,10.01]);assert.deepEqual(remainders,[60,10]);assert.equal(f.calls.complete,1);
});
test("server binary-rounding edge is mirrored exactly; malformed or subcent catalog prices cannot expose QR",async()=>{
 const happy=fixture();happy.ctx.selectedServices[0].price=1.13;
 happy.h.handleContinueToPayment();happy.h.handleProceedToPayment();selectedProof(happy);
 assert.equal(happy.ctx.paymentAttemptRef.current.downPayment,0.56);
 await happy.h.handleConfirmBooking();assert.equal(happy.calls.complete,1);
 for(const price of [20.001,NaN,Infinity,-1,Number.MAX_SAFE_INTEGER]) {
  const f=fixture();f.ctx.selectedServices[0].price=price;f.h.handleContinueToPayment();f.h.handleProceedToPayment();
  assert.equal(f.calls.qrOpen,0);assert.equal(f.ctx.paymentAttemptRef.current,null);noWrites(f);
 }
});
test("identity or price change during an accepted appointment response cannot submit attached proof",async()=>{
 for (const change of [ctx=>{ctx.user={id:"FX-OTHER",name:"Other"};},ctx=>{ctx.selectedServices[0].price+=.01;}]) {
  const f=fixture();f.h.handleContinueToPayment();f.h.handleProceedToPayment();selectedProof(f);let resolve;
  const proof=f.ctx.pendingProofFile,attempt=f.ctx.paymentAttemptRef.current;
  f.ctx.onAddAppointment=apt=>{f.calls.appointment++;return new Promise(r=>resolve=()=>r({...apt,id:"FX-AP"}));};
  const job=f.h.handleConfirmBooking();await waitAt(()=>Boolean(resolve));change(f.ctx);resolve();await job;
  assert.equal(f.ctx.paymentRecoveryRef.current?.attempt,attempt);assert.equal(f.ctx.pendingProofFile,proof);
  assert.equal(f.calls.payment,0);assert.equal(f.calls.complete,0);
 }
});

test("hosted payment receipt date/time, when present, must bind to the submitted pair; malformed values hold the full attempt",async()=>{
 for(const changed of [
  {appointment_date:"2026-10-15"},{appointment_date:null},{appointment_date:undefined},
  {appointment_time:"18:30:00"},{appointment_time:"18:00:01"},{appointment_time:null},{appointment_time:undefined}
 ]) {
  const f=fixture();twoServices(f);const attempt=f.ctx.paymentAttemptRef.current,proof=f.ctx.pendingProofFile;
  f.ctx.API.payments.create=async payload=>{f.calls.payment++;return {...payload,id:"FX-P",...changed};};
  await f.h.handleConfirmBooking();assert.equal(f.ctx.paymentRecoveryRef.current?.attempt,attempt);
  assert.equal(f.ctx.pendingProofFile,proof);assert.equal(f.calls.appointment,1);assert.equal(f.calls.payment,1);
  assert.equal(f.calls.complete,0);await f.h.handleConfirmBooking();assert.equal(f.calls.appointment,1);
 }
});
test("local payment ack absent related date/time and equivalent explicit hosted minute each preserve a valid booking",async()=>{
 for(const extra of [{},{appointment_date:"2026-10-14"},{appointment_time:"18:00:00"},{appointment_date:"2026-10-14",appointment_time:"6:00 PM"}]){
  const f=fixture();f.h.handleContinueToPayment();f.h.handleProceedToPayment();selectedProof(f);
  f.ctx.API.payments.create=async payload=>({...payload,id:"FX-P-"+(++f.calls.payment),...extra});
  await f.h.handleConfirmBooking();assert.deepEqual([f.calls.appointment,f.calls.payment,f.calls.complete],[1,1,1]);
 }
});
test("zero price or a zero-priced service mixed into paid selections cannot reveal payment QR, write appointment or upload proof",async()=>{
 for(const prices of [[0],[0,200],[200,0]]){
  const f=fixture();f.ctx.selectedServices=prices.map((price,i)=>({id:"FX-S-"+i,name:"Fictional service "+i,price,duration:30}));
  f.h.handleContinueToPayment();f.h.handleProceedToPayment();assert.equal(f.ctx.paymentAttemptRef.current,null);
  assert.equal(f.ctx.step,3);assert.equal(f.ctx.showQRPayment,false);assert.equal(f.calls.qrOpen,0);
  await f.h.handleConfirmBooking();noWrites(f);assert.equal(f.calls.upload,0);
 }
});
test("small strictly positive paid amount remains valid according to current pinned deposit rounding",async()=>{
 const f=fixture();f.ctx.selectedServices[0].price=0.01;f.h.handleContinueToPayment();f.h.handleProceedToPayment();selectedProof(f);
 assert.equal(f.ctx.paymentAttemptRef.current.downPayment,0.01);
 await f.h.handleConfirmBooking();assert.deepEqual([f.calls.appointment,f.calls.payment,f.calls.complete],[1,1,1]);
});
