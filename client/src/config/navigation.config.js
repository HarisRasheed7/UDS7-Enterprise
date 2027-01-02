import shared from '@platform/shared';

const { PERMISSIONS } = shared;

/**
 * Primary and contextual workspace navigation sections consumed by Sidebar and CommandPalette.
 * Visibility scales cleanly with effective RBAC permissions; inaccessible areas are hidden
 * in navigation while routes independently display server-backed 403 states if visited directly.
 */
export const NAVIGATION_SECTIONS = Object.freeze([
  {
    id: 'workspace',
    label: 'Workspace',
    items: [
      {
        id: 'nav-dashboard',
        label: 'Overview',
        href: '/',
        shortCode: 'OV',
        description: 'Active organization health, metrics, and role workspace summary',
        anyPermissions: [],
        requiresOrg: true
      },
      {
        id: 'nav-universal-search',
        label: 'Universal Search',
        href: '/search',
        shortCode: 'SR',
        description:
          'Permission-aware cross-module search, pinned favorites, recent records, and index status',
        anyPermissions: [PERMISSIONS.SEARCH_GLOBAL_QUERY],
        requiresOrg: true
      },
      {
        id: 'nav-org-hierarchy',
        label: 'Organization Hierarchy',
        href: '/organization',
        shortCode: 'OR',
        description: 'Companies, branches, departments, locations, and fiscal calendars',
        anyPermissions: [
          PERMISSIONS.ORGANIZATION_COMPANIES_VIEW,
          PERMISSIONS.ORGANIZATION_BRANCHES_VIEW,
          PERMISSIONS.ORGANIZATION_DEPARTMENTS_VIEW,
          PERMISSIONS.ORGANIZATION_LOCATIONS_VIEW,
          PERMISSIONS.ORGANIZATION_FISCAL_VIEW
        ],
        requiresOrg: true,
        children: [
          {
            id: 'nav-org-new',
            label: 'Provision Tenant',
            href: '/organization/new',
            anyPermissions: [],
            requiresOrg: false
          }
        ]
      }
    ]
  },
  {
    id: 'operations',
    label: 'Core Operations',
    items: [
      {
        id: 'nav-finance',
        label: 'Finance & Journals',
        href: '/modules/finance',
        shortCode: 'FI',
        description: 'General ledger journals, approvals, payments, and fiscal close',
        anyPermissions: [PERMISSIONS.FINANCE_JOURNAL_VIEW],
        requiresOrg: true
      },
      {
        id: 'nav-inventory-engine',
        label: 'Inventory Engine',
        href: '/inventory',
        shortCode: 'IE',
        description:
          'Authoritative stock balances, receipts, issues, transfers, reservations, and reconciliation',
        anyPermissions: [PERMISSIONS.INVENTORY_STOCK_VIEW],
        requiresOrg: true
      },
      {
        id: 'nav-warehouses',
        label: 'Warehouses & Bins',
        href: '/warehouses',
        shortCode: 'WH',
        description:
          'Physical warehouses, hierarchical storage bins, access control, in-transit transfers, and lot/serial traceability',
        anyPermissions: [PERMISSIONS.WAREHOUSE_CATALOG_VIEW],
        requiresOrg: true
      },
      {
        id: 'nav-inventory',
        label: 'Inventory & Warehouses',
        href: '/modules/inventory',
        shortCode: 'IN',
        description: 'Stock visibility, warehouse balances, and approved adjustments',
        anyPermissions: [PERMISSIONS.INVENTORY_STOCK_VIEW],
        requiresOrg: true
      },
      {
        id: 'nav-procurement',
        label: 'Purchasing & Procurement',
        href: '/purchasing',
        shortCode: 'PO',
        description:
          'Purchase requisitions, POs, maker-checker approvals, goods receipts, returns, and AP handoffs',
        anyPermissions: [PERMISSIONS.PURCHASE_ORDER_VIEW, PERMISSIONS.PURCHASE_REQUISITION_VIEW],
        requiresOrg: true
      },
      {
        id: 'nav-suppliers-governance',
        label: 'Suppliers & Scorecards',
        href: '/suppliers',
        shortCode: 'SU',
        description:
          'Supplier onboarding approvals, credit holds, restricted banking, catalog contracts, and performance KPIs',
        anyPermissions: [PERMISSIONS.SUPPLIERS_PROFILE_VIEW],
        requiresOrg: true
      },
      {
        id: 'nav-sales',
        label: 'Sales & Fulfillment',
        href: '/sales',
        shortCode: 'SO',
        description:
          'Quotations, sales orders, discount approvals, stock reservations, deliveries, returns, and AR handoffs',
        anyPermissions: [PERMISSIONS.SALES_ORDER_VIEW, PERMISSIONS.SALES_QUOTATION_VIEW],
        requiresOrg: true
      },
      {
        id: 'nav-pos',
        label: 'Point of Sale (POS)',
        href: '/pos',
        shortCode: 'PS',
        description:
          'High-speed register checkout, barcode lookup, split tenders, hold/recall, shift reconciliation, and offline sync',
        anyPermissions: [PERMISSIONS.POS_SALE_VIEW, PERMISSIONS.POS_REGISTER_VIEW],
        requiresOrg: true
      },
      {
        id: 'nav-crm',
        label: 'CRM & Pipeline',
        href: '/crm',
        shortCode: 'CR',
        description:
          'Leads, duplicate-safe customer conversions, opportunities, activities, consent tracking, and sales handoffs',
        anyPermissions: [
          PERMISSIONS.CRM_LEAD_VIEW,
          PERMISSIONS.CRM_CONTACT_VIEW,
          PERMISSIONS.CRM_OPPORTUNITY_VIEW
        ],
        requiresOrg: true
      },
      {
        id: 'nav-accounting',
        label: 'Accounting & General Ledger',
        href: '/accounting',
        shortCode: 'GL',
        description:
          'Chart of Accounts, fiscal periods, FX rates, double-entry journals, reversals, and Trial Balance',
        anyPermissions: [
          PERMISSIONS.FINANCE_JOURNAL_VIEW,
          PERMISSIONS.FINANCE_COA_VIEW,
          PERMISSIONS.FINANCE_LEDGER_VIEW
        ],
        requiresOrg: true
      },
      {
        id: 'nav-receivables',
        label: 'Accounts Receivable',
        href: '/receivables',
        shortCode: 'AR',
        description:
          'Customer invoices, receipts, partial allocations, credit notes, aging, disputes, and GL reconciliation',
        anyPermissions: [
          PERMISSIONS.FINANCE_AR_VIEW,
          PERMISSIONS.FINANCE_AR_INVOICE_MANAGE,
          PERMISSIONS.FINANCE_AR_RECEIPT_POST
        ],
        requiresOrg: true
      },
      {
        id: 'nav-payables',
        label: 'Accounts Payable',
        href: '/payables',
        shortCode: 'AP',
        description:
          'Supplier bills, 3-way matching, payment holds, schedules, supplier payments, debit notes, aging, and GL reconciliation',
        anyPermissions: [
          PERMISSIONS.FINANCE_AP_VIEW,
          PERMISSIONS.FINANCE_AP_BILL_MANAGE,
          PERMISSIONS.FINANCE_AP_PAYMENT_CREATE
        ],
        requiresOrg: true
      },
      {
        id: 'nav-banking',
        label: 'Cash & Banking',
        href: '/banking',
        shortCode: 'BK',
        description:
          'Cash/bank accounts, payment instruments, transfers, provider settlements, and statement reconciliations',
        anyPermissions: [
          PERMISSIONS.FINANCE_BANKING_VIEW,
          PERMISSIONS.FINANCE_BANKING_ACCOUNT_MANAGE,
          PERMISSIONS.FINANCE_BANKING_TX_CREATE
        ],
        requiresOrg: true
      },
      {
        id: 'nav-expenses',
        label: 'Expense Management',
        href: '/expenses',
        shortCode: 'EX',
        description:
          'Expense claims, mileage, receipts, employee advances, reimbursements, cost centers, and GL reconciliation',
        anyPermissions: [
          PERMISSIONS.FINANCE_EXPENSES_VIEW,
          PERMISSIONS.FINANCE_EXPENSES_CLAIM_MANAGE,
          PERMISSIONS.FINANCE_EXPENSES_REIMBURSE
        ],
        requiresOrg: true
      },
      {
        id: 'nav-budgeting',
        label: 'Budgeting & Controls',
        href: '/budgeting',
        shortCode: 'BG',
        description:
          'Annual/departmental/project budgets, versions, WARN/BLOCK policies, variance analysis, and forecast scenarios',
        anyPermissions: [
          PERMISSIONS.FINANCE_BUDGETING_VIEW,
          PERMISSIONS.FINANCE_BUDGETING_MANAGE,
          PERMISSIONS.FINANCE_BUDGETING_POLICY_MANAGE
        ],
        requiresOrg: true
      },
      {
        id: 'nav-tax',
        label: 'Tax & Compliance',
        href: '/tax',
        shortCode: 'TX',
        description:
          'Jurisdictions, tax codes, effective-dated rate versions, compound tax groups, exemptions, and statutory liability reports',
        anyPermissions: [
          PERMISSIONS.FINANCE_TAX_VIEW,
          PERMISSIONS.FINANCE_TAX_CONFIG_MANAGE,
          PERMISSIONS.FINANCE_TAX_CALCULATE
        ],
        requiresOrg: true
      },
      {
        id: 'nav-hr',
        label: 'HR & Employees',
        href: '/hr',
        shortCode: 'HR',
        description:
          'Employee profiles, positions, skills, field-level privacy controls, compensation contracts, and lifecycle approvals',
        anyPermissions: [
          PERMISSIONS.HR_EMPLOYEES_BASIC_VIEW,
          PERMISSIONS.HR_EMPLOYEES_MANAGE,
          PERMISSIONS.HR_EMPLOYEES_LIFECYCLE_MANAGE
        ],
        requiresOrg: true
      },
      {
        id: 'nav-attendance',
        label: 'Attendance & Leave',
        href: '/attendance',
        shortCode: 'AT',
        description:
          'Shifts, schedules, holiday calendars, attendance capture, leave requests, and payroll snapshots',
        anyPermissions: [
          PERMISSIONS.HR_ATTENDANCE_VIEW,
          PERMISSIONS.HR_ATTENDANCE_MANAGE,
          PERMISSIONS.HR_LEAVE_MANAGE
        ],
        requiresOrg: true
      },
      {
        id: 'nav-payroll',
        label: 'Payroll & Payslips',
        href: '/payroll',
        shortCode: 'PR',
        description:
          'Salary structures, pay periods, loans, payroll runs, SoD approvals, GL accruals, bank disbursements, and PDF payslips',
        anyPermissions: [
          PERMISSIONS.HR_PAYROLL_VIEW,
          PERMISSIONS.HR_PAYROLL_CONFIG_MANAGE,
          PERMISSIONS.HR_PAYROLL_CALCULATE
        ],
        requiresOrg: true
      },
      {
        id: 'nav-manufacturing',
        label: 'Manufacturing & MRP',
        href: '/manufacturing',
        shortCode: 'MF',
        description:
          'Work centers, routings, production orders, material issues/substitutions, rework, WIP GL accounting, and MRP replenishment',
        anyPermissions: [
          PERMISSIONS.MFG_MANUFACTURING_VIEW,
          PERMISSIONS.MFG_CONFIG_MANAGE,
          PERMISSIONS.MFG_ORDER_MANAGE,
          PERMISSIONS.MFG_MRP_RUN
        ],
        requiresOrg: true
      },
      {
        id: 'nav-bom',
        label: 'Bill of Materials',
        href: '/bom',
        shortCode: 'BM',
        description:
          'Versioned BOM headers, effective-dated revisions, scrap factors, rounding rules, substitutes, and multi-level explosions',
        anyPermissions: [
          PERMISSIONS.BOM_BOM_VIEW,
          PERMISSIONS.BOM_BOM_MANAGE,
          PERMISSIONS.BOM_BOM_EXPLODE
        ],
        requiresOrg: true
      },
      {
        id: 'nav-planning',
        label: 'Production Planning',
        href: '/planning',
        shortCode: 'PP',
        description:
          'Demand forecasts, finite work-center capacity calendars, scheduling, bottleneck exceptions, and controlled MO releases',
        anyPermissions: [
          PERMISSIONS.PLANNING_SCHEDULE_VIEW,
          PERMISSIONS.PLANNING_SCHEDULE_MANAGE,
          PERMISSIONS.PLANNING_SCHEDULE_APPROVE
        ],
        requiresOrg: true
      },
      {
        id: 'nav-quality',
        label: 'Quality Management',
        href: '/quality',
        shortCode: 'QM',
        description:
          'Inspection plans, tolerance checkpoints, sampling inspections, SoD disposition, quality holds, NCR, CAPA, and COAs',
        anyPermissions: [
          PERMISSIONS.QUALITY_QUALITY_VIEW,
          PERMISSIONS.QUALITY_PLAN_MANAGE,
          PERMISSIONS.QUALITY_INSPECTION_EXECUTE
        ],
        requiresOrg: true
      },
      {
        id: 'nav-supply-chain',
        label: 'Supply Chain',
        href: '/supply-chain',
        shortCode: 'SC',
        description:
          'Safety stock/EOQ replenishment policies, explainable simulation runs, supplier scorecards, and supply risk controls',
        anyPermissions: [
          PERMISSIONS.SCM_SUPPLY_CHAIN_VIEW,
          PERMISSIONS.SCM_POLICY_MANAGE,
          PERMISSIONS.SCM_PLAN_RUN
        ],
        requiresOrg: true
      },
      {
        id: 'nav-logistics',
        label: 'Logistics & Delivery',
        href: '/logistics',
        shortCode: 'LG',
        description:
          'Pick/pack shipments, dispatch handoffs, carrier sync & retries, tracking timelines, Proof of Delivery, and return recovery',
        anyPermissions: [
          PERMISSIONS.LOGISTICS_LOGISTICS_VIEW,
          PERMISSIONS.LOGISTICS_SHIPMENT_CREATE,
          PERMISSIONS.LOGISTICS_SHIPMENT_DISPATCH
        ],
        requiresOrg: true
      },
      {
        id: 'nav-fleet',
        label: 'Fleet Management',
        href: '/fleet',
        shortCode: 'FL',
        description:
          'Vehicles, jurisdiction compliance, driver assignments, trip odometer tracking, fuel/expenses, inspections & preventive maintenance',
        anyPermissions: [
          PERMISSIONS.FLEET_FLEET_VIEW,
          PERMISSIONS.FLEET_VEHICLE_MANAGE,
          PERMISSIONS.FLEET_TRIP_MANAGE
        ],
        requiresOrg: true
      },
      {
        id: 'nav-master-data',
        label: 'Master Data Hub',
        href: '/master-data',
        shortCode: 'MD',
        description: 'Reference currencies, taxes, payment terms, UOMs, categories, and imports',
        anyPermissions: [
          PERMISSIONS.MASTER_DATA_REFERENCE_VIEW,
          PERMISSIONS.PRODUCTS_CATALOG_VIEW,
          PERMISSIONS.CUSTOMERS_PROFILE_VIEW,
          PERMISSIONS.SUPPLIERS_PROFILE_VIEW
        ],
        requiresOrg: true,
        children: [
          {
            id: 'nav-master-products',
            label: 'Products & Catalog',
            href: '/master-data/products',
            anyPermissions: [PERMISSIONS.PRODUCTS_CATALOG_VIEW],
            requiresOrg: true
          },
          {
            id: 'nav-master-customers',
            label: 'Customers',
            href: '/master-data/customers',
            anyPermissions: [PERMISSIONS.CUSTOMERS_PROFILE_VIEW],
            requiresOrg: true
          },
          {
            id: 'nav-master-suppliers',
            label: 'Suppliers',
            href: '/master-data/suppliers',
            anyPermissions: [PERMISSIONS.SUPPLIERS_PROFILE_VIEW],
            requiresOrg: true
          }
        ]
      },
      {
        id: 'nav-documents',
        label: 'Document Library',
        href: '/documents',
        shortCode: 'DC',
        description:
          'Folders, versioned uploads, security scans, retention controls, and record attachments',
        anyPermissions: [PERMISSIONS.DOCUMENTS_FILE_VIEW],
        requiresOrg: true
      }
    ]
  },
  {
    id: 'administration',
    label: 'Security & Administration',
    items: [
      {
        id: 'nav-access-control',
        label: 'Roles & Permissions',
        href: '/access-control',
        shortCode: 'RB',
        description: 'Inspect RBAC roles, scoped grants, SoD policies, and effective access',
        anyPermissions: [PERMISSIONS.USERS_ROLES_VIEW, PERMISSIONS.USERS_PERMISSIONS_PREVIEW],
        requiresOrg: true
      },
      {
        id: 'nav-audit-logs',
        label: 'Audit Trail',
        href: '/audit-logs',
        shortCode: 'AU',
        description: 'Immutable business change history, redacted diffs, and exports',
        anyPermissions: [PERMISSIONS.AUDIT_LOGS_VIEW],
        requiresOrg: true
      },
      {
        id: 'nav-org-settings',
        label: 'Organization Settings',
        href: '/settings',
        shortCode: 'ST',
        description: 'Base currency, timezone, localization, and multi-company defaults',
        anyPermissions: [PERMISSIONS.ORGANIZATION_SETTINGS_VIEW],
        requiresOrg: true
      },
      {
        id: 'nav-configuration',
        label: 'Configuration & Registry',
        href: '/configuration',
        shortCode: 'CF',
        description:
          'Scoped parameters, precedence inspector, module dependencies, flags, and numbering series',
        anyPermissions: [PERMISSIONS.SYSTEM_SETTINGS_VIEW],
        requiresOrg: true
      },
      {
        id: 'nav-customization',
        label: 'Custom Fields & Forms',
        href: '/customization',
        shortCode: 'CU',
        description:
          'Typed custom fields, metadata form sections, permission visibility, and sandboxed formulas',
        anyPermissions: [PERMISSIONS.CUSTOMIZATION_FIELDS_VIEW],
        requiresOrg: true
      },
      {
        id: 'nav-workflows',
        label: 'Workflow & Approvals',
        href: '/workflows',
        shortCode: 'WF',
        description:
          'Approval inbox, versioned state machines, maker-checker rules, delegations, and authority limits',
        anyPermissions: [
          PERMISSIONS.WORKFLOW_APPROVALS_VIEW,
          PERMISSIONS.WORKFLOW_DEFINITIONS_VIEW,
          PERMISSIONS.WORKFLOW_INSTANCES_VIEW
        ],
        requiresOrg: true
      },
      {
        id: 'nav-notifications',
        label: 'Notifications',
        href: '/notifications',
        shortCode: 'NT',
        description:
          'In-app Notification Center, preferences, quiet hours, templates, rules, and delivery diagnostics',
        anyPermissions: [PERMISSIONS.NOTIFICATIONS_INBOX_VIEW],
        requiresOrg: true
      },
      {
        id: 'nav-jobs',
        label: 'Background Jobs',
        href: '/jobs',
        shortCode: 'JB',
        description:
          'Async queues, recurring job schedules, retries/backoff, effect ledger, and dead-letter recovery',
        anyPermissions: [PERMISSIONS.JOBS_QUEUE_VIEW],
        requiresOrg: true
      },
      {
        id: 'nav-account-security',
        label: 'Account Security',
        href: '/settings/security',
        shortCode: 'SC',
        description: 'Password rotation, active sessions, and MFA authenticator setup',
        anyPermissions: [],
        requiresOrg: false
      },
      {
        id: 'nav-design-system',
        label: 'Design System & Themes',
        href: '/design-system',
        shortCode: 'DS',
        description: 'Theme gallery, contrast modes, accessible UI primitives, and states',
        anyPermissions: [],
        requiresOrg: true
      }
    ]
  }
]);
