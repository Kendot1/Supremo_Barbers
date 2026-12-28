# Supremo Barbers SB-01–SB-16 engineering backlog

Status: source audit started; no requirement is release-verified. Branch: `feature/sb-01-15-audit-20261220`. This backlog records repository evidence only; no live Supabase project was accessed. Do not use the Fatimania database.

## Current evidence and backlog

| ID | Existing evidence | Current gap / next work | State |
|---|---|---|---|
| SB-01 | Edge Function uses shared Supabase tables; privileged reads and mutations in `supabase/functions/server/index.tsx`. Architecture docs say schema/RLS managed outside repo. | No branch schema or branch predicates established in tracked files. Define policy and inspect verified disposable Supremo schema before scoping implementation. | Blocked on schema/product policy |
| SB-02 | Signed-out landing/chatbot still routes bookings to login/registration; guest booking not implemented. Public AI-chat request-body spoof issue now addressed locally: identity derives from optional verified session, body claims are ignored, role-specific context is gated, and anonymous prompt data is limited. Added pure access tests. | Full suite 26/26 and build pass; independent security review pending; actual Edge route/browser tests not run. Keep separate from guest booking scope. | Security fix in review; guest flow gap remains |
| SB-03 | Supabase Auth token/password/OTP flows exist. | No owner-approved SSO provider or role/branch mapping. Do not select provider without approval. | Blocked on provider approval |
| SB-04 | Shared rule `isAppointmentTimeAvailable` now compares the requested slot to injected `now` in `Asia/Manila`, failing closed on bad timezones; UI disables elapsed slots and create/update API validation rejects them. | Branch-specific timezone remains unavailable because schema/config is absent. User approved `Asia/Manila` as interim policy. Controlled-clock unit tests cover earlier/same/later and future dates; live API/UI and deadline-expiry E2E remain unrun. | Implemented locally; partial acceptance |
| SB-05 | Roles include admin/staff/super-admin/barber/customer; broad privileged guard exists. | No explicit permission matrix/delegation model. Staff/admin privilege checks overlap; role changes are broadly permitted in user update. | Confirmed security gap |
- SB-06 route last touched after reviewer findings (role casing, Auth lookup, error returns, session checks). Full test suite 40/40 and build/diff-check passed after these changes, but no independent review has checked this exact revision yet. Registration tests remain helper-only.
- SB-07: no customer self-deactivation UI/API was found under customer features or API client, while PrivacyPolicy claims a Delete Account process. Admin UserManagement/CustomerModule/BarberModule hard-delete calls have been disabled locally; source regression covers all three. Customer accounts remain non-deactivatable by their owner. Backend DELETE endpoint remains. `CustomerModule` now uses camel/snake active-status normalization in both initial and silent refresh paths; helper's unit tests cover both payload keys. Implement a dedicated owner-only deactivation endpoint only after retention/reactivation and staff authority policy is approved; reconcile PrivacyPolicy after that decision.
| SB-08 | Frontend session/device revocation polling; backend validates tokens per request. | No agreed timeout or server-enforced admin inactivity/session lifetime. Cached session startup path exists. | Blocked on timeout policy |
| SB-09 | Staff payment approval updates payment/appointment and attempts `payment_verified` audit (`src/features/admin/PaymentVerification.tsx:429–493`). Server audit helper is fire-and-forget (`supabase/functions/server/index.tsx:113–159`). | Audit can fail without undoing approval; barber-visible own-action audit and idempotent repeated verification not verified. Guest booking can independently create payment records on a best-effort basis (`BookingFlow.tsx:728–743`). | Confirmed gap |
| SB-10 | Admin audit reads and audit creation endpoints exist. | Actor fields are caller-controlled; fire-and-forget writes; coverage of meaningful barber/admin actions not established. | Confirmed gap |
| SB-11 | Audit reads query stored records; active audit UI separates fetch failure from empty results and uses valid `error` filter value. Audit CSV omits email/IP/IDs and handles unavailable actor; independently reviewed. | Missing-entity rendering and historical deletion evidence still need targeted verification; no event fabrication. | Partial |
| SB-12 | Architecture docs list `public.users` and `services` separately (`docs/system-architecture.md:17,24–30`); runtime references `.from("users")` for auth profiles/customer identity and `.from("services")` for catalog. Supabase README confirms repository contains no migration files (`supabase/README.md:18–20`). | Runtime references are not schema definitions and cannot verify physical relationships, constraints, or the reported shared table. Need owner-approved schema snapshot from an exact verified disposable Supremo project before migration design; no remote project/schema accessed. | Blocked on schema evidence |
| SB-13 | Admin interfaces manage records; barber export now omits raw Barber ID. | Review remaining table/detail/export surfaces for unnecessary IDs; internal IDs stay in data/actions. | Partial |
| SB-14 | Services, customers, appointments, and barbers now have explicit sorting; customer ties preserve input order, barber ties use deterministic name/ID keys, and exports match display order. | Audit sorting and branch-scope-before-filter/sort guarantees remain incomplete/unverified. | Partial |
| SB-15 | Appointments, customers, services, barbers and active audit UI expose filtered CSV exports; barber export now omits raw IDs and broken columns. Formula-like values safely escaped (`exportUtils.ts`), independently approved. | PDF, selected columns, role/branch scope and date-range consistency remain unverified. | Partial; acceptance unverified |

## Policy and decisions required before dependent implementation

These are unresolved, not inferred:

1. Branch model: confirm branch entity and current schema; whether service assignments and barber schedules are branch-specific; exactly which role may aggregate branches. Policy default is branch isolation, but no schema topology change is authorized.
2. Guest booking: minimum fields/confirmation policy is set to name + phone + in-app confirmation, no account required; still define guest ownership/access, cancellation/reschedule behavior, duplicate/idempotency semantics, and abuse/rate controls.
3. SSO: none approved; defer provider integration. Keep guest booking independent.
4. Authorization: super admin only may deactivate staff; admins may invite branch-scoped admins but may not grant super-admin; still define complete matrix, delegation limits and reactivation policy.
5. Initial admin bootstrap is unresolved. The former first-public-registrant auto-admin path was removed. Owner decision and any approved bootstrap setup are still needed before a new installation can be administered; no replacement mechanism is implemented or verified.
6. Session: inactivity vs absolute timeout, duration, warning, and token/session revocation behavior remain unresolved.
7. Audit: canonical event catalog, which actions must fail if audit persistence fails, retention, actor/entity field rules, and append-only enforcement location.
8. Data migration: verified disposable Supremo DB/project ID and schema export, migration ownership, backup/rollback acceptance. No remote migration is authorized.
9. Reports: approved views, export columns, filters, PDF layout, date/timezone rules, and sensitive-field exclusions.

Approved interim scheduling policy: use `Asia/Manila` until branch timezone configuration exists; treat slot times equal to current branch-local minute as elapsed. This policy does not establish branch schema or release acceptance.

## Latest implementation checkpoint

- SB-04 server date validation now uses the same Asia/Manila helper as elapsed-time validation, replacing host-local date comparison.
- Existing-auth/no-profile recovery validates the Supabase password/session and compares `sessionData.user.id` to the known Auth user before profile insert; ID binding then verified. Independent review judged no apparent normal-behavior mismatch exploit; post-insert read-back remains a fallback check rather than the primary identity guard.
- Added clock-injected cases for same-day earlier/equal/later slots, future dates, Manila midnight boundaries, invalid timezone, and invalid clock.
- Independent review found that parsing Date inputs with years 0–99 used JavaScript’s 1900 offset. Date normalization now uses `setFullYear`; tests assert local year/month/day/midnight fields, input immutability, leap-day validity and rejection at years 0, 99 and 100. Independent reviewer reran focused suite 11/11; no blocker found (minor seconds/milliseconds assertion gap). Latest full suite 40/40, build 3385 modules and diff-check pass. Remaining `daysUntilAppointment` low-year issue is outside this parser fix.
- CSV export quotes/escapes every header and cell; guard neutralizes formula markers after Unicode whitespace, format characters and C0/C1 controls, including embedded separators. Review found U+0085/U+2028/U+2029/U+200B bypasses; guards/tests now cover those. Final independent review approved. Negative numeric values become text as safety tradeoff.
- Historical checkpoint: 14 passed, 0 failed, 0 skipped at this point in the work; superseded by the later 21-test run recorded below. Live API/browser tests remain not run.
- Next smallest work: verify actual synthetic booking API/UI behavior in an explicitly confirmed disposable Supremo environment. Do not point at Fatimania or any unverified project.

- SB-01 branch scope absent from `Appointment` type and `BookingReservationModule` filtering; repository `src` search finds no `branch_id`/`branchId` references. Do not invent branch IDs or change DB topology. Blocked pending approved branch model/policy and verified disposable Supremo backend.
- SB-04 server date validation uses Asia/Manila shared rule and injected-clock tests; low-year parsing fixed.
- SB-11 audit UI separates load failure from empty state, uses stored `error` status, resets paging; export omits IDs/email/IP. Missing-actor fallback reviewed.
- SB-13 barber/customer/revenue/booking admin exports and details omit internal IDs where reviewed; barber CSV and revenue/customer export changes independently reviewed. Appointment table customer is visible at all widths and status badge retained.
- SB-14 UserManagement customer sorting (A–Z, Z–A, newest joined) feeds paging and CSV; missing timestamps remain empty so newest-joined sorting places them after valid dates rather than promoting them to “now”. Name/date ties resolve by case-insensitive name, exact name, and ID. Direct UI regression test remains absent.
- Audit sort test coverage now includes the final original-index fallback for identical timestamp/ID/actor/action/entity fields; suite is 19/19.
- SB-10 audit sort helper adds actor/action/entity fallback after ID for collisions/missing IDs, preserving original index only as final tie; focused duplicate-ID regression added. Independent review pending.
- SB-14 booking time parser moved to module scope before comparator use; resolves possible TDZ noted in review. Tests/build pass.

- SB-15 service CSVs both omit IDs and align row/header order; ServiceManagement exports filtered rows (includes Category), ServicesModule sorted rows (includes Created/Updated At). Canonical schema remains unclear. UserManagement sort tie fallback (case-insensitive name, exact name, then ID) passed independent review. Direct UI regression test still absent.
- Historical checkpoint: `npm test`: 19 passed, 0 failed, 0 skipped; `npm run build`: passed (Vite 6.4.6, 3383 modules); `git diff --check`: passed. Superseded by the latest verification below.
- Typecheck/lint: not configured; local `tsc`/Deno unavailable. Browser E2E and API integration: not run, no confirmed disposable project.
- Reschedule conflict and one-reschedule checks remain read-before-write; robust cross-isolate protection requires DB atomicity. No migration or remote access without approved disposable project/schema.
- Pre-existing package-lock edit preserved; branch `feature/sb-01-15-audit-20261220`; no commit or remote write.

- `npm test`: 32 passed, 0 failed, 0 skipped.
- `npm run build`: PASS (Vite 6.4.6, 3385 modules).
- `git diff --check`: PASS.
- SB-07 local unsuspend and suspend updates now set both status aliases so stale opposite-case values cannot survive an in-browser merge; source-structural regression asserts both payloads. No localStorage-backed API execution or server/browser reactivation check.
- Latest full suite after status/reactivation and current registration edits: 40 passed, 0 failed, 0 skipped; build (Vite 6.4.6, 3385 modules) passed; `git diff --check` passed. Node emitted non-failing MODULE_TYPELESS_PACKAGE_JSON warnings for imported TypeScript helpers. Lint, real typecheck, browser/API integration, route-level auth tests remain not run.
- Not run/unconfigured: lint, typecheck, browser E2E, Edge API integration and actual deactivate-flow verification. No remote DB used.

Worktree branch `feature/sb-01-15-audit-20261220`; pre-existing `SupremoBarbers/package-lock.json` modification preserved. No remote services, schemas, users, payments, or production state touched.

## Independent QA review follow-up

- SB-02: Final independent source review confirmed balanced admin-context query gating; verified DB profile supplies role/ID and body claims are ignored. Residual customer/barber prompt fallbacks to `userContext.appointments` were removed so only server-fetched scoped context is used. Full suite 27 passed, build and diff-check passed afterward. Guest booking remains unimplemented; API/browser acceptance NOT RUN.
- SB-04: add pure rule tests under a non-Manila host timezone and around branch-local midnight; current tests do not verify private create/update route wiring.
- SB-05/06: role mutation tests must cover requester and target combinations across admin, staff, super-admin, and self-targets; current privileged-role grouping is not a delegation matrix.
- Registration security review: public signup checks no server-verifiable proof from the `signup` OTP; `/auth/verify-otp` consumes the OTP and returns only success, while `/auth/register` accepts no proof and creates Auth accounts with `email_confirm: true`. UI verification alone is bypassable. The current select-then-delete is not atomic. An exact-value conditional DELETE with returned-row check may provide at-most-once consumption through PostgREST, but only if the deployed KV column type, key uniqueness, DELETE RETURNING behavior, and service-role permissions are verified; repository has no schema or policy evidence. Next: validate those assumptions in an approved disposable Supremo environment, otherwise use a reviewed DB function/migration. Scope proof to signup, bind normalized email/purpose/expiry, require it on customer registration paths, and keep login/reset OTPs separate. Account creation and proof consumption remain separate operations (at-most-once, not transactional); retry requires fresh proof. The independent reviewer also found barber UI calls unauthenticated registration although server requires admin/super-admin, and registration error disclosure/partial-state risks. No remediation or runtime tests applied.
- SB-09/10: audit inserts are fire-and-forget. Add local fault-injection and duplicate-request tests; do not claim durable or atomic audit recording without evidence.
- SB-14: booking comparator tests should cover invalid/missing date and time values plus rendered/export order.
- SB-15: per-view export tests should prove filtered/sorted row and header correspondence, empty results, and sensitive-field exclusions.
- Additional high-risk local-only checks: endpoint authorization matrix, concurrent booking/reschedule tests against a disposable local DB, and route-level invalid-date/timezone parity tests. No remote database should be used for these checks.
- Independent review found no basis to expand release claims. All worktree edits remain preserved; no reviewer changes were applied to implementation code.
