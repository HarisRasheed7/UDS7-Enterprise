'use strict';

const Fastify = require('fastify');
const cors = require('@fastify/cors');
const helmet = require('@fastify/helmet');
const fastifyCookie = require('@fastify/cookie');
const { API_BASE_PATH, API_HEADERS } = require('@platform/shared');
const { loadServerConfig } = require('./config/environment');
const { registerHealthRoutes } = require('./api/routes/health.routes');
const { registerContractRoutes } = require('./api/routes/contracts.routes');
const { registerAuthRoutes } = require('./api/routes/auth.routes');
const { registerAuthorizationRoutes } = require('./api/routes/authorization.routes');
const { registerAuditRoutes } = require('./api/routes/audit.routes');
const { registerOrganizationRoutes } = require('./modules/organizations');
const { registerMasterDataRoutes } = require('./modules/master-data');
const { registerDocumentRoutes } = require('./modules/documents');
const { registerConfigurationRoutes } = require('./modules/configuration');
const { registerCustomizationRoutes } = require('./modules/customization');
const { registerWorkflowRoutes } = require('./modules/workflow');
const { registerNotificationRoutes } = require('./modules/notifications');
const { registerJobRoutes } = require('./modules/jobs');
const { registerSearchRoutes } = require('./modules/search');
const { registerInventoryRoutes } = require('./modules/inventory');
const { registerWarehouseRoutes } = require('./modules/warehouse');
const { registerPurchasingRoutes } = require('./modules/purchasing');
const { registerSupplierRoutes } = require('./modules/suppliers');
const { registerSalesRoutes } = require('./modules/sales');
const { registerPosRoutes } = require('./modules/pos');
const { registerCrmRoutes } = require('./modules/crm');
const { registerAccountingRoutes } = require('./modules/accounting');
const { registerArRoutes } = require('./modules/ar');
const { registerApRoutes } = require('./modules/ap');
const { registerBankingRoutes } = require('./modules/banking');
const { registerExpenseRoutes } = require('./modules/expenses');
const { registerBudgetingRoutes } = require('./modules/budgeting');
const { registerTaxRoutes } = require('./modules/tax');
const { registerHrRoutes } = require('./modules/hr');
const { registerHrTimeRoutes } = require('./modules/hr-time');
const { registerHrPayrollRoutes } = require('./modules/hr-payroll');
const { registerManufacturingRoutes } = require('./modules/manufacturing');
const { registerBomRoutes } = require('./modules/bom');
const { registerProductionPlanningRoutes } = require('./modules/production-planning');
const { registerQualityRoutes } = require('./modules/quality');
const { registerScmRoutes } = require('./modules/supply-chain');
const { registerLogisticsRoutes } = require('./modules/logistics');
const { registerFleetRoutes } = require('./modules/fleet');
const { TenantCache } = require('./tenancy');
const { OperationalTelemetryTracker, registerResponseTelemetry } = require('./observability');
const {
  sanitizeTraceId,
  getLogRedactionPaths,
  registerRequestContext,
  registerRateLimiting,
  registerErrorHandling
} = require('./middleware');

/**
 * Creates and configures the Fastify modular monolith HTTP server instance
 * without binding a listening port (enabling deterministic API integration tests).
 *
 * @param {{
 *   config?: object,
 *   logger?: boolean | object,
 *   dbPool?: import('pg').Pool | null,
 *   checkDatabase?: Function,
 *   onAuthTokenIssued?: Function,
 *   rateLimit?: boolean | object,
 *   registerV1Routes?: (v1: import('fastify').FastifyInstance, ctx: { config: object }) => Promise<void> | void
 * }} [options]
 * @returns {import('fastify').FastifyInstance}
 */
function createServerApp(options = {}) {
  const config = options.config || loadServerConfig();
  const tenantCache = options.tenantCache || new TenantCache();
  const telemetryTracker = options.telemetryTracker || new OperationalTelemetryTracker();

  const loggerOption =
    options.logger !== undefined
      ? options.logger
      : {
          level: config.NODE_ENV === 'test' ? 'silent' : config.LOG_LEVEL,
          redact: {
            paths: getLogRedactionPaths(),
            censor: '[REDACTED]'
          }
        };

  const app = Fastify({
    logger: loggerOption,
    bodyLimit: config.API_BODY_LIMIT_BYTES,
    genReqId(req) {
      return sanitizeTraceId(req.headers[API_HEADERS.REQUEST_ID], 'req');
    }
  });

  app.register(helmet, { contentSecurityPolicy: false });
  app.register(cors, {
    origin: config.corsOriginsList,
    credentials: true
  });
  app.register(fastifyCookie);

  app.addHook('onRequest', async (request) => {
    request.serverDbPool = options.dbPool || null;
    request.tenantCache = tenantCache;
  });

  registerRequestContext(app);
  registerResponseTelemetry(app, telemetryTracker);
  registerRateLimiting(app, config, options.rateLimit);
  registerErrorHandling(app);

  app.register(
    async (v1) => {
      await registerHealthRoutes(v1, {
        config,
        checkDatabase: options.checkDatabase,
        telemetryTracker
      });
      await registerContractRoutes(v1);
      await registerAuthRoutes(v1, {
        config,
        pool: options.dbPool || null,
        onAuthTokenIssued: options.onAuthTokenIssued
      });
      await registerAuthorizationRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerAuditRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerOrganizationRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerMasterDataRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerDocumentRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache,
        storageProvider: options.documentStorageProvider || null,
        malwareScanner: options.malwareScanner || null
      });
      await registerConfigurationRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerCustomizationRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerWorkflowRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerNotificationRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache,
        notificationProviders: options.notificationProviders || null
      });
      await registerJobRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache,
        jobRegistry: options.jobRegistry || null,
        customJobHandlers: options.customJobHandlers || null,
        jobQueueAdapter: options.jobQueueAdapter || null,
        notificationProviders: options.notificationProviders || null
      });
      await registerSearchRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache,
        searchEngineAdapter: options.searchEngineAdapter || null
      });
      await registerInventoryRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerWarehouseRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerPurchasingRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerSupplierRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerSalesRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerPosRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerCrmRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerAccountingRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerArRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerApRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerBankingRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerExpenseRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerBudgetingRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerTaxRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerHrRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerHrTimeRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerHrPayrollRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerManufacturingRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerBomRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerProductionPlanningRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerQualityRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerScmRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerLogisticsRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });
      await registerFleetRoutes(v1, {
        config,
        pool: options.dbPool || null,
        tenantCache
      });

      if (typeof options.registerV1Routes === 'function') {
        await options.registerV1Routes(v1, { config });
      }
    },
    { prefix: API_BASE_PATH }
  );

  return app;
}

module.exports = { createServerApp };
