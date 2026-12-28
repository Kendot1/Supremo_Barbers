import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { normalizeUserActiveStatus } from "../src/utils/userActiveStatus.ts";

test("inactive database flag takes effect when API exposes camel-case value", () => {
  assert.equal(normalizeUserActiveStatus({ isActive: false }), false);
});

test("inactive database flag takes effect when API exposes snake-case value", () => {
  assert.equal(normalizeUserActiveStatus({ is_active: false }), false);
});

test("explicit false remains inactive when both API shapes are present", () => {
  assert.equal(normalizeUserActiveStatus({ isActive: false, is_active: true }), false);
});

test("inactive snake-case status cannot be overridden by an active camel-case value", () => {
  assert.equal(normalizeUserActiveStatus({ isActive: true, is_active: false }), false);
});

test("local suspend and unsuspend update both aliases", async () => {
  const source = await readFile(new URL("../src/services/api.service.ts", import.meta.url), "utf8");
  const localBackendSwitch = source.match(/const USE_LOCAL_BACKEND = (.*);/)?.[1];
  assert.match(localBackendSwitch || "", /VITE_USE_LOCAL_BACKEND/);
  assert.match(source, /LocalBackend\.users\.update\(id,\s*\{\s*isActive:\s*false,\s*is_active:\s*false\s*\}\)/);
  assert.match(source, /LocalBackend\.users\.update\(id,\s*\{\s*isActive:\s*true,\s*is_active:\s*true\s*\}\)/);
});

test("missing active status defaults to active for legacy profiles", () => {
  assert.equal(normalizeUserActiveStatus({}), true);
});
