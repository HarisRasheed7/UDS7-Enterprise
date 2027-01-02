/**
 * Canonical frontend application route registry.
 * Labels and metadata stay decoupled from business logic; permission keys gate visibility only
 * (server endpoints enforce authoritative RBAC/ABAC/SoD rules).
 */

export const PUBLIC_AUTH_ROUTES = Object.freeze([
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-email'
]);

export const ROUTE_CATALOG = Object.freeze([
  {
    path: '/',
    title: 'Workspace Overview',
    section: 'Workspace',
    description: 'Role-aware tenant overview, active scope status, and operational shortcuts.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: []
  },
  {
    path: '/organization',
    title: 'Organization Hierarchy',
    section: 'Enterprise Setup',
    description: 'Manage companies, branches, departments, locations, and fiscal calendars.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: [
      'organization.companies.view',
      'organization.branches.view',
      'organization.departments.view',
      'organization.locations.view',
      'organization.fiscal.view'
    ]
  },
  {
    path: '/organization/new',
    title: 'Provision Organization',
    section: 'Enterprise Setup',
    description: 'Create a new tenant workspace with default company, HQ branch, and owner roles.',
    requiresAuth: true,
    requiresOrg: false,
    anyPermissions: []
  },
  {
    path: '/organization/companies',
    title: 'Companies',
    section: 'Enterprise Setup',
    description: 'Legal entities configured within the active organization.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['organization.companies.view']
  },
  {
    path: '/access-control',
    title: 'Roles & Access Control',
    section: 'Administration',
    description: 'Inspect roles, dot-notation permissions, ABAC scopes, and SoD policies.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['users.roles.view', 'users.permissions.preview']
  },
  {
    path: '/audit-logs',
    title: 'Audit Trail & Retention',
    section: 'Administration',
    description: 'Inspect immutable business change history, correlation IDs, and retention.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['audit.logs.view']
  },
  {
    path: '/settings',
    title: 'Organization Settings',
    section: 'Administration',
    description:
      'Configure base currency, fiscal year start, localization, and multi-company mode.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['organization.settings.view']
  },
  {
    path: '/settings/security',
    title: 'Account Security',
    section: 'Administration',
    description: 'Manage active sessions, password rotation, and TOTP MFA configuration.',
    requiresAuth: true,
    requiresOrg: false,
    anyPermissions: []
  },
  {
    path: '/design-system',
    title: 'Design System & Themes',
    section: 'Administration',
    description:
      'Interactive showcase of UI primitives, accessibility states, motion, and 10 themes.',
    requiresAuth: false,
    requiresOrg: false,
    anyPermissions: []
  },
  {
    path: '/modules/finance',
    title: 'Finance & Accounting',
    section: 'Operations',
    description: 'General ledger journals, approvals, payments, and period close.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['finance.journal.view']
  },
  {
    path: '/inventory',
    title: 'Inventory Transaction Engine',
    section: 'Operations',
    description:
      'Atomic stock receipts, issues, transfers, reservations, SoD adjustments, period locks, and reconciliation.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['inventory.stock.view']
  },
  {
    path: '/warehouses',
    title: 'Warehouse & Location Management',
    section: 'Operations',
    description:
      'Physical warehouses, hierarchical storage bins, scoped access grants, in-transit transfers, and lot/serial traceability.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['warehouse.catalog.view']
  },
  {
    path: '/purchasing',
    title: 'Purchasing & Procurement',
    section: 'Operations',
    description:
      'Purchase requisitions, supplier-term purchase orders, SoD approvals, discrepancy goods receipts, returns, and AP handoffs.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['purchase.order.view', 'purchase.requisition.view']
  },
  {
    path: '/suppliers',
    title: 'Supplier Relationship & Governance',
    section: 'Operations',
    description:
      'Supplier onboarding approvals, credit holds, restricted banking access, catalog pricing, compliance, and live scorecards.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['suppliers.profile.view']
  },
  {
    path: '/sales',
    title: 'Sales Order & Fulfillment Management',
    section: 'Operations',
    description:
      'Quotations, sales orders, discount approvals, inventory reservations, partial/full deliveries, sales returns, and AR handoffs.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['sales.order.view', 'sales.quotation.view']
  },
  {
    path: '/pos',
    title: 'Point of Sale (POS) Terminal',
    section: 'Operations',
    description:
      'Cashier shifts, barcode lookup, touch checkout, split payments, peripherals/print fallback, terminal bridge, offline queueing, and multi-register store EOD reconciliation.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['pos.sale.view', 'pos.register.view', 'pos.session.view']
  },
  {
    path: '/crm',
    title: 'Customer Relationship Management (CRM)',
    section: 'Operations',
    description:
      'Leads, duplicate-safe customer conversion, contacts & consent governance, opportunities, activities, segmentation, and sales handoffs.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['crm.lead.view', 'crm.contact.view', 'crm.opportunity.view']
  },
  {
    path: '/accounting',
    title: 'Accounting Core & General Ledger',
    section: 'Operations',
    description:
      'Chart of Accounts, fiscal periods, FX rates, posting rules, double-entry journals, reversals, and Trial Balance.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['finance.journal.view', 'finance.coa.view', 'finance.ledger.view']
  },
  {
    path: '/receivables',
    title: 'Accounts Receivable & Collections',
    section: 'Operations',
    description:
      'Customer invoices, idempotent receipts, partial allocations, credit notes, aging, disputes, and GL reconciliation.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['finance.ar.view', 'finance.ar.invoice_manage', 'finance.ar.receipt_post']
  },
  {
    path: '/payables',
    title: 'Accounts Payable & Supplier Payments',
    section: 'Operations',
    description:
      'Supplier bills, 3-way matching, holds, payment schedules, maker-checker payments, debit notes, AP aging, and GL reconciliation.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['finance.ap.view', 'finance.ap.bill_manage', 'finance.ap.payment_create']
  },
  {
    path: '/banking',
    title: 'Cash, Banking & Payment Instruments',
    section: 'Operations',
    description:
      'Cash/bank accounts, checks & payment instruments, deposits, withdrawals, transfers, external provider settlements, and bank reconciliations.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: [
      'finance.banking.view',
      'finance.banking.account_manage',
      'finance.banking.tx_create'
    ]
  },
  {
    path: '/expenses',
    title: 'Expense Management & Reimbursements',
    section: 'Operations',
    description:
      'Expense categories, cost centers, claims, mileage, receipt verification, employee advances, reimbursements, and GL reconciliation.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: [
      'finance.expenses.view',
      'finance.expenses.claim_manage',
      'finance.expenses.reimburse'
    ]
  },
  {
    path: '/budgeting',
    title: 'Budgeting & Cost Controls',
    section: 'Operations',
    description:
      'Multi-dimensional budgets, governed version approvals, controlled revisions, explicit WARN/BLOCK policies, Actual-vs-Budget variance, and forecasts.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: [
      'finance.budgeting.view',
      'finance.budgeting.manage',
      'finance.budgeting.policy_manage'
    ]
  },
  {
    path: '/tax',
    title: 'Tax Configuration & Tax Processing',
    section: 'Operations',
    description:
      'Tax jurisdictions, configurable tax codes, effective-dated rate versions, compound tax groups, maker-checker exemptions, immutable GL postings, and liability reports.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['finance.tax.view', 'finance.tax.config_manage', 'finance.tax.calculate']
  },
  {
    path: '/hr',
    title: 'HR & Employee Records',
    section: 'Operations',
    description:
      'Employee master directory, positions, skills, field-level privacy controls, PKR compensation contracts, and SoD lifecycle workflows.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: [
      'hr.employees.basic_view',
      'hr.employees.manage',
      'hr.employees.lifecycle_manage'
    ]
  },
  {
    path: '/attendance',
    title: 'Attendance, Leave & Scheduling',
    section: 'Operations',
    description:
      'Day and overnight shifts, schedules, holiday calendars, attendance capture, overlap-checked leave approvals, and locked payroll snapshots.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['hr.attendance.view', 'hr.attendance.manage', 'hr.leave.manage']
  },
  {
    path: '/payroll',
    title: 'Payroll Management & Payslips',
    section: 'Operations',
    description:
      'Configurable salary structures, loans, pay periods, SoD payroll calculation/approval/posting/payment, and PDF payslips.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['hr.payroll.view', 'hr.payroll.config_manage', 'hr.payroll.calculate']
  },
  {
    path: '/manufacturing',
    title: 'Manufacturing & Material Requirements Planning',
    section: 'Operations',
    description:
      'Work centers, routings, production orders, material reservations & substitutions, rework, finished-goods receipts, WIP GL accounting, and MRP.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: [
      'mfg.manufacturing.view',
      'mfg.config.manage',
      'mfg.order.manage',
      'mfg.mrp.run'
    ]
  },
  {
    path: '/bom',
    title: 'Bill of Materials & Product Structures',
    section: 'Operations',
    description:
      'Versioned BOM headers, effective-dated revisions, scrap & yield factors, alternative substitutes, cycle protection, and multi-level explosion rollups.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['bom.bom.view', 'bom.bom.manage', 'bom.bom.explode']
  },
  {
    path: '/planning',
    title: 'Production Planning & Finite Scheduling',
    section: 'Operations',
    description:
      'Demand forecasts, work-center capacity calendars, finite capacity scheduling, bottlenecks, rescheduling, and controlled MO releases.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: [
      'planning.schedule.view',
      'planning.schedule.manage',
      'planning.schedule.approve'
    ]
  },
  {
    path: '/quality',
    title: 'Quality Management & Inspection Controls',
    section: 'Operations',
    description:
      'Inspection plans, tolerance checkpoints, sampling evaluations, SoD disposition, quality holds, NCRs, CAPAs, and COA traceability.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['quality.quality.view', 'quality.plan.manage', 'quality.inspection.execute']
  },
  {
    path: '/supply-chain',
    title: 'Supply Chain Management & Replenishment',
    section: 'Operations',
    description:
      'Multi-location safety stock, reorder point and EOQ policies, explainable replenishment simulations, supplier scorecards, and supply risk tracking.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['scm.supply_chain.view', 'scm.policy.manage', 'scm.plan.run']
  },
  {
    path: '/logistics',
    title: 'Logistics, Delivery & Shipment Tracking',
    section: 'Operations',
    description:
      'Pick/pack staging, dispatch handoffs into Sales & Inventory, carrier integration, live tracking timelines, Proof of Delivery, and failed delivery return recovery.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: [
      'logistics.logistics.view',
      'logistics.shipment.create',
      'logistics.shipment.dispatch'
    ]
  },
  {
    path: '/fleet',
    title: 'Fleet Management',
    section: 'Operations',
    description:
      'Vehicle registry, configurable jurisdiction compliance, restricted driver/location controls, trip mileage, fuel & operating costs in PKR, inspections & maintenance schedules.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['fleet.fleet.view', 'fleet.vehicle.manage', 'fleet.trip.manage']
  },
  {
    path: '/modules/inventory',
    title: 'Inventory & Stock',
    section: 'Operations',
    description: 'Warehouse balances, stock adjustments, and location movements.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['inventory.stock.view']
  },
  {
    path: '/modules/procurement',
    title: 'Purchasing & Orders',
    section: 'Operations',
    description: 'Purchase orders, supplier workflows, and maker-checker approvals.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['purchase.order.view']
  },
  {
    path: '/master-data',
    title: 'Master & Reference Data',
    section: 'Master Data',
    description:
      'Currencies, tax profiles, payment terms, units of measure, brands, and categories.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: [
      'master_data.reference.view',
      'products.catalog.view',
      'customers.profile.view',
      'suppliers.profile.view'
    ]
  },
  {
    path: '/master-data/products',
    title: 'Products & Services Catalog',
    section: 'Master Data',
    description:
      'Manage shared products, services, variants, barcodes, and pricing/cost permissions.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['products.catalog.view']
  },
  {
    path: '/master-data/customers',
    title: 'Customers Directory',
    section: 'Master Data',
    description:
      'Customer master records, credit limits, contacts, and billing/shipping addresses.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['customers.profile.view']
  },
  {
    path: '/master-data/suppliers',
    title: 'Suppliers Directory',
    section: 'Master Data',
    description: 'Supplier master records, payment terms, lead times, contacts, and addresses.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['suppliers.profile.view']
  },
  {
    path: '/documents',
    title: 'Documents & Attachments',
    section: 'Operations',
    description:
      'Tenant-isolated document library with folders, versioning, malware quarantine, retention, and record linking.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['documents.file.view']
  },
  {
    path: '/configuration',
    title: 'Configuration & Registry',
    section: 'Security & Administration',
    description:
      'Scoped settings precedence inspector, module enablement DAG, feature flags, and atomic numbering series.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['system.settings.view']
  },
  {
    path: '/customization',
    title: 'Custom Fields & Forms',
    section: 'Security & Administration',
    description:
      'Define typed custom fields, sandboxed formulas, metadata form layouts, visibility permissions, and schema evolution.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['customization.fields.view']
  },
  {
    path: '/workflows',
    title: 'Workflow & Approvals',
    section: 'Administration',
    description:
      'Approval inbox, versioned workflow state machines, maker-checker rules, delegations, and authority limits.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: [
      'workflow.approvals.view',
      'workflow.definitions.view',
      'workflow.instances.view'
    ]
  },
  {
    path: '/notifications',
    title: 'Notifications & Alerts',
    section: 'Administration',
    description:
      'In-app Notification Center, category/channel preferences, templates, event rules, and delivery failure retries.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['notifications.inbox.view']
  },
  {
    path: '/jobs',
    title: 'Background Jobs & Workers',
    section: 'Administration',
    description:
      'Asynchronous job queues, recurring schedules, retry/backoff policies, idempotency locks, and dead-letter recovery.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['jobs.queue.view']
  },
  {
    path: '/search',
    title: 'Universal Search & Discovery',
    section: 'Workspace',
    description:
      'Permission-aware cross-module search, saved favorites, recently accessed records, and search index health.',
    requiresAuth: true,
    requiresOrg: true,
    anyPermissions: ['search.global.query']
  },
  {
    path: '/login',
    title: 'Sign In',
    section: 'Authentication',
    requiresAuth: false,
    requiresOrg: false,
    anyPermissions: []
  },
  {
    path: '/register',
    title: 'Create Account',
    section: 'Authentication',
    requiresAuth: false,
    requiresOrg: false,
    anyPermissions: []
  },
  {
    path: '/forgot-password',
    title: 'Forgot Password',
    section: 'Authentication',
    requiresAuth: false,
    requiresOrg: false,
    anyPermissions: []
  },
  {
    path: '/reset-password',
    title: 'Reset Password',
    section: 'Authentication',
    requiresAuth: false,
    requiresOrg: false,
    anyPermissions: []
  },
  {
    path: '/verify-email',
    title: 'Verify Email',
    section: 'Authentication',
    requiresAuth: false,
    requiresOrg: false,
    anyPermissions: []
  }
]);

export function isPublicAuthRoute(pathname) {
  if (!pathname) return false;
  return PUBLIC_AUTH_ROUTES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export function findRouteMeta(pathname) {
  if (!pathname) return null;
  const exact = ROUTE_CATALOG.find((item) => item.path === pathname);
  if (exact) return exact;
  if (pathname.startsWith('/organization/companies/')) {
    return {
      path: pathname,
      title: 'Company Detail',
      section: 'Enterprise Setup',
      description: 'Inspect legal entity configuration and assigned branch scope.',
      requiresAuth: true,
      requiresOrg: true,
      anyPermissions: ['organization.companies.view']
    };
  }
  return null;
}
