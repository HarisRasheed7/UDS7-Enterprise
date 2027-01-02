# ADR-043 — Fleet Management

- **Status:** Accepted
- **Date:** 2027-01-02
- **Phase:** Phase 45 — Fleet Management
- **Authority:** `docs/PHASES.md` (Phase 45), `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` (Sec 27), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 28), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 47), `ADR-023`

---

## 1. Context & Architectural Principles

Phase 45 delivers an independent yet cleanly integrated Fleet Management module covering vehicle registries, configurable jurisdiction compliance tracking (registration, insurance, fitness, route permits), driver directories and exclusive assignments, trips & odometer mileage logging, inspections & incident records, fuel/operating expenses, preventive/corrective maintenance scheduling, and utilization/cost visibility.

Key architectural invariants:

1. **Non-Duplicating Cross-Module Boundaries:**
   - **Logistics (`log_routes`, `log_shipments`):** `fleet_trips` optionally links to `log_routes` and `log_shipments` by tenant-scoped FK rather than duplicating delivery or routing master data.
   - **HR (`employees`) & Locations (`locations`):** `fleet_drivers` optionally links `employee_id` to HR `employees`, and `fleet_vehicles` references `home_location_id` from `locations`.
   - **Assets & Maintenance (Phases 46–47):** `fleet_vehicles` exposes nullable `asset_id` and `fleet_maintenance_schedules` exposes nullable `maintenance_work_order_id` without creating premature duplicate asset/maintenance ledgers.
2. **Sensitive Driver & Location Data Restriction:** Driver license numbers, national IDs, personal phone/address fields, and exact trip/incident GPS coordinates & precise location notes are masked at the API/service boundary unless the caller explicitly holds `fleet.driver_sensitive.view`. Standard operators (`INVENTORY_OPERATOR`) can dispatch trips and assign drivers without exposing protected PII or live tracking coordinates.
3. **Explicit & Configurable Jurisdiction Compliance:** `fleet_compliance_rules` stores organization- and jurisdiction-specific document rules (`jurisdiction_code`, `document_type`, `warning_days_before_expiry`, `is_mandatory`, `block_dispatch_on_expiry`). When a mandatory compliance document is expired and blocking is active, starting or dispatching a trip for that vehicle raises an actionable compliance `422` block.
4. **Odometer Integrity, Utilization & Fuel Efficiency (`decimal.js` & PKR):** Vehicle odometers move monotonically forward across trips, inspections, and fuel fills. Cost rollups and efficiency (`km/L`, `PKR/km`) use exact `decimal.js` arithmetic with `PKR` `NUMERIC(20, 4)` currency precision.
5. **Maker-Checker Expense Control & Immutable Audit:** `SOD_FLEET_EXPENSE_APPROVAL` prohibits creators/submitters (`fleet.fuel_expense.create`) from self-approving posted fuel/operating costs (`fleet.fuel_expense.approve`). All 12 `fleet_*` PostgreSQL tables enforce `FORCE ROW LEVEL SECURITY` and append-only `fleet_audit_events`.
