# ADR-037 — Manufacturing and Material Requirements Planning (MRP)

- **Status:** Accepted
- **Date:** 2026-12-26
- **Phase:** Phase 39 — Manufacturing & Material Requirements Planning (MRP)
- **Authority:** `docs/PHASES.md` (Phase 39), `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` (Sec 22 & Sec 23), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 22 & Sec 52.6), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 41 & Sec 43), `docs/13-DATA-MODEL.md` (#72 & #74)

---

## 1. Context & Architectural Boundaries

Phase 39 introduces Manufacturing Production Orders, Work Centers, Routings, Operation Progress, Rework, Material Substitution, Scrap/Wastage Accounting, and Material Requirements Planning (MRP) while preserving strict separation from Phases 40 (versioned BOM revisions & multi-level explosions) and 41 (finite capacity scheduling).

Critical invariants from the PRD and architecture:

1. **Zero Out-of-Engine Stock Mutation:** Manufacturing never mutates `inventory_stock_balances` directly. All raw material reservations (`inventoryService.createReservationInTx` / `releaseReservationInTx`), material issues (`inventoryService.postIssueInTx`), material returns, and finished goods / by-product receipts (`inventoryService.postReceiptInTx`) delegate atomically through the Phase 21 Inventory Transaction Engine inside the active tenant PostgreSQL transaction.
2. **Double-Entry WIP & Cost Absorption:** Every Manufacturing Order tracks estimated material cost, actual material valuation cost (sourced from weighted-average inventory balances), work-center overhead absorption (`decimal.js` hours * rate), scrap/wastage variance, and balanced automated GL handoffs via `accountingService.postAutomatedEntryInTx`:
   - **Material Issue:** `DR WIP Control Account` / `CR Raw Material Inventory Account`
   - **Finished Goods Completion / Overhead / Scrap:** `DR Finished Goods Inventory` + `DR Scrap/Variance` / `CR WIP Control` + `CR Overhead Absorption`
3. **Planning vs. Committed Separation:** MRP runs (`mfg_mrp_runs` & `mfg_mrp_suggestions`) inspect current `inventory_stock_balances`, open `mfg_order_material_lines`, confirmed `sales_order_lines`, open `purchase_order_lines`, and item safety-stock thresholds without mutating committed stock or procurement tables. Authorized conversion via `mfg.mrp.convert` explicitly creates draft `purchase_requisitions` via `purchasingService.createRequisitionInTx` or draft `mfg_production_orders`.
4. **RBAC, SoD & Multi-Tenant RLS:** Seeds 7 `mfg.*` permissions and enforces Maker-Checker `SOD_MFG_ORDER_APPROVAL` (`mfg.order.manage` vs `mfg.order.approve`). All 14 manufacturing tables enforce PostgreSQL `FORCE ROW LEVEL SECURITY` scoped by `app.current_organization_id()`, `'PKR'` currency defaults, and `NUMERIC(20, 4)` precision.

---

## 2. Consequences

- Clean boundary alignment across Inventory, Purchasing, Accounting, and future Phases 40–41 (BOM revisions and finite scheduling plug cleanly onto `mfg_production_orders` and `mfg_routings` without destructive schema rewrites).
- Full end-to-end financial and stock traceability from MRP suggestion -> Purchase Requisition / Production Order -> Reservation -> Material Issue -> Operation/Rework -> Finished Goods Receipt -> GL Trial Balance.
