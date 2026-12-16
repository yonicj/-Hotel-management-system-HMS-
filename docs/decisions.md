# Architectural Decision Record (ADR): Core System Standards

> **Status:** LOCKED / ACCEPTED  
> **Effective Date:** November 2026  
> **Scope:** All apps (`apps/*`), packages (`packages/*`), database migrations, and documentation across the Ethiopian Hotel Management System (EHMS) repository.

---

## 1. Architectural Decisions Summary Table

| Category | Canonical Decision | Rationale & Guidance | Impact / Action Items |
|---|---|---|---|
| **Backend Framework** | **Express Only** | NestJS and `src/legacy/` are dead code. Eliminates dual-stack conflicts, resolves broken TypeScript compilation, and standardizes on the running Express application. | • Remove `src/main.ts`, `src/app.module.ts`, and all 41 `@Module` files.<br>• Remove `apps/api/src/legacy/`<br>• Keep only Express routes, controllers, and services in `apps/api/src/modules/`. |
| **Monorepo Scope** | **`@ehms/*` Single Namespace** | Eliminates split package names (`@hms/*` vs `@ehms/*`). Unifies package management and Turbo pipeline filters. | • Rename `@hms/api` back to `@ehms/api`.<br>• Merge `@hms/shared-types` into `@ehms/types`.<br>• Merge `@hms/shared-utils` into `@ehms/utils` (or `@ehms/shared-utils`).<br>• Fix root `package.json` script filters. |
| **Desktop / Offline** | **Parked (Web-Only for Pilot)** | Tauri 2 and SQLite offline synchronization are excluded from active workspace builds until after the initial production pilot. | • Remove `apps/tauri` from active `pnpm-workspace.yaml` / `turbo.json` build targets.<br>• Focus all UI delivery on the shared Next.js web application. |
| **Room Statuses** | **SRS Enum (7 States, Drop `CLEAN`)**<br>`AVAILABLE`, `RESERVED`, `OCCUPIED`, `CLEANING`, `DIRTY`, `MAINTENANCE`, `OUT_OF_SERVICE` | Aligns directly with Ethiopian hospitality operational standards (SRS). Eliminates redundant intermediate states. | • Update `schema.prisma` `enum RoomStatus`.<br>• Drop `CLEAN` from database and types.<br>• Update room state machines in services. |
| **Housekeeping Workflow** | **Direct to `AVAILABLE` (No Inspection)** | In MVP, completion of room cleaning transitions the room directly to `AVAILABLE` without requiring a supervisor inspection step. | • Update `housekeeping.service.ts` to set room status directly to `AVAILABLE` upon task completion.<br>• Remove or bypass `INSPECTION` task verification gates. |
| **Reservation Statuses** | **`COMPLETED` Replaces `CHECKED_OUT`**<br>`PENDING`, `CONFIRMED`, `CHECKED_IN`, `COMPLETED`, `CANCELLED`, `NO_SHOW` | Clarifies the lifecycle termination of a guest reservation cycle in alignment with enterprise PMS standards. | • Update `schema.prisma` `enum ReservationStatus`.<br>• Replace all code references to `CHECKED_OUT` with `COMPLETED`. |
| **Stays Model** | **No Separate `Stay` Table** | A stay is represented directly by a `Reservation` with populated `actualCheckIn` and `actualCheckOut` timestamps. | • Do not create a `Stay` model or table.<br>• Track in-house occupancy via `actualCheckIn IS NOT NULL AND actualCheckOut IS NULL`. |
| **Roles & RBAC** | **6 Canonical SRS Roles**<br>1. Super Admin<br>2. Hotel Manager<br>3. Receptionist<br>4. Housekeeper<br>5. Accountant<br>6. General Staff | Matches standard hotel organizational hierarchy and operational security boundaries. | • Update `Role` seed data and permission matrix.<br>• Standardize role identifiers in authorization middleware and JWT payloads. |
| **Currency & Arithmetic** | **Decimal Arithmetic (ETB Default)** | Financial records must prevent IEEE-754 floating-point errors. Default base currency is Ethiopian Birr (ETB). | • Store all monetary amounts as `@db.Decimal(10, 2)` or `@db.Decimal(12, 2)`.<br>• Use precision decimal arithmetic in services.<br>• Standardize currency formatting to ETB. |
| **Time & Timezones** | **TIMESTAMPTZ & `Africa/Addis_Ababa`** | Audit runs, financial closeout, and reporting must operate on local Ethiopian time, not UTC. | • Use PostgreSQL `TIMESTAMPTZ` for all timestamp columns.<br>• Force night audit and daily business closeout to evaluate in timezone `Africa/Addis_Ababa`. |
| **Tax Engine Semantics** | **Pending Confirmation: Configurable `TaxRule` Chain (`ROUND_HALF_UP`)** | Supports municipal Lodging Tax (Addis Ababa), 15% VAT, optional Service Charge, and Tourism Levy across exclusive & inclusive pricing. **Needs pilot hotel accountant's confirmation.** | • Store hotel rules in `tax_rules` (`Decimal(6, 4)` rates, `sortOrder`, `effectiveFrom`/`effectiveTo`).<br>• Round half-up to 2dp per tax line & per charge.<br>• Post child `TAX` `folio_charges` atomically; reversals cascade to child tax lines. |

---

## 2. Detailed Decision Specifications

### 2.1. Backend Framework
- **Rule:** Express is the sole backend framework for `@ehms/api`.
- **Enforcement:**
  - `apps/api/src/app.ts` is the application entry point.
  - Delete `apps/api/src/main.ts`, `apps/api/src/app.module.ts`, and all NestJS decorators/modules.
  - Delete `apps/api/src/legacy/` completely; all operational routes live under `apps/api/src/modules/`.
  - `apps/api/package.json` must contain no `@nestjs/*` packages.

### 2.2. Monorepo Scoping & Workspace
- **Rule:** All packages and apps in this repository must use the `@ehms/` prefix.
- **Package Layout:**
  - `apps/api` → `@ehms/api`
  - `apps/web` → `@ehms/web`
  - `packages/types` → `@ehms/types` (absorbs `packages/shared-types`)
  - `packages/utils` → `@ehms/utils` (absorbs `packages/shared-utils`)
  - `packages/config` → `@ehms/config`
  - `packages/validation` → `@ehms/validation`
  - `packages/ui` → `@ehms/ui`
  - `packages/localization` → `@ehms/localization`
  - `packages/api-client` → `@ehms/api-client`

### 2.3. Desktop / Offline (Tauri)
- **Rule:** The system is Web-First for the pilot.
- **Enforcement:**
  - `apps/tauri` is excluded from the default `pnpm build`, `pnpm type-check`, and `pnpm lint` scripts in `turbo.json`.
  - Development and testing target Chrome / modern browsers via `@ehms/web`.
  - Tauri desktop and SQLite outbox engine are parked until Phase 2 (post-pilot).

### 2.4. Canonical Room Status Lifecycle
- **Canonical Enum:**
  ```prisma
  enum RoomStatus {
    AVAILABLE
    RESERVED
    OCCUPIED
    CLEANING
    DIRTY
    MAINTENANCE
    OUT_OF_SERVICE
  }
  ```
- **State Transitions:**
  - `AVAILABLE` → `RESERVED` (upon room allocation to upcoming reservation)
  - `AVAILABLE` / `RESERVED` → `OCCUPIED` (upon check-in)
  - `OCCUPIED` → `DIRTY` (upon check-out)
  - `DIRTY` → `CLEANING` (housekeeper begins cleaning task)
  - `CLEANING` → `AVAILABLE` (housekeeper finishes cleaning task — no inspection required)
  - Any state → `MAINTENANCE` / `OUT_OF_SERVICE` (work order logged)
  - `MAINTENANCE` / `OUT_OF_SERVICE` → `DIRTY` or `AVAILABLE` (repair completed)

### 2.5. Housekeeping Flow (MVP)
- When a room cleaning task status changes to `COMPLETED`, the room's status must update directly to `AVAILABLE`.
- No intermediate `INSPECTION` or `CLEAN` state is required for MVP operations.

### 2.6. Reservation Status Lifecycle
- **Canonical Enum:**
  ```prisma
  enum ReservationStatus {
    PENDING
    CONFIRMED
    CHECKED_IN
    COMPLETED
    CANCELLED
    NO_SHOW
  }
  ```
- Replaces legacy `CHECKED_OUT` with `COMPLETED`.
- A check-out operation transitions the reservation to `COMPLETED` and sets `actualCheckOut = now()`.

### 2.7. Stays Entity Rule
- There is **no separate `Stay` table**.
- A stay is represented by the `Reservation` record:
  - Check-in: `actualCheckIn` timestamp populated, status becomes `CHECKED_IN`.
  - Check-out: `actualCheckOut` timestamp populated, status becomes `COMPLETED`.
  - Active stay query: `status = 'CHECKED_IN' AND actualCheckIn IS NOT NULL AND actualCheckOut IS NULL`.

### 2.8. User Roles & RBAC (SRS 6 Roles)
1. **Super Admin**: Complete system access, tenant management, user lifecycle, and role assignment.
2. **Hotel Manager**: Operations oversight, manager overrides, financial approvals, voiding/cancellations, report generation.
3. **Receptionist**: Front desk operations, reservation lifecycle, guest profiles, check-in, check-out, and folio charge/payment posting.
4. **Housekeeper**: Housekeeping room rack, task status updates (`CLEANING` → `AVAILABLE`), maintenance requests.
5. **Accountant**: Full billing and folio access, payment reconciliation, night audit review, tax/fiscal reporting.
6. **General Staff**: Restricted operations (e.g. POS cashiering, room service order posting).

### 2.9. Currency, Precision, and Temporal Standards
- **Currency:** Ethiopian Birr (ETB) is the base currency.
- **Arithmetic:**
  - Database schema must store monetary values using `@db.Decimal(10, 2)` (or `12, 2` for cumulative audit totals).
  - Calculations must maintain fixed 2-decimal precision without IEEE-754 floating point drift.
- **Timestamps:**
  - All temporal database fields must use PostgreSQL `TIMESTAMPTZ` (`timestamp with time zone`).
- **Night Audit Timezone:**
  - The night audit routine, daily rollover, and business-date transitions must evaluate in the `Africa/Addis_Ababa` timezone (EAT, UTC+3).

### 2.10. Tax Engine Semantics *(PROVISIONAL — NEEDS PILOT HOTEL ACCOUNTANT CONFIRMATION)*
> **Confirmation Status:** **NEEDS PILOT HOTEL ACCOUNTANT CONFIRMATION.**  
> Before production cutover, the pilot hotel's chief accountant must formally verify active tax codes, municipal applicability, tax-on-tax cascading (`baseIncludesPriorTaxes`), service charge policy, and tax-inclusive vs. tax-exclusive rate card configuration.

- **Rule Evaluation Order & Scope (`tax_rules`):**
  - Rules are evaluated per taxable charge in ascending `sortOrder`, filtered by `isActive = true` and inclusive `effectiveFrom` / `effectiveTo` bounds against the charge's hotel-local `businessDate`.
  - A rule applies only if the charge has `taxable = true` (services use `Service.isTaxable`, manual charges default `taxable = true`, room nights are `taxable = true`) and matches `appliesTo`:
    - `ROOM_ONLY`: applies only to `ROOM_RATE` charges.
    - `ALL_CHARGES`: applies to all taxable non-tax charges (`ROOM_RATE`, `FNB`, `MINIBAR`, `LAUNDRY`, `SERVICE_CHARGE`, `MISC`, `CANCELLATION_FEE`, `NO_SHOW_FEE`).
  - When `baseIncludesPriorTaxes = false`, the rule's base is the charge's net amount. When `baseIncludesPriorTaxes = true`, the base is the net amount plus the sum of tax lines already computed earlier in the same pass.
- **Seeded Default Tax Rules (Pending Accountant Sign-Off):**
  1. `LODGING_TAX`: **5.00% (`0.0500`)**, `ROOM_ONLY`, `baseIncludesPriorTaxes = false`, `sortOrder = 1`, seeded **`isActive = true` ONLY when `hotel.city` is `Addis Ababa`** (case-insensitive); otherwise seeded `isActive = false`.
  2. `VAT`: **15.00% (`0.1500`)**, `ALL_CHARGES`, `baseIncludesPriorTaxes = false`, `sortOrder = 2`, seeded `isActive = true`.
  3. `SERVICE_CHARGE`: **0.00% (`0.0000`)**, `ALL_CHARGES`, `baseIncludesPriorTaxes = false`, `sortOrder = 3`, seeded `isActive = false`.
  4. `TOURISM_LEVY`: **0.00% (`0.0000`)**, `ROOM_ONLY`, `baseIncludesPriorTaxes = false`, `sortOrder = 4`, seeded `isActive = false`.
- **Rounding Rule:**
  - Every tax line and every net charge is rounded using `ROUND_HALF_UP` to **2 decimal places** per tax line and per charge — **never per invoice**.
  - Example: 3 room nights at `1,333.33 ETB` compute `66.67` lodging tax (`200.01` total) and `200.00` VAT (`600.00` total) per night rather than summing first and rounding on the aggregate.
- **Tax-Inclusive Pricing (`hotel.taxInclusivePricing = true`):**
  - The entered price/rate represents the **gross** amount owed by the guest.
  - Using `Decimal` arithmetic and the active applicable rule chain (computing the cumulative effective tax multiplier; `1.20` for 5% Lodging + 15% VAT on rooms, `1.15` for 15% VAT on services), the engine solves for `net` such that `net + sum(taxLines) === gross` exactly to 2 decimals.
  - On the folio ledger, the parent `FolioCharge` records `net` and the child `TAX` lines record each tax component, ensuring the folio balance equals `gross`.
- **Immutable Ledger Posting & Rule Changes:**
  - Whenever a taxable charge is posted (room night, service order, or manual charge), all resulting child tax lines (`chargeType = 'TAX'`, `parentChargeId = parentCharge.id`, description containing the rule `name` and `rate`) are written in the same database transaction.
  - Reversing a charge via `POST /api/billing/:folioId/charges/:chargeId/reverse` automatically reverses all linked child `TAX` lines in the same transaction.
  - Updating, adding, or deactivating a `TaxRule` affects **only future charges**; existing ledger rows remain immutable.

### 2.11. Invoice Numbering Year & Fiscal Receipt Policy *(NEEDS PILOT HOTEL ACCOUNTANT CONFIRMATION)*
> **Confirmation Status:** **NEEDS PILOT HOTEL ACCOUNTANT CONFIRMATION.**  
> Before production cutover, ask the pilot hotel's chief accountant:
> 1. **Gregorian Calendar Year vs. Ethiopian Fiscal Year (Hamle 1 – Sene 30):** Currently, gap-free invoice and credit-note numbers (`INV-2026-000001`, `CN-2026-000001`) key `invoice_counters` by the **Gregorian calendar year** in the hotel's local timezone. Confirm whether Ethiopian tax reporting requires resetting counters on the **Ethiopian fiscal year** (e.g., EFY 2018/2019 starting Hamle 1 / July 8) instead of January 1.
> 2. **Fiscal Machine Receipt Gate:** `hotel.requireFiscalReceiptBeforeCheckout` defaults to `false`. Confirm whether check-out should stay unblocked or require a `ManualFiscalProvider` receipt number (`fiscalReceiptNumber`) before completing guest check-out.

### 2.12. Foreign-Currency Payments *(DEFERRED — NEEDS PILOT HOTEL CONFIRMATION)*
> **Confirmation Status:** **DEFERRED — BUILD ONLY IF CONFIRMED BY PILOT HOTEL.**  
> Currently, all payments, refunds, folios, and invoices operate strictly in `ETB`. Storing `currency`, `originalAmount`, and `exchangeRate` on `Payment` rows (while keeping folio balances and invoices in `ETB`) has **not** been built and will only be added if the pilot hotel confirms that front-desk staff accept direct cash/card payments in foreign currencies.

### 2.13. Night Audit Semantics & Sequential Rollover (MVP)
- **Trigger Mode (MVP):** **Manual trigger only** (`POST /api/night-audit/run`). Automated overnight cron execution is deferred; the dashboard summary alerts authorized staff with `"Audit pending for <YYYY-MM-DD>"`.
- **Target Date & Sequential Ordering:**
  - `POST /api/night-audit/run` accepts an optional `auditDate` (`YYYY-MM-DD`).
  - **Default target date:** The earliest date after the last `COMPLETED` audit (`lastCompleted + 1 day`), or `hotel.goLiveDate` for the hotel's first audit when `goLiveDate` is configured (or the earliest non-completed `NightAuditLog` date / hotel-local today when `goLiveDate` is unset).
  - **Future-date guard:** An audit can never run for a date strictly greater than hotel-local today (`Africa/Addis_Ababa` or `hotel.timezone`). Explicitly requesting a future date fails with `400 VALIDATION_ERROR`.
  - **Strict sequential enforcement:** Date `D+1` cannot be audited before `D` reaches `COMPLETED` (skipping an unaudited day or retrying `D+1` while `D` is `FAILED` / `COMPLETED_WITH_ERRORS` returns `409 CONFLICT`). If `D` is already `COMPLETED` (e.g., running twice), the endpoint returns its stored `COMPLETED` summary (`200 OK`) and posts nothing.
- **Concurrency Locking & Idempotency:**
  - Uses `pg_advisory_xact_lock` per hotel combined with the unique `(hotel_id, audit_date)` `night_audit_logs` row.
  - While an audit row for that hotel is in `RUNNING` state, concurrent `POST /api/night-audit/run` requests receive `409 CONFLICT`.
- **Room Night & Tax Posting:**
  - For each `CHECKED_IN` reservation covering date `D` (`checkInDate <= D` and `checkOutDate > D`), Night Audit calls `postRoomNight(tx, reservation, folio, D, userId)` and the `TaxRule` engine inside an isolated per-reservation transaction. The idempotent `postingKey` (`room:{reservationId}:{D}`) guarantees safe retries with zero duplicate charges.
- **No-Shows & Overstays:**
  - Reservations arriving on or before `D` (`checkInDate <= D`) that remain `PENDING` or `CONFIRMED` are transitioned to `NO_SHOW`, settled through the `NO_SHOW_FEE` + deposit + tax engine rules with `businessDate = D`, and audit-logged.
  - **Overstays** (`CHECKED_IN` with `checkOutDate <= D`) are listed in the audit summary (`overstays`) and are **never checked out automatically**.
- **Fault Isolation (`COMPLETED_WITH_ERRORS`):**
  - If an individual reservation fails (e.g., missing `OPEN` folio or transient posting failure), the failure is recorded in `NightAuditLog.details.errors`, execution continues for all remaining reservations, and the audit finishes as `COMPLETED_WITH_ERRORS`. Re-running date `D` posts only the missing items.
- **Summary Contents:**
  - Exact `Decimal`-computed `roomsOccupied`, `roomRevenueNet`, `taxes`, `noShows`, `overstays`, `paymentsByMethod` (for hotel-local business day `D`), and `openCashierShifts` / `openShiftsWarning` for any cashier shifts still `OPEN`.

### 2.14. Operational & Financial Reporting Definitions
- **Access Control:** All endpoints under `/api/reports/*` require `reports:read` permission (granted to `Accountant`, `Hotel Manager`, and `Super Admin` only) and scope all SQL aggregations strictly to the authenticated user's `hotelId`.
- **Ledger Source of Truth:**
  - Revenue comes strictly from the immutable **folio ledger (`folio_charges` grouped by `business_date`)**, never from `reservations.total_amount`.
  - Reversals are compensating rows on `folio_charges` (`reverses_charge_id IS NOT NULL`, negative `amount` and negative `quantity`) posted on the reversal's hotel-local `business_date`.
- **Key Hospitality KPIs (displayed verbatim in the Reports UI):**
  - **Occupancy %:** `room nights sold / room nights available * 100` (`rooms` with stored status `OUT_OF_SERVICE` are excluded from `room nights available`). Returns `0` when available rooms equal `0`.
  - **ADR (Average Daily Rate):** `room revenue (net of tax) / room nights sold` (`0` when room nights sold equal `0`).
  - **RevPAR (Revenue Per Available Room):** `room revenue (net of tax) / room nights available` (`0` when available rooms equal `0`).
- **Tax Report Reconciliation:**
  - `GET /api/reports/tax` is aggregated directly from `invoice_lines` joined to `invoices` for the hotel and period (converted to hotel timezone `issued_at`), grouped by `tax_code`, with `CREDIT_NOTE` lines stored and summed as negatives. Net taxable subtotal plus all tax-code totals reconciles to the cent with the issued `invoices` and `credit_notes` totals.
- **Cashier Shifts (Cash Counts Report):**
  - `GET /api/reports/cashier-shifts` replaces legacy shift logs with an audited cash-count report showing `openingFloat`, `cashPayments`, `cashRefunds`, `expectedCash`, `countedCash` (`actualCash`), and `variance` per shift.
- **Guest & Post-Checkout Balances:**
  - `GET /api/reports/balances` reports open non-zero balances for in-house (`CHECKED_IN`) guests separately from post-checkout folios (`COMPLETED` stays) that still carry a balance after check-out (including manager balance-override check-outs).

### 2.15. Visitor Register Privacy & Audit Trail
- **Regulatory Scope:** `GET /api/reports/visitor-register` produces the lodging register (primary and companion accommodated guests with full name, nationality, ID type, ID number, room, arrival date, and departure date) as described in the Addis Ababa lodging regulation. **It does not claim or perform any automated police or immigration reporting until the pilot hotel confirms its exact requirements.**
- **ID Masking (`reports:visitor_register_full`):**
  - Guest ID numbers (`idNumber`) are **masked by default** (leaving only the last 3 characters visible, e.g. `*****456`) unless the authenticated user's role has the `reports:visitor_register_full` permission.
- **Mandatory Audit Logging of Personal Data Access:**
  - Every CSV export (`?format=csv` or `Accept: text/csv`) and every unmasked JSON view of `GET /api/reports/visitor-register` writes an immutable record to `audit_logs` (`VISITOR_REGISTER_EXPORTED` or `VISITOR_REGISTER_UNMASKED_VIEW`) with user identity, date range, masking state, record count, IP address, user agent, and request ID.
- **Audit Log Access (`GET /api/audit-logs`):**
  - Strictly restricted to **Super Admin** only (`requireRoles(ROLES.SUPER_ADMIN)` + `audit_logs:read`). Supports pagination, filtering (`userId`, `entityType`, `entityId`, `action`, date range `from` / `to`), normalized `before` / `after` JSON fields, and CSV export.






