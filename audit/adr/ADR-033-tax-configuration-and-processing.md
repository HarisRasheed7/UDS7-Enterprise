# ADR-033: Phase 35 — Tax Configuration & Tax Processing

- **Status:** Accepted
- **Date:** 2026-12-21
- **Authority:** `docs/PHASES.md` (Phase 35), `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` (Sec 18 — Tax & Compliance), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 17 — Tax Management), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 35 — Tax Features), `docs/industries/24-INDUSTRY-SPECIFICATION.md` (Sec 36 — Industry Tax Configuration), `docs/development/07-security-rules.md` (Tax Configuration Auditing), `ADR-013`, `ADR-027`

## Context

Phase 35 establishes the authoritative **Tax Configuration & Tax Processing (`tax_*`)** engine integrated with Phase 13 Master Data (`tax_profiles`, `customers`, `suppliers`, `products`), Phase 14 Document Security (`documents`), and Phase 29 Accounting Core & General Ledger (`gl_*`). Rather than hard-coding jurisdiction-specific tax laws, the platform must model configurable jurisdictions, versioned effective-dated tax rates, multi-component tax groups (including compound taxes and withholding), inclusive vs. exclusive pricing math, party/product/transaction exemptions, deterministic rounding (`decimal.js` `NUMERIC(20, 4)`), and immutable tax snapshots on posted transactions so subsequent rate changes never alter historical tax evidence.

## Decisions

1. **Jurisdictions, Tax Codes, Versioned Rates & Tax Groups (`tax_jurisdictions`, `tax_codes`, `tax_rate_versions`, `tax_groups`, `tax_group_items`):**
   - `tax_codes` never assume universal jurisdiction defaults; every tax code belongs explicitly to an organization, optional jurisdiction, optional link to master `tax_profiles`, explicit GL accounts (`output_tax_account_id`, `input_tax_account_id`, `withholding_account_id`), `rounding_mode` (`HALF_UP`, `HALF_EVEN`, `CEIL`, `FLOOR`), and `rounding_precision`.
   - Rates live in `tax_rate_versions` with `version_number`, `rate_percent`, `is_inclusive`, and `[effective_from, effective_to)` date windows. Adding a new effective-dated rate preserves older versions immutably.
   - `tax_groups` compose ordered `tax_group_items` supporting `BASE` and `COMPOUND_ON_PREVIOUS` calculation order.
2. **Exemptions with Maker-Checker SoD (`tax_exemptions`):**
   - Certificates scope cleanly by `CUSTOMER`, `SUPPLIER`, `PRODUCT`, `CATEGORY`, or `TRANSACTION` with validity dates, optional exemption document attachment (`documents`), and `SOD_TAX_EXEMPTION_APPROVAL` preventing creators from self-approving exemptions.
3. **Deterministic Tax Engine & Immutable Historical Evidence (`tax_transactions`, `tax_transaction_lines`):**
   - Calculates inclusive (`tax = gross - gross / (1 + rate)`) and exclusive (`tax = net * rate`) breakdowns, withholding amounts, and rounding deterministically via `decimal.js`.
   - Posted `tax_transactions` and `tax_transaction_lines` snapshot the exact `tax_code`, `tax_rate_version_id`, `rate_percent_snapshot`, `is_inclusive_snapshot`, `rounding_mode_snapshot`, and exemption applied, enforced immutable by PostgreSQL trigger `app.enforce_tax_tx_immutability`.
   - `SOD_TAX_POST_MAKER_CHECKER` prohibits preparers from self-posting GL tax settlements; corrections after posting require formal reversals (`POST /api/v1/tax/transactions/:id/reverse`).
4. **Period Tax Liability Reporting & Compliance Export (`GET /api/v1/tax/reports/summary`, `GET /api/v1/tax/reports/export`):**
   - Summarizes output tax, recoverable input tax, withholding tax, net payable/refundable tax, and exempt turnover by jurisdiction/code and supports audited CSV exports (`finance.tax.export`).
5. **Multi-Tenant `FORCE ROW LEVEL SECURITY` & Append-Only Audit:**
   - All 11 Phase 35 tables enforce `FORCE ROW LEVEL SECURITY` scoped by `organization_id = app.current_organization_id()` alongside immutable `tax_audit_events`.
