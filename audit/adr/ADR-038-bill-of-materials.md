# ADR-038 — Bill of Materials (BOM) and Product Structures

- **Status:** Accepted
- **Date:** 2026-12-28
- **Phase:** Phase 40 — Bill of Materials (BOM) and Product Structures
- **Authority:** `docs/PHASES.md` (Phase 40), `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` (Sec 22), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 23), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 42), `docs/13-DATA-MODEL.md` (#73)

---

## 1. Context & Architectural Decisions

Phase 40 introduces versioned Bills of Materials (`bom_headers`, `bom_revisions`, `bom_lines`, `bom_line_substitutes`) supporting multi-level product structures, deterministic quantity explosion with scrap factors and configurable rounding, effective-dated revisions, alternative component substitutes, cycle detection, UOM compatibility enforcement, and full traceability onto released Manufacturing Orders (`mfg_production_orders`).

Key architectural invariants:

1. **Deterministic Multi-Level Explosion & Cycle Detection:** Pure `decimal.js` explosion traverses active component sub-assemblies using effective-date filtering, converts entered UOM quantities to base UOM via active `uom_conversions`, applies yield & component scrap percentages, enforces configurable rounding (`NONE`, `ROUND_4`, `HALF_UP`, `CEIL`), and rejects cyclic product graphs (including substitute cycles) via DFS traversal before saving or activating any revision.
2. **Versioned Revision Lifecycle & SoD:** Revisions follow `DRAFT -> PENDING_APPROVAL -> ACTIVE -> OBSOLETE`. Activating a new revision automatically supersedes any overlapping active revision for the same header (or requires explicit date scoping). `SOD_BOM_APPROVAL` blocks revision creators from self-approving/activating their own revisions. Obsolete revisions cannot be exploded for production or attached to new manufacturing orders.
3. **Production Order Traceability:** Extending `mfg_production_orders` non-destructively with `bom_header_id`, `bom_revision_id`, and `bom_revision_snapshot` guarantees every released production order permanently preserves the exact BOM revision and exploded component snapshot used, even when newer engineering revisions later take effect.
4. **Module Boundary & Security Hygiene:** The `bom` module operates read-only against shared reference/balance views (`products`, `units_of_measure`, `uom_conversions`, `inventory_stock_balances`, `mfg_routings`) and exposes `bomService` via `server/src/modules/bom/index.js` so `manufacturing` explodes BOM revisions without circular imports. All 6 new tables enforce `FORCE ROW LEVEL SECURITY`, `NUMERIC(20, 4)`, `'PKR'` currency context, and immutable `bom_audit_events`.
