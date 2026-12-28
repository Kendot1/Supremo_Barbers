import test from "node:test";
import assert from "node:assert/strict";
import {
  appointmentDateKey,
  appointmentDateLabel,
  appointmentStartMinute,
  appointmentTimeLabel,
  appointmentsOnManilaDay,
  manilaTodayKey,
  millisecondsToNextMinute,
  sortAppointmentsChronologically,
  upcomingManilaAppointments,
} from "../src/utils/appointmentSchedule.ts";
import { isAppointmentTimeAvailable } from "../src/utils/appointmentRules.ts";

// All records are fabricated; no app/providers/browser/credentials.
const day = "2030-01-02";
const previous = "2030-01-01";
const following = "2030-01-03";
const row = (id, time, extras = {}) => Object.freeze({ id, date: day, time, status: "confirmed", ...extras });
const ids = rows => rows.map(item => item.id);
const at = iso => new Date(iso);
const nine = at("2030-01-02T01:00:00.000Z"); // Manila 09:00

test("12h and 24h display times sort by numeric minute, not text", () => {
  const input = [row("afternoon","1:00 PM"),row("lunch","12:00 PM"),row("nine","9:00 AM"),row("midnight","12:00 AM"),row("late","17:30")];
  assert.deepEqual(ids(sortAppointmentsChronologically(input)),["midnight","nine","lunch","afternoon","late"]);
  assert.equal(appointmentStartMinute(row("x","9:30pm")),1290);
});

test("canonical civil dates and leap rules without a host timezone rollover", () => {
  for (const bad of ["2030-02-29","2030-04-31","2030-13-01","2030-00-02","2030-01-00","0000-01-01","2030-1-2","2030-01-02\n","2030-01-02T00:00:00Z"," 2030-01-02",20300102]) {
    assert.equal(appointmentDateKey({date:bad}),null, String(bad));
  }
  assert.equal(appointmentDateKey({date:"2032-02-29"}),"2032-02-29");
  assert.equal(appointmentDateKey({date:"2100-02-29"}),null);
  assert.equal(appointmentDateKey({date:"2400-02-29"}),"2400-02-29");
});

test("missing plain fields may use the corresponding verified database alias", () => {
  const item = row("db","",{date:"",appointment_date:day,appointment_time:"09:30"});
  assert.equal(appointmentDateKey(item),day);
  assert.equal(appointmentStartMinute(item),570);
  assert.equal(appointmentTimeLabel(item),"09:30");
  assert.equal(appointmentDateLabel(item),"Wed, Jan 2");
  assert.deepEqual(ids(upcomingManilaAppointments([item],nine)),["db"]);
});

test("equivalent time representations are recognized; disagreements are not guessed", () => {
  assert.equal(appointmentStartMinute({time:"9:30 AM",appointment_time:"09:30"}),570);
  assert.equal(appointmentStartMinute({time:"9:30 AM",appointment_time:"09:31"}),null);
  assert.equal(appointmentDateKey({date:day,appointment_date:following}),null);
  const invalid = [row("date-conflict","10:00",{appointment_date:following}),row("time-conflict","10:00",{appointment_time:"11:00"}),row("bad-date","10:00",{date:"yesterday",appointment_date:day}),row("bad-time","now",{appointment_time:"10:00"})];
  assert.deepEqual(upcomingManilaAppointments(invalid,nine),[]);
});

test("invalid or non-string times do not coerce, imply midnight or become next", () => {
  for (const bad of ["","25:00","12:60","0:30 PM","13:00 PM","9:5","09:00:00","unknown",0,false,{},null,undefined]) {
    const item = row("bad",bad);
    assert.equal(appointmentStartMinute(item),null);
    assert.equal(appointmentTimeLabel(item),"Time unverified");
    assert.deepEqual(upcomingManilaAppointments([item],nine),[]);
  }
});

test("sort is stable for simultaneous visits and leaves original inputs unchanged", () => {
  const original = Object.freeze([row("b","9:30 AM"),row("early","08:30"),row("a","09:30"),row("bad1",""),row("bad2","?")]);
  const snapshot = ids(original);
  const sorted = sortAppointmentsChronologically(original);
  assert.deepEqual(ids(sorted),["early","b","a","bad1","bad2"]);
  assert.deepEqual(ids(original),snapshot);
  assert.equal(sorted[1],original[0]);
  assert.notEqual(sorted,original);
});

test("invalid time is last within a valid date; invalid/conflicting dates globally last", () => {
  const mixed = [row("other-day","09:00",{date:following}),row("bad-date-first",""),row("late-today","1:00 PM"),row("today-unknown",""),row("date-invalid","01:00",{date:""}),row("early-today","9:30 AM"),row("previous","17:00",{date:previous}),row("date-conflict","5:00 AM",{appointment_date:following})];
  assert.deepEqual(ids(sortAppointmentsChronologically(mixed)),["previous","early-today","late-today","bad-date-first","today-unknown","other-day","date-invalid","date-conflict"]);
});

test("Manila date changes at 16:00 UTC, independently of browser timezone", () => {
  assert.equal(manilaTodayKey(at("2030-01-01T15:59:59.999Z")),previous);
  assert.equal(manilaTodayKey(at("2030-01-01T16:00:00.000Z")),day);
  assert.equal(manilaTodayKey(at("2030-01-02T15:59:59.999Z")),day);
  assert.equal(manilaTodayKey(at("2030-01-02T16:00:00.000Z")),following);
});

test("same minute is elapsed; next minute remains future until its boundary", () => {
  const items = [row("past","8:59 AM"),row("equal","09:00"),row("next","9:01 AM"),row("later","1:00 PM")];
  assert.deepEqual(ids(upcomingManilaAppointments(items,nine)),["next","later"]);
  assert.deepEqual(ids(upcomingManilaAppointments(items,at("2030-01-02T01:00:59.999Z"))),["next","later"]);
  assert.deepEqual(ids(upcomingManilaAppointments(items,at("2030-01-02T01:01:00.000Z"))),["later"]);
});

test("future selection spans dates, excludes elapsed/terminal/unknown statuses", () => {
  const items = [row("tomorrow","09:00",{date:following}),row("old","4:00 PM",{date:previous}),row("today","1:00 PM"),row("done","10:00",{status:"completed"}),row("cancelled","10:00",{status:"cancelled"}),row("rejected","10:00",{status:"rejected"}),row("unknown","10:00",{status:"reserved"}),row("null","10:00",{status:null})];
  assert.deepEqual(ids(upcomingManilaAppointments(items,nine)),["today","tomorrow"]);
});

test("every existing active status (including approved) remains eligible for next only in future", () => {
  const statuses = ["pending","approved","confirmed","verified","upcoming"];
  const items = statuses.map(status => row(status,"10:00",{status}));
  assert.deepEqual(ids(upcomingManilaAppointments(items,nine)),statuses);
  assert.deepEqual(upcomingManilaAppointments(items,at("2030-01-02T02:00:00Z")),[]);
});

test("today queue remains a full day, keeps elapsed/terminal and known-date malformed time", () => {
  const items = [row("other","08:00",{date:following}),row("past","8:30 AM"),row("done","09:30",{status:"completed"}),row("future","1:00 PM"),row("bad-time","?"),row("unknown-day","09:00",{date:""}),row("cancelled","10:00",{status:"cancelled"})];
  assert.deepEqual(ids(appointmentsOnManilaDay(items,nine)),["past","done","cancelled","future","bad-time"]);
  assert.deepEqual(ids(upcomingManilaAppointments(items,nine)),["future","other"]);
  assert.deepEqual(ids(appointmentsOnManilaDay(items,at("2030-01-02T16:00:00Z"))),["other"]);
});

test("sorting action queue is presentation-only and retains overdue/terminal/unknown rows given", () => {
  const items = [row("late","1:00 PM"),row("overdue","9:00",{date:previous}),row("missing","bad"),row("early","10:00"),row("finished","08:30",{status:"completed"})];
  assert.deepEqual(ids(sortAppointmentsChronologically(items)),["overdue","finished","early","late","missing"]);
});

test("invalid now fails closed with no today/next instead of guessing", () => {
  const bad = new Date(NaN);
  assert.equal(manilaTodayKey(bad),null);
  assert.deepEqual(appointmentsOnManilaDay([row("ok","09:00")],bad),[]);
  assert.deepEqual(upcomingManilaAppointments([row("ok","09:00")],bad),[]);
});

test("readable date/time labels do not fabricate conflicting or invalid values", () => {
  assert.equal(appointmentDateLabel(row("bad","10:00",{appointment_date:following})),"Date unverified");
  assert.equal(appointmentTimeLabel(row("bad","10:00",{appointment_time:"11:00"})),"Time unverified");
  assert.equal(appointmentDateLabel(row("x","09:00"),true),"Wednesday, January 2");
  assert.equal(appointmentTimeLabel(row("x","09:00 AM")),"09:00 AM");
});

test("clock wakes on exact next minute, not immediately or a drifted interval", () => {
  assert.equal(millisecondsToNextMinute(0),60000);
  assert.equal(millisecondsToNextMinute(59999),1);
  assert.equal(millisecondsToNextMinute(60000),60000);
  assert.equal(millisecondsToNextMinute(60001),59999);
  assert.equal(millisecondsToNextMinute(-1),1);
  assert.equal(millisecondsToNextMinute(NaN),60000);
});

test("future selection agrees with existing local canonical Manila guard on supported input", () => {
  const cases = [[previous,"17:30"],[day,"08:59"],[day,"09:00"],[day,"09:01"],[day,"1:00 PM"],[following,"00:00"]];
  for (const [date,time] of cases) {
    const item = row("x",time,{date});
    assert.equal(upcomingManilaAppointments([item],nine).length===1,isAppointmentTimeAvailable(date,time,"Asia/Manila",nine),date+" "+time);
  }
});
