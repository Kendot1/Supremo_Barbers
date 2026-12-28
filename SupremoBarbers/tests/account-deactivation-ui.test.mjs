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


