# ADR-040 — Quality Management, Inspection Controls, NCR & CAPA

- **Status:** Accepted
- **Date:** 2026-12-30
- **Phase:** Phase 42 — Quality Management
- **Authority:** `docs/PHASES.md` (Phase 42), `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` (Sec 24), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 25), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 44), `ADR-037`

---

## 1. Context & Architectural Principles

Phase 42 delivers enterprise Quality Management across incoming purchasing receipts, in-process/final manufacturing runs, inventory stock/lots, and customer return reviews, ensuring defective, unverified, or quarantined material cannot enter production consumption or customer fulfillment without explicit authorized governance.

Key architectural invariants:

1. **Inspection Plans & Deterministic Checkpoint Evaluation:** Inspection plans (`qm_inspection_plans`) define reusable acceptance rules (`INCOMING`, `IN_PROCESS`, `FINAL`, `RETURN_REVIEW`), sample sizes/percentages, and ordered checkpoints (`qm_inspection_checkpoints`) supporting `NUMERIC_RANGE` tolerances (`min_value`, `max_value`, `target_value`), `BOOLEAN_PASS_FAIL`, and `VISUAL_GRADE`. Measurement results (`qm_inspection_results`) are evaluated deterministically via `decimal.js`, flagging any critical failure or tolerance breach.
2. **Segregation of Duties (SoD) Disposition Governance:** Submitting or recording inspection results (`quality.inspection.execute`) is separated from approving final lot/batch disposition (`quality.disposition.approve`) via `SOD_QUALITY_DISPOSITION_APPROVAL`. Final dispositions (`ACCEPT`, `REJECT`, `QUARANTINE`, `REWORK`, `SCRAP`) generate traceable Certificate of Analysis (COA) numbers on `ACCEPT` or automatically open `qm_quality_holds` and update `warehouse_lots.qc_status` (`RELEASED`, `HOLD`, `QUARANTINE`, `EXPIRED`) via `warehouseService.updateLotQcStatusInTx` inside the same database transaction.
3. **Hard Operational Quality Hold Enforcement & Restricted Overrides:** Active holds in `qm_quality_holds` (`status = 'ACTIVE'`) and quarantined/held lots in `warehouse_lots` block `inventoryService` stock issues/reservations (`postIssueInTx`, `createReservationInTx`) and `warehouseService` pick/transfer operations unless explicitly resolved through `RELEASE` or an audited `OVERRIDE` requiring `quality.hold.override` with preserved justification and `approved_by` evidence.
4. **Closed-Loop NCR & CAPA Traceability:** Failed inspections or operational anomalies spawn Nonconformance Reports (`qm_nonconformance_reports` — `OPEN -> UNDER_INVESTIGATION -> CAPA_REQUIRED -> CLOSED`) and linked Corrective/Preventive Actions (`qm_corrective_actions` — `OPEN -> IN_PROGRESS -> VERIFIED -> CLOSED`). An NCR requiring CAPA cannot close until every linked CAPA reaches `VERIFIED` or `CLOSED`.
5. **Multi-Tenant Isolation & Precision:** All 10 PostgreSQL quality tables enforce `FORCE ROW LEVEL SECURITY` scoped by `app.current_organization_id()`, `NUMERIC(20, 4)` quantities/tolerances, `'PKR'` defaults where monetary fields appear, and an append-only immutable `qm_audit_events` ledger.
