import test from "node:test";
import assert from "node:assert/strict";
import { resolveRegistrationRole } from "../supabase/functions/server/registrationRole.ts";

const resolve = (overrides = {}) => resolveRegistrationRole({
  requestedRole: undefined,
  authenticatedRole: undefined,
  ...overrides,
});

test("anonymous registration defaults to customer", () => {
  assert.equal(resolve(), "customer");
});
test("anonymous requested admin registration is denied", () => {
  assert.throws(() => resolve({ requestedRole: "admin" }), /admins or super-admins/);
});

test("staff cannot provision elevated roles", () => {
  assert.throws(() => resolve({ requestedRole: "admin", authenticatedRole: "staff" }), /admins or super-admins/);
});

test("registration resolver normalizes role aliases and rejects unsupported or super-admin targets", () => {
  assert.equal(resolve({ requestedRole: " customer " }), "customer");
  assert.equal(resolve({ requestedRole: "barber", authenticatedRole: "SUPER_ADMIN" }), "barber");
  assert.equal(resolve({ requestedRole: "admin", authenticatedRole: " ADMIN " }), "admin");
  assert.throws(() => resolve({ requestedRole: "root", authenticatedRole: "admin" }), /Unsupported account role/);
  assert.throws(() => resolve({ requestedRole: "super_admin", authenticatedRole: "admin" }), /cannot be created/);
});

test("authenticated admin may create an admin but not a super-admin through registration", () => {
  assert.equal(resolve({ requestedRole: "admin", authenticatedRole: "admin" }), "admin");
});
