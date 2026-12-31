# ADR-041 — Supply Chain Management, Replenishment, Supplier Scorecards & Risk Governance

- **Status:** Accepted
- **Date:** 2026-12-31
- **Phase:** Phase 43 — Supply Chain Management
- **Authority:** `docs/PHASES.md` (Phase 43), `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` (Sec 25), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 26), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 45), `ADR-037`, `ADR-039`, `ADR-040`

---

## 1. Context & Architectural Principles

Phase 43 coordinates end-to-end demand, supply, multi-location replenishment, supplier performance analytics, and supply risk tracking across inventory, purchasing, sales, manufacturing, and quality management while strictly keeping analytical recommendations separate from committed financial or inventory transactions.

Key architectural invariants:

1. **Recommendation vs. Commitment Separation:** Generating a replenishment run (`scm_replenishment_runs`, `scm_replenishment_recommendations`) reads authoritative `inventory_balances`, `purchase_order_lines`, `sales_order_lines`, and `mfg_production_orders` to compute net stock position and shortfall quantities, but **never** mutates stock, reservations, purchase requisitions, purchase orders, or warehouse transfers automatically.
2. **Explainable Net-Position & EOQ Math:** Every replenishment recommendation persists its deterministic `calculation_breakdown` JSON (`onHandQty`, `reservedQty`, `incomingPoQty`, `openDemandQty`, `netAvailableQty`, `reorderPointQty`, `targetStockQty`, `eoqQty`, `orderMultipleQty`, `safetyStockQty`) via `decimal.js` alongside a human-readable `explanation`.
3. **Maker-Checker SoD & Explicit Conversion:** Run submitters (`scm.plan.run`) cannot self-approve replenishment runs (`scm.recommendation.approve` via `SOD_SCM_RECOMMENDATION_APPROVAL`). Only an authorized executor (`scm.recommendation.execute`) on an `APPROVED` recommendation can convert it to a committed `Purchase Requisition` (via `purchasingService.createRequisitionInTx`) or `Warehouse Transfer` (via `warehouseService.createWarehouseTransferInTx`).
4. **Supplier Scorecards & Supply Risk Tracking:** Supplier evaluation computes weighted KPI scores from authoritative purchasing lead-time adherence, order fill rate, spend (`PKR`), and Quality Management acceptance rates (`qm_quality_inspections`), and triggers risk detection (`STOCKOUT_IMMINENT`, `LEAD_TIME_SPIKE`, `SUPPLIER_QUALITY_DROP`, `SINGLE_SOURCE`) in `scm_supply_risks`.
5. **Multi-Tenant Isolation & Precision:** All 9 PostgreSQL supply chain tables enforce `FORCE ROW LEVEL SECURITY` scoped by `app.current_organization_id()`, `'PKR'` currency defaults, `NUMERIC(20, 4)` quantities/costs, and an append-only immutable `scm_audit_events` ledger.
