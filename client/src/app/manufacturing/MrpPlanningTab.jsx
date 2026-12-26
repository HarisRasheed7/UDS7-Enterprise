'use client';

import { useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FormField,
  PermissionGate,
  SelectInput,
  StatusBadge,
  TextInput
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { manufacturingService } from '../../services';
import styles from './manufacturing.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS, formatCurrencyDisplay } = shared;

export function MrpPlanningTab({
  tenantContext,
  mrpRuns = [],
  warehouses = [],
  auditEvents = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);
  const [selectedRun, setSelectedRun] = useState(null);
  const [horizonDays, setHorizonDays] = useState('30');
  const [convertLocId, setConvertLocId] = useState('');

  const locationOptions = warehouses
    .filter((w) => w.locationId)
    .map((w) => ({ value: w.locationId, label: `${w.code} - ${w.name}` }));

  async function handleRunMrp(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const run = await manufacturingService.runMrp(tenantContext, {
        planningHorizonDays: Number(horizonDays || 30),
        includeSalesOrders: true,
        includeSafetyStock: true
      });
      notify.success(`MRP Run ${run.runNumber} generated ${run.totalSuggestions} suggestion(s).`);
      setSelectedRun(run);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to execute MRP run.');
    } finally {
      setBusy(false);
    }
  }

  async function inspectRun(runId) {
    try {
      const detail = await manufacturingService.getMrpRunById(tenantContext, runId);
      setSelectedRun(detail);
    } catch (err) {
      notify.error(err?.message || 'Unable to inspect MRP run.');
    }
  }

  async function handleConvert(sug) {
    const destLoc = convertLocId || sug.locationId || locationOptions[0]?.value;
    if (!destLoc) {
      notify.error('Select a destination warehouse location for conversion.');
      return;
    }
    setBusy(true);
    try {
      const converted = await manufacturingService.convertMrpSuggestion(tenantContext, sug.id, {
        destinationLocationId: destLoc
      });
      notify.success(
        `Converted ${converted.suggestionNumber} -> ${converted.convertedDocumentNumber}`
      );
      await inspectRun(sug.mrpRunId);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to convert MRP suggestion.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.MFG_MRP_RUN}>
        <form onSubmit={handleRunMrp} className={styles.stack}>
          <h3>Run Material Requirements Planning (MRP)</h3>
          <div className={styles.formGrid}>
            <FormField label="Planning Horizon (Days)">
              <TextInput
                type="number"
                value={horizonDays}
                onChange={(e) => setHorizonDays(e.target.value)}
                min="1"
                max="365"
              />
            </FormField>
            <FormField label="Target Conversion Location">
              <SelectInput
                value={convertLocId || locationOptions[0]?.value || ''}
                onChange={(e) => setConvertLocId(e.target.value)}
                options={
                  locationOptions.length > 0
                    ? locationOptions
                    : [{ value: '', label: 'Configure warehouse first' }]
                }
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button type="submit" disabled={busy}>
              Execute MRP Run
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div>
        <h3>MRP Run History ({mrpRuns.length})</h3>
        {mrpRuns.length === 0 ? (
          <EmptyState
            title="No MRP runs executed yet"
            description="Run MRP above to compute net material requirements across open production orders, confirmed sales, safety stock, and open purchase orders."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'runNumber', label: 'Run #' },
              { key: 'planningHorizonDays', label: 'Horizon Days' },
              { key: 'totalItemsEvaluated', label: 'Items Checked' },
              { key: 'totalShortageItems', label: 'Shortages' },
              { key: 'totalSuggestions', label: 'Suggestions' },
              {
                key: 'actions',
                label: 'Actions',
                render: (row) => (
                  <Button size="sm" variant="secondary" onClick={() => inspectRun(row.id)}>
                    Inspect
                  </Button>
                )
              }
            ]}
            rows={mrpRuns}
          />
        )}
      </div>

      {selectedRun ? (
        <div className={styles.stack}>
          <h3>
            MRP Suggestions — {selectedRun.runNumber} ({(selectedRun.suggestions || []).length})
          </h3>
          {(selectedRun.suggestions || []).length === 0 ? (
            <EmptyState
              title="No net shortages"
              description="Available stock and incoming purchase orders cover all demand within this horizon."
            />
          ) : (
            <DataTable
              columns={[
                { key: 'suggestionNumber', label: 'Suggestion #' },
                { key: 'suggestionType', label: 'Type' },
                { key: 'productSku', label: 'SKU' },
                { key: 'netRequirementQty', label: 'Net Shortage' },
                { key: 'suggestedOrderDate', label: 'Order By' },
                {
                  key: 'estimatedTotalCost',
                  label: 'Est. Cost',
                  render: (row) =>
                    formatCurrencyDisplay(row.estimatedTotalCost, row.currencyCode || currencyCode)
                },
                {
                  key: 'status',
                  label: 'Status',
                  render: (row) => <StatusBadge status={row.status} />
                },
                {
                  key: 'convert',
                  label: 'Convert',
                  render: (row) =>
                    row.status === 'OPEN' ? (
                      <PermissionGate permission={PERMISSIONS.MFG_MRP_CONVERT}>
                        <Button size="sm" disabled={busy} onClick={() => handleConvert(row)}>
                          Convert
                        </Button>
                      </PermissionGate>
                    ) : (
                      <span>{row.convertedDocumentNumber || row.status}</span>
                    )
                }
              ]}
              rows={selectedRun.suggestions || []}
            />
          )}
        </div>
      ) : null}

      <div>
        <h3>Manufacturing Audit Log ({auditEvents.length})</h3>
        {auditEvents.length === 0 ? (
          <EmptyState
            title="No audit events recorded"
            description="Immutable audit records appear automatically for work centers, MOs, issues, outputs, rework, and MRP conversions."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'documentNumber', label: 'Document #' },
              { key: 'eventType', label: 'Event' },
              { key: 'summary', label: 'Summary' }
            ]}
            rows={auditEvents.slice(0, 20)}
          />
        )}
      </div>
    </div>
  );
}
