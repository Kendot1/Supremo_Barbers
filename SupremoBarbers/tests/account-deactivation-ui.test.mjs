import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const cases = [
  { path: "src/features/admin/UserManagement.tsx" },
  { path: "src/features/admin/CustomerModule.tsx" },
  { path: "src/features/admin/BarberModule.tsx" },
];

test("admin account screens do not invoke permanent deletion", async () => {
  for (const { path } of cases) {
    const source = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /handleDeleteUser|handleDeleteCustomer|handleDeleteBarber/, `${path}: hard-delete handler remains`);
    assert.doesNotMatch(source, /confirmDeleteUser|confirmDeleteCustomer|confirmDeleteBarber/, `${path}: hard-delete confirmation remains`);

    assert.doesNotMatch(source, /\bDelete\b|permanent deletion|confirmDelete/i, `${path}: destructive deletion UI remains`);
    if (path.endsWith("BarberModule.tsx")) {
      assert.doesNotMatch(source, /API\.barbers\.delete\s*\(/, "barber hard-delete");
    }
  }
});



const customerScreens = [
  "src/features/admin/CustomerModule.tsx",
  "src/features/admin/UserManagement.tsx",
];

test("admin customer account status is read-only, no lifecycle action or optimistic transition", async () => {
  for (const path of customerScreens) {
    const source = await readFile(new URL("../" + path, import.meta.url), "utf8");
    assert.match(source, /Account status is read-only here\./, path);
    assert.doesNotMatch(source, /API\.users\.(?:suspend|unsuspend|delete)\s*\(/, path);
    assert.doesNotMatch(source, /(?:handle|confirm)(?:SuspendCustomer|ToggleStatus)|Confirm Status Change|Confirm Account Suspension|Confirm Account Reactivation/, path);
    assert.doesNotMatch(source, /status:\s*customer\.status\s*===|isActive:\s*!u\.isActive/, path);
    assert.doesNotMatch(source, /account (?:has been )?(?:suspended|reactivated|deactivated)|(?:Suspend|Reactivate|Deactivate) this account/i, path);
  }
});

test("customer view, sorting, add/edit and read-only statuses remain", async () => {
  const c = await readFile(new URL("../" + customerScreens[0], import.meta.url), "utf8");
  const u = await readFile(new URL("../" + customerScreens[1], import.meta.url), "utf8");
  for (const [source, patterns] of [
    [c, [/customerSort/, /filterStatus/, /setViewingCustomer/, /handleEditCustomer/, /confirmEditCustomer/, /handleSaveEdit/, /handleAddCustomer/, /normalizeUserActiveStatus/]],
    [u, [/userSort/, /searchTerm/, /setViewingUser/, /handleAddUser/, /normalizeUserActiveStatus/, /currentUsers\.map/, /user\.role === 'customer'/]],
  ]) {
    for (const pattern of patterns) assert.match(source, pattern);
  }
  assert.match(c, /actionType="edit"/);
  assert.doesNotMatch(u, /PasswordConfirmationDialog|setPasswordConfirmation|>Actions<\/TableHead>/);
  assert.equal((u.match(/colSpan=\{4\}/g) || []).length, 2);
});

test("fictional customer edit rejection neither updates status nor reports success", async () => {
  const source = await readFile(new URL("../" + customerScreens[0], import.meta.url), "utf8");
  const match = source.match(/  const handleSaveEdit = async \(\) => \{[\s\S]*?\n  \};/);
  assert.ok(match, "exact existing edit handler missing");
  assert.doesNotMatch(match[0], /isActive\s*:|is_active\s*:|API\.users\.(?:suspend|unsuspend|delete)/);
  const { runInNewContext } = await import("node:vm");
  const stored = [
    { id: "FX-A", name: "FX-Original", email: "fx-a@example.invalid", contact: "FX-OLD", status: "inactive" },
    { id: "FX-B", name: "FX-Other", email: "fx-b@example.invalid", contact: "FX-B", status: "active" },
  ];
  const editing = { ...stored[0], name: "FX-Edited", contact: "FX-NEW" };
  let state = stored.map(r => ({ ...r }));
  const calls = [];
  const toast = { success: () => calls.push("SUCCESS"), error: () => calls.push("ERROR") };
  const context = {
    editingCustomer: editing, toast, setIsEditDialogOpen: () => {},
    setCustomers: change => { state = change(state); }, setEditingCustomer: () => {},
    API: { users: { update: async (id, payload) => {
      calls.push([id, JSON.parse(JSON.stringify(payload))]);
      throw new Error("FX-Profile self-only");
    } } },
    fetchCustomersSilently: () => { calls.push("REFETCH"); state = stored.map(r => ({ ...r })); },
    console: { error: () => {} },
  };
  const handler = runInNewContext(match[0] + "\nhandleSaveEdit", context,
    { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
  await handler();
  assert.deepEqual(calls, [
    ["FX-A", { name: "FX-Edited", email: "fx-a@example.invalid", phone: "FX-NEW" }],
    "ERROR", "REFETCH",
  ]);
  assert.deepEqual(state, stored);
});

test("fictional edit resolution keeps existing status and other row unchanged", async () => {
  const source = await readFile(new URL("../" + customerScreens[0], import.meta.url), "utf8");
  const match = source.match(/  const handleSaveEdit = async \(\) => \{[\s\S]*?\n  \};/);
  assert.ok(match);
  const { runInNewContext } = await import("node:vm");
  const before = [
    { id: "FX-A", name: "FX-Original", email: "fx-a@example.invalid", contact: "FX-OLD", status: "inactive" },
    { id: "FX-B", name: "FX-Other", email: "fx-b@example.invalid", contact: "FX-B", status: "active" },
  ];
  let state = before.map(r => ({ ...r }));
  const calls = [];
  const context = {
    editingCustomer: { ...before[0], name: "FX-Edited", contact: "FX-NEW" },
    toast: { success: () => calls.push("SUCCESS"), error: () => calls.push("ERROR") },
    setIsEditDialogOpen: () => {}, setCustomers: change => { state = change(state); },
    setEditingCustomer: () => {}, fetchCustomersSilently: () => calls.push("REFETCH"),
    API: { users: { update: async (id, payload) => { calls.push([id, JSON.parse(JSON.stringify(payload))]); return {}; } } },
    console: { error: () => {} },
  };
  const handler = runInNewContext(match[0] + "\nhandleSaveEdit", context,
    { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
  await handler();
  assert.deepEqual(calls, [
    ["FX-A", { name: "FX-Edited", email: "fx-a@example.invalid", phone: "FX-NEW" }],
    "SUCCESS", "REFETCH",
  ]);
  assert.equal(state[0].status, "inactive");
  assert.deepEqual(JSON.parse(JSON.stringify(state[1])), before[1]);
});
