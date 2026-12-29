# ADR-039 — Production Planning and Finite Capacity Scheduling

- **Status:** Accepted
- **Date:** 2026-12-29
- **Phase:** Phase 41 — Production Planning and Scheduling
- **Authority:** `docs/PHASES.md` (Phase 41), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 24), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 43), `ADR-037`, `ADR-038`

---

## 1. Context & Architectural Principles

Phase 41 implements demand planning, work-center finite capacity calendars, capacity-aware scheduling, bottleneck & material shortage exception detection, safe rescheduling/re-planning, and controlled release into committed Manufacturing Orders without ever bypassing authorization or silently mutating committed inventory/orders.

Key architectural invariants:

1. **Strict Planning vs. Committed Separation:** Running or re-planning a schedule (`pp_production_schedules`, `pp_planned_orders`, `pp_capacity_allocations`, `pp_planning_exceptions`) is purely analytical/computational and cannot reserve stock, consume materials, or mutate `mfg_production_orders`. Only an explicit authorized release action (`planning.schedule.release`) on an `APPROVED` schedule creates a draft/submitted Manufacturing Order via `manufacturingService.createProductionOrderInTx`.
2. **Baseline Protection for Released Orders:** Finite capacity scheduling accounts for work-center minutes already allocated to committed `RELEASED` and `IN_PROGRESS` Manufacturing Orders as immutable baseline capacity load. Rescheduling or re-planning after shortage changes recalculates un-released `PLANNED`/`RESCHEDULED` orders and exceptions while rejecting any attempt to overwrite or reschedule already-released orders.
3. **Deterministic Reproducibility & SoD:** Schedule generation is pure and deterministic via `decimal.js` over `[horizonStart, horizonEnd]`, using explicit work-center shift hours, efficiency percentages, and maintenance downtime calendars. `SOD_PLANNING_SCHEDULE_APPROVAL` blocks schedule creators from self-approving schedule baselines.
4. **Multi-Tenant Isolation & Precision:** All 9 PostgreSQL planning tables enforce `FORCE ROW LEVEL SECURITY` scoped by `app.current_organization_id()`, `'PKR'` currency formatting, `NUMERIC(20, 4)` quantities/costs, and an append-only immutable `pp_audit_events` ledger.
