import test from "node:test";
import assert from "node:assert/strict";
import {
  hasMinimumNotice,
  isActiveAppointmentStatus,
  isWithinBusinessDay,
  isSunday,
  isValidAppointmentStatusTransition,
  isAppointmentTimeAvailable,
  parseTimeToMinutes,
  parseDateOnly,
  validateAppointmentDateTime,
  timeRangesOverlap,
} from "../src/utils/appointmentRules.ts";
import { convertToCSV } from "../src/utils/exportUtils.ts";

const now = new Date(2026, 9, 14);

test("parseDateOnly rejects impossible dates and supports years below 100", () => {
  assert.equal(parseDateOnly("2026-02-30"), null);
  const yearOneInput = new Date(0);
  yearOneInput.setFullYear(1, 0, 7);
  const originalYearOneTime = yearOneInput.getTime();
  const yearOneDate = parseDateOnly(yearOneInput);
  assert.equal(yearOneDate?.getFullYear(), 1);
  assert.equal(yearOneDate?.getMonth(), 0);
  assert.equal(yearOneDate?.getDate(), 7);
  assert.equal(yearOneDate?.getHours(), 0);
  assert.equal(yearOneInput.getTime(), originalYearOneTime);
  assert.equal(isSunday("0001-01-07"), true);
  assert.equal(isWithinBusinessDay("0001-01-07"), false);
  const yearNinetyNineInput = new Date(0);
  yearNinetyNineInput.setFullYear(99, 0, 7);
  const yearNinetyNineDate = parseDateOnly(yearNinetyNineInput);
  assert.equal(yearNinetyNineDate?.getFullYear(), 99);
  assert.equal(yearNinetyNineDate?.getMonth(), 0);
  assert.equal(yearNinetyNineDate?.getDate(), 7);
  assert.equal(yearNinetyNineDate?.getHours(), 0);
  assert.equal(parseDateOnly("0000-02-29")?.getFullYear(), 0);
  assert.equal(parseDateOnly("0099-02-29"), null);
  assert.equal(parseDateOnly("0100-02-28")?.getFullYear(), 100);
  assert.equal(parseDateOnly("0100-02-28")?.getDate(), 28);
  assert.equal(validateAppointmentDateTime("2026-10-14", "17:00", new Date("2026-10-14T10:00:00.000Z")), "Appointments must be booked for a future time in Asia/Manila");
  assert.equal(validateAppointmentDateTime("2026-10-14", "19:00", new Date("2026-10-14T10:00:00.000Z")), null);
  assert.equal(validateAppointmentDateTime("2026-02-30", "19:00", new Date("2026-02-01T00:00:00.000Z")), "A valid appointment date is required");
  assert.equal(validateAppointmentDateTime("2026-10-18", "19:00", new Date("2026-10-14T10:00:00.000Z")), "Appointments are not available on Sundays");
});

test("appointment time parsing supports 24-hour and meridiem formats", () => {
  assert.equal(parseTimeToMinutes("09:30"), 570);
  assert.equal(parseTimeToMinutes("9:30 PM"), 1290);
  assert.equal(parseTimeToMinutes("12:00 AM"), 0);
  assert.equal(parseTimeToMinutes("25:00"), null);
});

test("active appointment statuses participate in availability checks", () => {
  assert.equal(isActiveAppointmentStatus("pending"), true);
  assert.equal(isActiveAppointmentStatus("verified"), true);
  assert.equal(isActiveAppointmentStatus("completed"), false);
  assert.equal(isActiveAppointmentStatus("cancelled"), false);
});

test("overlapping service durations are rejected while adjacent slots remain valid", () => {
  assert.equal(timeRangesOverlap("10:00", 60, "10:30", 30), true);
  assert.equal(timeRangesOverlap("10:00", 30, "10:30", 30), false);
});

test("customer cancellation and rescheduling retain the two-day notice rule", () => {
  assert.equal(hasMinimumNotice("2026-10-16", 2, now), true);
  assert.equal(hasMinimumNotice("2026-10-15", 2, now), false);
});

test("same-day slots at or before branch-local time are unavailable", () => {
  const now = new Date("2026-10-14T10:00:00.000Z");
  assert.equal(isAppointmentTimeAvailable("2026-10-14", "17:00", "Asia/Manila", now), false);
  assert.equal(isAppointmentTimeAvailable("2026-10-14", "18:00", "Asia/Manila", now), false);
  assert.equal(isAppointmentTimeAvailable("2026-10-14", "19:00", "Asia/Manila", now), true);
  assert.equal(isAppointmentTimeAvailable("2026-10-15", "09:00", "Asia/Manila", now), true);
});

test("elapsed-slot comparison uses the parsed date when input has surrounding whitespace", () => {
  const now = new Date("2026-10-14T10:00:00.000Z");
  assert.equal(isAppointmentTimeAvailable("2026-10-14 ", "17:00", "Asia/Manila", now), false);
  assert.equal(isAppointmentTimeAvailable(" 2026-10-15 ", "09:00", "Asia/Manila", now), true);
});

test("invalid branch timezone or clock fails closed for booking slots", () => {
  assert.equal(isAppointmentTimeAvailable("2026-10-14", "19:00", "Not/AZone", new Date()), false);
  assert.equal(isAppointmentTimeAvailable("2026-10-14", "19:00", "Asia/Manila", new Date("invalid")), false);
});

test("slot date comparison uses branch-local midnight boundary", () => {
  const beforeManilaMidnight = new Date("2026-10-14T15:59:00.000Z");
  assert.equal(isAppointmentTimeAvailable("2026-10-14", "23:59", "Asia/Manila", beforeManilaMidnight), false);
  assert.equal(isAppointmentTimeAvailable("2026-10-15", "00:01", "Asia/Manila", beforeManilaMidnight), true);
  const afterManilaMidnight = new Date("2026-10-14T16:01:00.000Z");
  assert.equal(isAppointmentTimeAvailable("2026-10-14", "23:59", "Asia/Manila", afterManilaMidnight), false);
});

test("CSV export escapes formula-like values and quotes fields", () => {
  const csv = convertToCSV([
    { Name: "=1+1", Note: "safe, value" },
    { Name: "  @SUM(A1:A2)", Note: "line1\nline2" },
    { Name: "\n=1+1", Note: "control prefix" },
    { Name: "\u00a0=1+1", Note: "unicode space" },
    { Name: "safe\n=1+1", Note: "embedded formula" },
    { Name: "safe\u0085=1+1", Note: "next-line separator" },
    { Name: "safe\u2028=1+1", Note: "line separator" },
    { Name: "safe\u2029=1+1", Note: "paragraph separator" },
    { Name: "safe\u200b=1+1", Note: "zero-width space" },
    { Name: "-42", Note: null },
    { Name: -42, Note: null },
  ], ["Name", "Note"]);
  assert.equal(csv, '"Name","Note"\n"\'=1+1","safe, value"\n"\'  @SUM(A1:A2)","line1\nline2"\n"\'\n=1+1","control prefix"\n"\'\u00a0=1+1","unicode space"\n"\'safe\n=1+1","embedded formula"\n"\'safe\u0085=1+1","next-line separator"\n"\'safe\u2028=1+1","line separator"\n"\'safe\u2029=1+1","paragraph separator"\n"\'safe\u200b=1+1","zero-width space"\n"\'-42",""\n"\'-42",""');
  assert.equal(convertToCSV([], ["Name"]), "");
  assert.equal(convertToCSV([{ "=HEADER()": "value" }], ["=HEADER()"]), '"\'=HEADER()"\n"value"');
});

test("status transitions reject reopening terminal appointments", () => {
  assert.equal(isValidAppointmentStatusTransition("pending", "confirmed"), true);
  assert.equal(isValidAppointmentStatusTransition("confirmed", "completed"), true);
  assert.equal(isValidAppointmentStatusTransition("completed", "confirmed"), false);
  assert.equal(isValidAppointmentStatusTransition("cancelled", "pending"), false);
});
