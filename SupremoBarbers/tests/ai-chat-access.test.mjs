import test from "node:test";
import assert from "node:assert/strict";
import { resolveAiChatAccess } from "../supabase/functions/server/aiChatAccess.ts";

test("anonymous AI chat gets guest identity and no protected context", () => {
  assert.deepEqual(resolveAiChatAccess(null), {
    userId: null,
    userRole: "guest",
    allowPersonalContext: false,
    allowAdminContext: false,
  });
});

test("untrusted body identity cannot grant protected context", () => {
  assert.deepEqual(
    resolveAiChatAccess(null, { userId: "victim-id", userRole: "admin" }),
    {
      userId: null,
      userRole: "guest",
      allowPersonalContext: false,
      allowAdminContext: false,
    },
  );
});

test("a verified low-role identity cannot be upgraded by body claims", () => {
  assert.deepEqual(
    resolveAiChatAccess(
      { id: "customer-1", role: "customer" },
      { userId: "admin-1", userRole: "admin" },
    ),
    {
      userId: "customer-1",
      userRole: "customer",
      allowPersonalContext: true,
      allowAdminContext: false,
    },
  );
});

test("verified customer gets only personal context", () => {
  assert.deepEqual(resolveAiChatAccess({ id: "customer-1", role: "customer" }), {
    userId: "customer-1",
    userRole: "customer",
    allowPersonalContext: true,
    allowAdminContext: false,
  });
});

test("verified staff and super-admin roles do not receive unapproved admin context", () => {
  for (const role of ["staff", "super-admin", "super_admin"]) {
    const access = resolveAiChatAccess({ id: `${role}-1`, role });
    assert.equal(access.allowAdminContext, false);
    assert.equal(access.allowPersonalContext, false);
  }
});

test("verified admin gets admin context but not personal context", () => {
  assert.deepEqual(resolveAiChatAccess({ id: "admin-1", role: "admin" }), {
    userId: "admin-1",
    userRole: "admin",
    allowPersonalContext: false,
    allowAdminContext: true,
  });
});
