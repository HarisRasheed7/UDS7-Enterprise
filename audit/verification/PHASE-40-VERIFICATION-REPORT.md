# Phase 40 Verification Report — Bill of Materials & Product Structures

- **Phase Authority:** `docs/PHASES.md` (Phase 40), `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` (Sec 22), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 23), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 42), `docs/13-DATA-MODEL.md` (#73), `ADR-038`
- **Verification Date:** 2026-12-28
- **Status:** Verified

## Summary of Delivered Scope

1. **PostgreSQL Schema (`0035_init_bill_of_materials.sql` / `.down.sql`):**
   - Seeded 5 `bom.*` permissions (`bom.bom.view`, `bom.bom.manage`, `bom.bom.approve`, `bom.bom.explode`, `bom.bom.export`), backfilled across `OWNER`, `ORG_ADMIN`, `INVENTORY_OPERATOR`, `FINANCE_MANAGER`, and `VIEWER`, with `SOD_BOM_APPROVAL` enforcing creator-vs-approver separation.
   - Added 7 `FORCE ROW LEVEL SECURITY` tables defaulting to `'PKR'` and `NUMERIC(20, 4)`: `bom_sequence_counters`, `bom_headers`, `bom_revisions`, `bom_lines`, `bom_line_substitutes`, `bom_audit_events` (append-only trigger enforced), and `bom_idempotency_records`.
   - Extended `mfg_production_orders` non-destructively with `bom_header_id`, `bom_revision_id`, and `bom_revision_snapshot`.

2. **Shared RBAC & Zod Contracts (`shared/`):**
   - Exported `BOM_*` permissions, `SOD_BOM_APPROVAL`, `bomSchemas.js`, and optional BOM fields on `createProductionOrderSchema`.

3. **Backend Engines, Services & Manufacturing Integration (`server/src/modules/bom/` & `manufacturing/`):**
   - Enforced DFS cycle detection across multi-level component and substitute graphs, UOM conversion compatibility checks, yield & scrap factors, rounding modes (`NONE`, `ROUND_4`, `HALF_UP`, `CEIL`), effective-date checks, and automatic obsolescence when activating newer revisions.
   - Integrated `bomService.explodeRevisionInTx` into `mfgOrder.service.js` so released Manufacturing Orders preserve immutable revision IDs and exploded component snapshots even after subsequent BOM revisions take effect.
   - Added OpenAPI documentation and audited CSV costed structure export.

4. **Frontend `/bom` Workspace (`client/src/app/bom/`, `client/src/services/bomService.js`):**
   - Built tabbed `/bom` workspace (`BomStructuresTab`, `BomExplosionTab`) formatted in `PKR` (`Rs`), plus optional BOM selection inside `ProductionOrdersTab` on `/manufacturing`.

5. **Verification Evidence:**
   - Unit Suite: `tests/unit/server/bomEngine.test.js` (`4/4` tests passing)
   - Live PostgreSQL Integration Suite: `tests/integration/manufacturing/bomStructures.test.js` (`1/1` suite passing)
   - Phase Gate: `audit/verification/test_phase_40.js` (`30/30` checks passing)
