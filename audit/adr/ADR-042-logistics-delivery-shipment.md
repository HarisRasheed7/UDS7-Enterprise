# ADR-042 — Logistics, Delivery Orders & Shipment Tracking

- **Status:** Accepted
- **Date:** 2027-01-01
- **Phase:** Phase 44 — Logistics, Delivery, and Shipment Tracking
- **Authority:** `docs/PHASES.md` (Phase 44), `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` (Sec 26), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 27), `docs/features/25-FEATURE-SPECIFICATION.md` (Sec 46), `ADR-023`

---

## 1. Context & Architectural Principles

Phase 44 coordinates outbound fulfillment, picking/packing staging, partial and full shipments, route and carrier selection, tracking events, proof of delivery (POD), failed-delivery exception recovery, and sales return handoffs while maintaining strict inventory and order consistency.

Key architectural invariants:

1. **Sales & Inventory Consistency on Dispatch:** Shipments (`log_shipments`, `log_shipment_lines`) stage picking and packing (`DRAFT -> PICKING -> PACKED`) without prematurely deducting stock. Upon authorized dispatch (`DISPATCHED`), logistics invokes `salesService.createDeliveryInTx` inside the exact same PostgreSQL transaction (when linked to a `sales_order_id`), issuing inventory, updating `sales_order_lines.delivered_qty` and `sales_orders.status` (`PARTIALLY_FULFILLED` / `FULFILLED`), and linking `sales_delivery_id`. Partial shipments track line quantities cleanly and reject over-shipment beyond remaining order balance.
2. **Integration-Framework Carrier Sync (Zero Module Secret Storage):** Carrier definitions (`log_carriers`) never store API tokens, client secrets, or credentials. External carrier integration uses an opaque `integration_connector_key` and enqueues retryable outbox events (`LOGISTICS.CARRIER.DISPATCH_REQUESTED`) via `TenantOutboxRunner`, isolating core ERP transactions from third-party downtime while supporting idempotent dispatch retries (`carrier-retry`).
3. **Proof of Delivery, Failed Delivery & Return Handoff:** Recording a `DELIVERED_FULL` or `DELIVERED_PARTIAL` POD transitions the shipment and linked `sales_deliveries.status` to `DELIVERED` while enforcing Maker-Checker separation (`SOD_LOGISTICS_DELIVERY_HANDOFF`) when desired between dispatcher and POD confirmer. A `REFUSED` or `UNDELIVERABLE` outcome transitions the shipment to `FAILED_DELIVERY`, enabling a controlled return handoff (`salesService.createSalesReturnInTx`) to restore inventory without corrupting history.
4. **Cancellation Guards:** Only un-dispatched shipments (`DRAFT`, `PICKING`, `PACKED`) can be cancelled; dispatched shipments must be resolved via delivery POD or failed-delivery return handoff.
5. **Multi-Tenant Isolation & Precision:** All 9 PostgreSQL logistics tables enforce `FORCE ROW LEVEL SECURITY` scoped by `app.current_organization_id()`, `'PKR'` shipping charges (`NUMERIC(20, 4)`), and an append-only immutable `log_audit_events` ledger.
