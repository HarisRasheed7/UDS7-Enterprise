'use strict';

const { HTTP_STATUS } = require('./constants/httpStatus');
const { ERROR_CODES } = require('./constants/errorCodes');
const {
  serverEnvSchema,
  clientEnvSchema,
  parseServerEnv,
  parseClientEnv,
  resolveDatabaseUrl
} = require('./schemas/envSchema');
const money = require('./utils/money');
const apiContracts = require('./contracts/apiContracts');
const authSchemas = require('./contracts/authSchemas');
const organizationSchemas = require('./contracts/organizationSchemas');
const permissions = require('./constants/permissions');
const authorizationSchemas = require('./contracts/authorizationSchemas');
const auditSchemas = require('./contracts/auditSchemas');
const masterDataSchemas = require('./contracts/masterDataSchemas');
const documentSchemas = require('./contracts/documentSchemas');
const configurationSchemas = require('./contracts/configurationSchemas');
const customizationSchemas = require('./contracts/customizationSchemas');
const workflowSchemas = require('./contracts/workflowSchemas');
const notificationSchemas = require('./contracts/notificationSchemas');
const jobSchemas = require('./contracts/jobSchemas');
const searchSchemas = require('./contracts/searchSchemas');
const inventorySchemas = require('./contracts/inventorySchemas');
const warehouseSchemas = require('./contracts/warehouseSchemas');
const purchasingSchemas = require('./contracts/purchasingSchemas');
const supplierSchemas = require('./contracts/supplierSchemas');
const salesSchemas = require('./contracts/salesSchemas');
const posSchemas = require('./contracts/posSchemas');
const posHardwareSchemas = require('./contracts/posHardwareSchemas');
const crmLeadContactSchemas = require('./contracts/crmLeadContactSchemas');
const crmOpportunityActivitySchemas = require('./contracts/crmOpportunityActivitySchemas');
const accountingCoaPeriodSchemas = require('./contracts/accountingCoaPeriodSchemas');
const accountingJournalSchemas = require('./contracts/accountingJournalSchemas');
const arInvoiceSchemas = require('./contracts/arInvoiceSchemas');
const arReceiptCreditSchemas = require('./contracts/arReceiptCreditSchemas');
const arCollectionsSchemas = require('./contracts/arCollectionsSchemas');
const apBillSchemas = require('./contracts/apBillSchemas');
const apPaymentDebitSchemas = require('./contracts/apPaymentDebitSchemas');
const apReportingSchemas = require('./contracts/apReportingSchemas');
const bankingAccountSchemas = require('./contracts/bankingAccountSchemas');
const bankingTransactionSchemas = require('./contracts/bankingTransactionSchemas');
const bankingReconciliationSchemas = require('./contracts/bankingReconciliationSchemas');
const expenseSetupSchemas = require('./contracts/expenseSetupSchemas');
const expenseClaimSchemas = require('./contracts/expenseClaimSchemas');
const expenseReimbursementSchemas = require('./contracts/expenseReimbursementSchemas');
const budgetingSetupSchemas = require('./contracts/budgetingSetupSchemas');
const budgetingExecutionSchemas = require('./contracts/budgetingExecutionSchemas');
const taxConfigSchemas = require('./contracts/taxConfigSchemas');
const taxProcessingSchemas = require('./contracts/taxProcessingSchemas');
const hrDirectorySchemas = require('./contracts/hrDirectorySchemas');
const hrLifecycleSchemas = require('./contracts/hrLifecycleSchemas');
const hrAttendanceSchemas = require('./contracts/hrAttendanceSchemas');
const hrLeaveSchemas = require('./contracts/hrLeaveSchemas');
const hrPayrollSetupSchemas = require('./contracts/hrPayrollSetupSchemas');
const hrPayrollRunSchemas = require('./contracts/hrPayrollRunSchemas');
const manufacturingSchemas = require('./contracts/manufacturingSchemas');
const bomSchemas = require('./contracts/bomSchemas');
const productionPlanningSchemas = require('./contracts/productionPlanningSchemas');
const qualitySchemas = require('./contracts/qualitySchemas');
const scmSchemas = require('./contracts/scmSchemas');
const logisticsSchemas = require('./contracts/logisticsSchemas');
const fleetSchemas = require('./contracts/fleetSchemas');

module.exports = {
  HTTP_STATUS,
  ERROR_CODES,
  serverEnvSchema,
  clientEnvSchema,
  parseServerEnv,
  parseClientEnv,
  resolveDatabaseUrl,
  ...money,
  ...apiContracts,
  ...authSchemas,
  ...organizationSchemas,
  ...permissions,
  ...authorizationSchemas,
  ...auditSchemas,
  ...masterDataSchemas,
  ...documentSchemas,
  ...configurationSchemas,
  ...customizationSchemas,
  ...workflowSchemas,
  ...notificationSchemas,
  ...jobSchemas,
  ...searchSchemas,
  ...inventorySchemas,
  ...warehouseSchemas,
  ...purchasingSchemas,
  ...supplierSchemas,
  ...salesSchemas,
  ...posSchemas,
  ...posHardwareSchemas,
  ...crmLeadContactSchemas,
  ...crmOpportunityActivitySchemas,
  ...accountingCoaPeriodSchemas,
  ...accountingJournalSchemas,
  ...arInvoiceSchemas,
  ...arReceiptCreditSchemas,
  ...arCollectionsSchemas,
  ...apBillSchemas,
  ...apPaymentDebitSchemas,
  ...apReportingSchemas,
  ...bankingAccountSchemas,
  ...bankingTransactionSchemas,
  ...bankingReconciliationSchemas,
  ...expenseSetupSchemas,
  ...expenseClaimSchemas,
  ...expenseReimbursementSchemas,
  ...budgetingSetupSchemas,
  ...budgetingExecutionSchemas,
  ...taxConfigSchemas,
  ...taxProcessingSchemas,
  ...hrDirectorySchemas,
  ...hrLifecycleSchemas,
  ...hrAttendanceSchemas,
  ...hrLeaveSchemas,
  ...hrPayrollSetupSchemas,
  ...hrPayrollRunSchemas,
  ...manufacturingSchemas,
  ...bomSchemas,
  ...productionPlanningSchemas,
  ...qualitySchemas,
  ...scmSchemas,
  ...logisticsSchemas,
  ...fleetSchemas
};
