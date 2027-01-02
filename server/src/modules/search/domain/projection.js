'use strict';

const { PERMISSIONS } = require('@platform/shared');

function sanitizeActionUrl(url, fallback = '/') {
  const candidate = typeof url === 'string' ? url.trim() : '';
  if (!candidate || !candidate.startsWith('/') || candidate.startsWith('//')) {
    return fallback;
  }
  return candidate.slice(0, 300);
}

function clamp(text, maxLen = 250) {
  if (text === null || text === undefined) return null;
  const cleaned = String(text).replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3)}...` : cleaned;
}

function buildProductProjection(row) {
  // Never expose standard_cost / cost_override in shared search text or metadata
  return {
    entityType: 'PRODUCT',
    entityId: row.id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    ownerUserId: row.created_by || null,
    title: clamp(row.name, 255) || row.sku,
    subtitle: clamp(`${row.sku} · ${row.product_type || 'PRODUCT'} · ${row.status}`, 300),
    identifier: clamp(row.sku, 120),
    category: clamp(row.product_type || 'PRODUCT', 80),
    status: row.status || 'ACTIVE',
    searchableText:
      clamp(
        [row.sku, row.name, row.product_type, row.description].filter(Boolean).join(' '),
        2000
      ) || '',
    requiredPermission: PERMISSIONS.PRODUCTS_CATALOG_VIEW,
    sensitivityLevel: 'NORMAL',
    actionUrl: sanitizeActionUrl('/master-data/products'),
    metadata: {
      sku: row.sku,
      productType: row.product_type || null,
      currencyCode: row.currency_code || 'PKR'
    },
    entityUpdatedAt: row.updated_at || new Date()
  };
}

function buildCustomerProjection(row) {
  return {
    entityType: 'CUSTOMER',
    entityId: row.id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    ownerUserId: row.created_by || null,
    title: clamp(row.name, 255) || row.customer_code,
    subtitle: clamp(
      `${row.customer_code} · ${row.customer_group || row.customer_type || 'CUSTOMER'}`,
      300
    ),
    identifier: clamp(row.customer_code, 120),
    category: clamp(row.customer_group || row.customer_type || 'CUSTOMER', 80),
    status: row.status || 'ACTIVE',
    searchableText:
      clamp(
        [row.customer_code, row.name, row.customer_group, row.email].filter(Boolean).join(' '),
        2000
      ) || '',
    requiredPermission: PERMISSIONS.CUSTOMERS_PROFILE_VIEW,
    sensitivityLevel: 'NORMAL',
    actionUrl: sanitizeActionUrl('/master-data/customers'),
    metadata: {
      customerCode: row.customer_code,
      customerType: row.customer_type || null
    },
    entityUpdatedAt: row.updated_at || new Date()
  };
}

function buildSupplierProjection(row) {
  return {
    entityType: 'SUPPLIER',
    entityId: row.id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    ownerUserId: row.created_by || null,
    title: clamp(row.name, 255) || row.supplier_code,
    subtitle: clamp(
      `${row.supplier_code} · ${row.supplier_category || row.supplier_type || 'SUPPLIER'}`,
      300
    ),
    identifier: clamp(row.supplier_code, 120),
    category: clamp(row.supplier_category || row.supplier_type || 'SUPPLIER', 80),
    status: row.status || 'ACTIVE',
    searchableText:
      clamp(
        [row.supplier_code, row.name, row.supplier_category, row.email].filter(Boolean).join(' '),
        2000
      ) || '',
    requiredPermission: PERMISSIONS.SUPPLIERS_PROFILE_VIEW,
    sensitivityLevel: 'NORMAL',
    actionUrl: sanitizeActionUrl('/master-data/suppliers'),
    metadata: {
      supplierCode: row.supplier_code,
      supplierType: row.supplier_type || null
    },
    entityUpdatedAt: row.updated_at || new Date()
  };
}

function buildDocumentProjection(row) {
  const isRestricted = row.visibility_scope === 'RESTRICTED' || row.scan_status === 'QUARANTINED';
  const tags = Array.isArray(row.tags) ? row.tags : [];

  return {
    entityType: 'DOCUMENT',
    entityId: row.id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    ownerUserId: row.uploaded_by || null,
    title: clamp(row.title, 255) || clamp(row.original_filename, 255) || 'Document',
    subtitle: clamp(
      isRestricted
        ? `${row.category || 'GENERAL'} · Restricted Access`
        : `${row.original_filename || ''} · ${row.category || 'GENERAL'}`,
      300
    ),
    identifier: clamp(row.original_filename, 120),
    category: clamp(row.category || 'GENERAL', 80),
    status: row.status || 'ACTIVE',
    searchableText:
      clamp(
        isRestricted
          ? [row.title, row.category].filter(Boolean).join(' ')
          : [row.title, row.original_filename, row.category, row.description, ...tags]
              .filter(Boolean)
              .join(' '),
        2000
      ) || '',
    requiredPermission: isRestricted
      ? PERMISSIONS.DOCUMENTS_ADMIN_MANAGE
      : PERMISSIONS.DOCUMENTS_FILE_VIEW,
    sensitivityLevel: isRestricted ? 'RESTRICTED' : 'NORMAL',
    actionUrl: sanitizeActionUrl('/documents'),
    metadata: {
      category: row.category || 'GENERAL',
      visibilityScope: row.visibility_scope || 'ORGANIZATION',
      scanStatus: row.scan_status || 'PENDING'
    },
    entityUpdatedAt: row.updated_at || new Date()
  };
}

function buildWorkflowDefinitionProjection(row) {
  return {
    entityType: 'WORKFLOW_DEFINITION',
    entityId: row.id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    ownerUserId: row.created_by || null,
    title: clamp(row.name, 255) || row.code,
    subtitle: clamp(`${row.code} · ${row.entity_type || 'WORKFLOW'}`, 300),
    identifier: clamp(row.code, 120),
    category: clamp(row.entity_type || 'WORKFLOW', 80),
    status: row.status || 'ACTIVE',
    searchableText:
      clamp(
        [row.code, row.name, row.entity_type, row.description].filter(Boolean).join(' '),
        2000
      ) || '',
    requiredPermission: PERMISSIONS.WORKFLOW_DEFINITIONS_VIEW,
    sensitivityLevel: 'NORMAL',
    actionUrl: sanitizeActionUrl('/workflows'),
    metadata: { code: row.code, entityType: row.entity_type },
    entityUpdatedAt: row.updated_at || new Date()
  };
}

function buildWorkflowInstanceProjection(row) {
  return {
    entityType: 'WORKFLOW_INSTANCE',
    entityId: row.id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    ownerUserId: row.initiated_by || null,
    title: clamp(`${row.entity_type} · ${row.current_state}`, 255),
    subtitle: clamp(`Workflow Status: ${row.status}`, 300),
    identifier: clamp(row.entity_id, 120),
    category: clamp(row.entity_type || 'WORKFLOW', 80),
    status: row.status || 'IN_PROGRESS',
    searchableText:
      clamp(
        [row.entity_type, row.current_state, row.status, row.entity_id].filter(Boolean).join(' '),
        2000
      ) || '',
    requiredPermission: PERMISSIONS.WORKFLOW_INSTANCES_VIEW,
    sensitivityLevel: 'NORMAL',
    actionUrl: sanitizeActionUrl('/workflows'),
    metadata: { currentState: row.current_state, status: row.status },
    entityUpdatedAt: row.updated_at || new Date()
  };
}

function buildCompanyProjection(row) {
  return {
    entityType: 'COMPANY',
    entityId: row.id,
    companyId: row.id,
    branchId: null,
    ownerUserId: null,
    title: clamp(row.name, 255) || row.code,
    subtitle: clamp(`${row.code} · Legal Entity (${row.default_currency || 'PKR'})`, 300),
    identifier: clamp(row.code, 120),
    category: 'ORGANIZATION',
    status: row.status || 'ACTIVE',
    searchableText:
      clamp([row.code, row.name, row.legal_name].filter(Boolean).join(' '), 2000) || '',
    requiredPermission: PERMISSIONS.ORGANIZATION_COMPANIES_VIEW,
    sensitivityLevel: 'NORMAL',
    actionUrl: sanitizeActionUrl(`/organization/companies/${row.id}`, '/organization'),
    metadata: { code: row.code },
    entityUpdatedAt: row.updated_at || new Date()
  };
}

function buildBranchProjection(row) {
  return {
    entityType: 'BRANCH',
    entityId: row.id,
    companyId: row.company_id || null,
    branchId: row.id,
    ownerUserId: null,
    title: clamp(row.name, 255) || row.code,
    subtitle: clamp(`${row.code} · Branch`, 300),
    identifier: clamp(row.code, 120),
    category: 'ORGANIZATION',
    status: row.status || 'ACTIVE',
    searchableText: clamp([row.code, row.name].filter(Boolean).join(' '), 2000) || '',
    requiredPermission: PERMISSIONS.ORGANIZATION_BRANCHES_VIEW,
    sensitivityLevel: 'NORMAL',
    actionUrl: sanitizeActionUrl('/organization'),
    metadata: { code: row.code },
    entityUpdatedAt: row.updated_at || new Date()
  };
}

function buildJobProjection(row) {
  return {
    entityType: 'BACKGROUND_JOB',
    entityId: row.id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    ownerUserId: row.requested_by_user_id || null,
    title: clamp(`${row.job_type} (${row.status})`, 255),
    subtitle: clamp(`Queue: ${row.queue_name} · Worker: ${row.service_identity}`, 300),
    identifier: clamp(row.id, 120),
    category: clamp(row.queue_name || 'DEFAULT', 80),
    status: row.status || 'QUEUED',
    searchableText:
      clamp(
        [row.job_type, row.queue_name, row.service_identity, row.status].filter(Boolean).join(' '),
        2000
      ) || '',
    requiredPermission: PERMISSIONS.JOBS_QUEUE_VIEW,
    sensitivityLevel: 'NORMAL',
    actionUrl: sanitizeActionUrl('/jobs'),
    metadata: { queueName: row.queue_name, status: row.status },
    entityUpdatedAt: row.updated_at || new Date()
  };
}

/**
 * Permission-aware Command Center catalog (`docs/26` Sec 154–155).
 * Returns canonical quick actions and workspace launchers gated by live RBAC authorization.
 */
function buildCommandCenterCatalog() {
  return [
    {
      id: 'action-create-product',
      kind: 'QUICK_CREATE',
      label: 'Create Product',
      description: 'Add a catalog product, service, barcode, or pricing item',
      href: '/master-data/products',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.PRODUCTS_CATALOG_CREATE
    },
    {
      id: 'action-create-customer',
      kind: 'QUICK_CREATE',
      label: 'Create Customer',
      description: 'Register a customer account, credit limit, and tax profile',
      href: '/master-data/customers',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.CUSTOMERS_PROFILE_CREATE
    },
    {
      id: 'action-create-supplier',
      kind: 'QUICK_CREATE',
      label: 'Create Supplier',
      description: 'Onboard a vendor with payment terms and lead time',
      href: '/master-data/suppliers',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.SUPPLIERS_PROFILE_CREATE
    },
    {
      id: 'action-upload-document',
      kind: 'QUICK_CREATE',
      label: 'Upload Document',
      description: 'Upload and link a versioned attachment to tenant storage',
      href: '/documents',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.DOCUMENTS_FILE_UPLOAD
    },
    {
      id: 'action-manage-workflows',
      kind: 'COMMAND',
      label: 'Manage Workflows & Approvals',
      description: 'Inspect pending approvals, rules, delegations, and escalations',
      href: '/workflows',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.WORKFLOW_APPROVALS_VIEW
    },
    {
      id: 'action-enqueue-job',
      kind: 'QUICK_CREATE',
      label: 'Enqueue Background Job',
      description: 'Submit an asynchronous report, sync, or maintenance job',
      href: '/jobs',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.JOBS_QUEUE_ENQUEUE
    },
    {
      id: 'action-open-search',
      kind: 'NAVIGATION',
      label: 'Open Global Search Hub',
      description: 'Search records across modules with filters, favorites, and recents',
      href: '/search',
      sectionLabel: 'Discovery',
      requiredPermission: PERMISSIONS.SEARCH_GLOBAL_QUERY
    },
    {
      id: 'action-open-notifications',
      kind: 'NAVIGATION',
      label: 'Open Notification Center',
      description: 'Review unread alerts, preferences, and delivery diagnostics',
      href: '/notifications',
      sectionLabel: 'Communications',
      requiredPermission: PERMISSIONS.NOTIFICATIONS_INBOX_VIEW
    },
    {
      id: 'action-rebuild-search-index',
      kind: 'ADMIN_COMMAND',
      label: 'Rebuild Search Index',
      description: 'Inspect sync checkpoints and reconcile tenant search projections',
      href: '/search',
      sectionLabel: 'Administration',
      requiredPermission: PERMISSIONS.SEARCH_INDEX_MANAGE
    },
    {
      id: 'action-inspect-roles',
      kind: 'NAVIGATION',
      label: 'Inspect Roles & Access Control',
      description: 'Audit permissions, ABAC scopes, and SoD policies',
      href: '/access-control',
      sectionLabel: 'Administration',
      requiredPermission: PERMISSIONS.USERS_ROLES_VIEW
    },
    {
      id: 'action-open-inventory',
      kind: 'NAVIGATION',
      label: 'Open Inventory Transaction Engine',
      description:
        'Manage stock balances, receipts, issues, transfers, reservations, and adjustments',
      href: '/inventory',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.INVENTORY_STOCK_VIEW
    },
    {
      id: 'action-post-stock-receipt',
      kind: 'QUICK_CREATE',
      label: 'Post Stock Receipt',
      description: 'Receive stock into a location with UOM conversion and cost tracking',
      href: '/inventory',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.INVENTORY_TRANSACTIONS_RECEIVE
    },
    {
      id: 'action-open-warehouses',
      kind: 'NAVIGATION',
      label: 'Open Warehouse & Bin Management',
      description:
        'Manage warehouses, storage bins, operator access, in-transit transfers, and lot/serial traceability',
      href: '/warehouses',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.WAREHOUSE_CATALOG_VIEW
    },
    {
      id: 'action-open-purchasing',
      kind: 'NAVIGATION',
      label: 'Open Purchasing & Procurement',
      description:
        'Manage purchase requisitions, POs, maker-checker approvals, goods receipts, returns, and AP handoffs',
      href: '/purchasing',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.PURCHASE_ORDER_VIEW
    },
    {
      id: 'action-create-purchase-order',
      kind: 'QUICK_CREATE',
      label: 'Create Purchase Order',
      description: 'Draft a supplier purchase order with commercial terms and expected delivery',
      href: '/purchasing',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.PURCHASE_ORDER_CREATE
    },
    {
      id: 'action-open-suppliers',
      kind: 'NAVIGATION',
      label: 'Open Supplier Governance & Scorecards',
      description:
        'Manage supplier onboarding approvals, restricted banking, credit holds, catalog pricing, compliance, and KPIs',
      href: '/suppliers',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.SUPPLIERS_PROFILE_VIEW
    },
    {
      id: 'action-open-sales',
      kind: 'NAVIGATION',
      label: 'Open Sales Orders & Fulfillment',
      description:
        'Manage quotations, sales orders, stock reservations, partial/full deliveries, returns, and AR handoffs',
      href: '/sales',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.SALES_ORDER_VIEW
    },
    {
      id: 'action-create-sales-order',
      kind: 'QUICK_CREATE',
      label: 'Create Sales Order',
      description:
        'Draft a customer sales order with catalog pricing, discounts, and reservation confirmation',
      href: '/sales',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.SALES_ORDER_CREATE
    },
    {
      id: 'action-open-pos',
      kind: 'NAVIGATION',
      label: 'Open Point of Sale (POS) Terminal',
      description:
        'Run fast barcode/touch checkout, split tenders, hold/recall carts, shift drawers, voids, and refunds',
      href: '/pos',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.POS_SALE_VIEW
    },
    {
      id: 'action-start-pos-shift',
      kind: 'QUICK_CREATE',
      label: 'Open POS Register Shift',
      description: 'Start a cashier register session with opening float and begin POS billing',
      href: '/pos',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.POS_SESSION_OPEN
    },
    {
      id: 'action-open-crm',
      kind: 'NAVIGATION',
      label: 'Open Customer Relationship Management (CRM)',
      description:
        'Manage leads, duplicate-safe customer conversions, opportunities, activities, consent, and sales handoffs',
      href: '/crm',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.CRM_LEAD_VIEW
    },
    {
      id: 'action-create-crm-lead',
      kind: 'QUICK_CREATE',
      label: 'Capture New CRM Lead',
      description: 'Register a commercial prospect lead with consent and duplicate verification',
      href: '/crm',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.CRM_LEAD_MANAGE
    },
    {
      id: 'action-open-accounting',
      kind: 'NAVIGATION',
      label: 'Open Accounting & General Ledger',
      description:
        'Manage Chart of Accounts, fiscal periods, double-entry journals, reversals, and Trial Balance',
      href: '/accounting',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.FINANCE_JOURNAL_VIEW
    },
    {
      id: 'action-create-journal-entry',
      kind: 'QUICK_CREATE',
      label: 'Draft Double-Entry Journal',
      description: 'Create a balanced multi-line General Ledger journal entry',
      href: '/accounting',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.FINANCE_JOURNAL_CREATE
    },
    {
      id: 'action-open-receivables',
      kind: 'NAVIGATION',
      label: 'Open Accounts Receivable & Collections',
      description:
        'Manage customer invoices, receipts, partial allocations, credit notes, aging, and GL reconciliation',
      href: '/receivables',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.FINANCE_AR_VIEW
    },
    {
      id: 'action-create-ar-receipt',
      kind: 'QUICK_CREATE',
      label: 'Record Customer Receipt',
      description: 'Post an idempotent customer payment and allocate across open AR invoices',
      href: '/receivables',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.FINANCE_AR_RECEIPT_POST
    },
    {
      id: 'action-open-payables',
      kind: 'NAVIGATION',
      label: 'Open Accounts Payable & Supplier Payments',
      description:
        'Manage supplier bills, 3-way matching, holds, payment runs, debit notes, aging, and GL reconciliation',
      href: '/payables',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.FINANCE_AP_VIEW
    },
    {
      id: 'action-create-ap-bill',
      kind: 'QUICK_CREATE',
      label: 'Enter Supplier AP Bill',
      description: 'Create a supplier AP bill with duplicate invoice detection and 3-way matching',
      href: '/payables',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.FINANCE_AP_BILL_MANAGE
    },
    {
      id: 'action-open-banking',
      kind: 'NAVIGATION',
      label: 'Open Cash, Banking & Reconciliation',
      description:
        'Manage cash/bank accounts, payment instruments, transfers, provider settlements, and bank reconciliations',
      href: '/banking',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.FINANCE_BANKING_VIEW
    },
    {
      id: 'action-create-bank-tx',
      kind: 'QUICK_CREATE',
      label: 'Record Cash or Bank Movement',
      description: 'Prepare an idempotent cash/bank deposit, withdrawal, transfer, or settlement',
      href: '/banking',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.FINANCE_BANKING_TX_CREATE
    },
    {
      id: 'action-open-expenses',
      kind: 'NAVIGATION',
      label: 'Open Expense Management & Reimbursements',
      description:
        'Manage expense claims, mileage, receipts, employee advances, reimbursements, and GL reconciliation',
      href: '/expenses',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.FINANCE_EXPENSES_VIEW
    },
    {
      id: 'action-create-expense-claim',
      kind: 'QUICK_CREATE',
      label: 'Submit Expense Claim',
      description: 'Create and submit an expense or mileage claim with category caps and receipts',
      href: '/expenses',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.FINANCE_EXPENSES_CLAIM_MANAGE
    },
    {
      id: 'action-open-budgeting',
      kind: 'NAVIGATION',
      label: 'Open Budgeting & Cost Controls',
      description:
        'Manage multi-dimensional budgets, versions, WARN/BLOCK policies, Actual-vs-Budget variance, and forecast scenarios',
      href: '/budgeting',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.FINANCE_BUDGETING_VIEW
    },
    {
      id: 'action-create-budget',
      kind: 'QUICK_CREATE',
      label: 'Create Budget Baseline',
      description: 'Configure a new annual, departmental, cost-center, or project budget baseline',
      href: '/budgeting',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.FINANCE_BUDGETING_MANAGE
    },
    {
      id: 'action-open-tax',
      kind: 'NAVIGATION',
      label: 'Open Tax Configuration & Processing',
      description:
        'Configure jurisdictions, tax codes, effective-dated rates, compound groups, exemptions, and statutory tax reports',
      href: '/tax',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.FINANCE_TAX_VIEW
    },
    {
      id: 'action-calculate-tax',
      kind: 'QUICK_CREATE',
      label: 'Calculate & Post Tax Transaction',
      description:
        'Evaluate inclusive, exclusive, compound, or exempt tax breakdowns and post to GL',
      href: '/tax',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.FINANCE_TAX_CALCULATE
    },
    {
      id: 'action-open-hr',
      kind: 'NAVIGATION',
      label: 'Open HR & Employee Records',
      description:
        'Manage employee profiles, positions, skills, sensitive privacy controls, compensation contracts, and lifecycle approvals',
      href: '/hr',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.HR_EMPLOYEES_BASIC_VIEW
    },
    {
      id: 'action-create-employee',
      kind: 'QUICK_CREATE',
      label: 'Onboard New Employee',
      description:
        'Create an employee record linked to department, designation, and manager hierarchy',
      href: '/hr',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.HR_EMPLOYEES_MANAGE
    },
    {
      id: 'action-open-attendance',
      kind: 'NAVIGATION',
      label: 'Open Attendance, Leave & Scheduling',
      description:
        'Manage shifts, holiday calendars, attendance logs, leave requests, and payroll snapshots',
      href: '/attendance',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.HR_ATTENDANCE_VIEW
    },
    {
      id: 'action-request-leave',
      kind: 'QUICK_CREATE',
      label: 'Submit Employee Leave Request',
      description: 'Submit an overlap-checked leave request against allocated balances',
      href: '/attendance',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.HR_LEAVE_MANAGE
    },
    {
      id: 'action-open-payroll',
      kind: 'NAVIGATION',
      label: 'Open Payroll Management & Payslips',
      description:
        'Configure salary structures, pay periods, calculate payroll runs, approve, post to GL, and print PDF payslips',
      href: '/payroll',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.HR_PAYROLL_VIEW
    },
    {
      id: 'action-run-payroll',
      kind: 'QUICK_CREATE',
      label: 'Calculate Payroll Run',
      description:
        'Compute employee gross-to-net PKR payslips from contracts and locked timesheets',
      href: '/payroll',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.HR_PAYROLL_CALCULATE
    },
    {
      id: 'action-open-manufacturing',
      kind: 'NAVIGATION',
      label: 'Open Manufacturing & MRP',
      description:
        'Manage work centers, routings, production orders, material issues, rework, finished goods outputs, and MRP planning',
      href: '/manufacturing',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.MFG_MANUFACTURING_VIEW
    },
    {
      id: 'action-run-mrp',
      kind: 'QUICK_CREATE',
      label: 'Run Material Requirements Planning (MRP)',
      description:
        'Evaluate production and sales demand against inventory and open POs to generate replenishment suggestions',
      href: '/manufacturing',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.MFG_MRP_RUN
    },
    {
      id: 'action-open-bom',
      kind: 'NAVIGATION',
      label: 'Open Bill of Materials (BOM)',
      description:
        'Manage versioned product structures, effective-dated revisions, substitutes, scrap factors, and multi-level explosions',
      href: '/bom',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.BOM_BOM_VIEW
    },
    {
      id: 'action-create-bom',
      kind: 'QUICK_CREATE',
      label: 'Create New Bill of Materials',
      description:
        'Define product components, scrap percentages, rounding rules, and alternative substitutes',
      href: '/bom',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.BOM_BOM_MANAGE
    },
    {
      id: 'action-open-planning',
      kind: 'NAVIGATION',
      label: 'Open Production Planning & Scheduling',
      description:
        'Manage capacity calendars, demand inputs, finite-capacity schedules, bottlenecks, and release to MOs',
      href: '/planning',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.PLANNING_SCHEDULE_VIEW
    },
    {
      id: 'action-create-schedule',
      kind: 'QUICK_CREATE',
      label: 'Generate Production Schedule',
      description:
        'Compute capacity-aware planned orders and bottleneck alerts without mutating stock',
      href: '/planning',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.PLANNING_SCHEDULE_MANAGE
    },
    {
      id: 'action-open-quality',
      kind: 'NAVIGATION',
      label: 'Open Quality Management',
      description:
        'Manage inspection plans, incoming/in-process QC, quality holds, NCRs, CAPA, and COAs',
      href: '/quality',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.QUALITY_QUALITY_VIEW
    },
    {
      id: 'action-create-inspection',
      kind: 'QUICK_CREATE',
      label: 'Create Quality Inspection',
      description:
        'Execute sample checkpoint measurements and enforce lot disposition/quarantine holds',
      href: '/quality',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.QUALITY_INSPECTION_EXECUTE
    },
    {
      id: 'action-open-scm',
      kind: 'NAVIGATION',
      label: 'Open Supply Chain Management',
      description:
        'Coordinate safety stock/EOQ policies, explainable replenishment runs, supplier scorecards, and supply risks',
      href: '/supply-chain',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.SCM_SUPPLY_CHAIN_VIEW
    },
    {
      id: 'action-run-replenishment',
      kind: 'QUICK_CREATE',
      label: 'Run Supply Replenishment Plan',
      description:
        'Evaluate inventory balances, incoming POs, sales & manufacturing demand cleanly without mutating stock',
      href: '/supply-chain',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.SCM_PLAN_RUN
    },
    {
      id: 'action-open-logistics',
      kind: 'NAVIGATION',
      label: 'Open Logistics & Shipments',
      description:
        'Manage pick/pack staging, dispatch handoffs, carrier tracking, Proof of Delivery, and returns recovery',
      href: '/logistics',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.LOGISTICS_LOGISTICS_VIEW
    },
    {
      id: 'action-create-shipment',
      kind: 'QUICK_CREATE',
      label: 'Create Outbound Shipment',
      description:
        'Stage full or partial order fulfillment shipments with route and carrier tracking',
      href: '/logistics',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.LOGISTICS_SHIPMENT_CREATE
    },
    {
      id: 'action-open-fleet',
      kind: 'NAVIGATION',
      label: 'Open Fleet Management',
      description:
        'Manage vehicles, jurisdiction compliance, drivers, trips, fuel logs, inspections, maintenance schedules, and PKR fleet costs',
      href: '/fleet',
      sectionLabel: 'Operations',
      requiredPermission: PERMISSIONS.FLEET_FLEET_VIEW
    },
    {
      id: 'action-register-vehicle',
      kind: 'QUICK_CREATE',
      label: 'Register Fleet Vehicle',
      description: 'Add a vehicle to the fleet registry with home depot and compliance rules',
      href: '/fleet',
      sectionLabel: 'Quick Create',
      requiredPermission: PERMISSIONS.FLEET_VEHICLE_MANAGE
    }
  ];
}

module.exports = {
  sanitizeActionUrl,
  buildProductProjection,
  buildCustomerProjection,
  buildSupplierProjection,
  buildDocumentProjection,
  buildWorkflowDefinitionProjection,
  buildWorkflowInstanceProjection,
  buildCompanyProjection,
  buildBranchProjection,
  buildJobProjection,
  buildCommandCenterCatalog
};
