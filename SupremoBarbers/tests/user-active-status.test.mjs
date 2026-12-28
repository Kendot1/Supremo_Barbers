import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { stripTypeScriptTypes } from "node:module";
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

test("suspend and unsuspend deny both client modes without mutation or side effects", { timeout: 5000 }, async () => {
  const source = (await readFile(new URL("../src/services/api.service.ts", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const localBackendSwitch = source.match(/const USE_LOCAL_BACKEND = (.*);/)?.[1];
  assert.match(localBackendSwitch || "", /VITE_USE_LOCAL_BACKEND/);

  // Read the real source but execute only the two bounded lifecycle methods
  // in a fictional VM. Importing the API module would initialize providers.
  const usersMarker = "\n  users: {\n";
  const barbersMarker = "\n  barbers: {\n";
  assert.equal(source.split(usersMarker).length, 2);
  assert.equal(source.split(barbersMarker).length, 2);
  assert.ok(source.indexOf(usersMarker) < source.indexOf(barbersMarker), "Expected API group ordering");
  const users = source.split(usersMarker)[1].split(barbersMarker)[0];
  const suspendMarker = "\n    suspend: async ";
  const unsuspendMarker = "\n    unsuspend: async ";
  const deleteMarker = "\n    delete: async ";
  for (const marker of [suspendMarker, unsuspendMarker, deleteMarker]) {
    assert.equal(users.split(marker).length, 2, `Unique lifecycle boundary: ${marker.trim()}`);
  }
  const start = users.indexOf(suspendMarker);
  const middle = users.indexOf(unsuspendMarker);
  const end = users.indexOf(deleteMarker);
  assert.ok(start >= 0 && start < middle && middle < end, "Expected lifecycle source boundaries");
  const extracted = users.slice(start, end);
  const js = stripTypeScriptTypes("globalThis.lifecycleMethods = ({" + extracted + "});", { mode: "strip" });

  const setup = `
    const effects = [];
    const deny = label => {
      effects.push(label);
      throw new Error("Unexpected fictional side effect: " + label);
    };
    const blockedObject = label => new Proxy(Object.create(null), {
      get() { return deny(label); },
      set() { return deny(label); },
      has() { return deny(label); },
      ownKeys() { return deny(label); },
      getOwnPropertyDescriptor() { return deny(label); },
      getPrototypeOf() { return deny(label); }
    });
    const LocalBackend = blockedObject("LocalBackend");
    const apiCache = blockedObject("apiCache");
    const apiCall = () => deny("apiCall");
    const cachedAPICall = () => deny("cachedAPICall");
    const supabase = blockedObject("supabase");
    const localStorage = blockedObject("localStorage");
    const sessionStorage = blockedObject("sessionStorage");
    const window = blockedObject("window");
    const document = blockedObject("document");
    const process = blockedObject("process");
    globalThis.fetch = () => deny("fetch");
    globalThis.XMLHttpRequest = function () { return deny("XMLHttpRequest"); };
    globalThis.WebSocket = function () { return deny("WebSocket"); };
    globalThis.poisonedId = blockedObject("argument inspection");
    globalThis.observedEffects = effects;
  `;

  // Both real branch values and false-/true-like values must deny. A poisoned
  // argument would reveal premature ID inspection/coercion before denial.
  const denial = "Account status changes are not available through profile updates. No changes were made.";
  for (const mode of [true, false, 1, 0, "local", "", null, undefined]) {
    for (const method of ["suspend", "unsuspend"]) {
      for (const arg of ['"FX-USER"', "poisonedId"]) {
        const context = vm.createContext({ USE_LOCAL_BACKEND: mode }, {
          codeGeneration: { strings: false, wasm: false },
        });
        vm.runInContext(setup + js, context, { timeout: 1000 });
        assert.deepEqual(Array.from(Object.keys(context.lifecycleMethods)).sort(), ["suspend", "unsuspend"]);
        const pending = vm.runInContext(`lifecycleMethods[${JSON.stringify(method)}](${arg})`, context, { timeout: 1000 });
        assert.equal(typeof pending?.then, "function", "Lifecycle contract remains asynchronous");
        await assert.rejects(pending, error => error?.message === denial);
        assert.deepEqual(Array.from(context.observedEffects), [], `${method} must deny before side effects`);
      }
    }
  }
});

test("missing active status defaults to active for legacy profiles", () => {
  assert.equal(normalizeUserActiveStatus({}), true);
});
