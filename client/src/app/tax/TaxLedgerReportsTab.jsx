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
  StatusBadge
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { taxService } from '../../services';
import styles from './tax.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS, formatCurrencyDisplay } = shared;

function txStatusVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'POSTED':
      return 'success';
    case 'CALCULATED':
      return 'warning';
    case 'REVERSED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function TaxLedgerReportsTab({
  tenantContext,
  transactions = [],
  summaryReport = null,
  glAccounts = [],
  auditEvents = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);
  const [offsetAccountId, setOffsetAccountId] = useState('');

  const activeGlAccounts = glAccounts.filter((a) => a.status === 'ACTIVE');

  async function handlePost(tx) {
    const accountId = offsetAccountId || activeGlAccounts[0]?.id;
    if (!accountId) {
      notify.error('Select an active offset GL account before posting.');
      return;
    }
    setBusy(true);
    try {
      await taxService.postTaxTransaction(tenantContext, tx.id, {
        offsetAccountId: accountId,
        expectedVersion: tx.version
      });
      notify.success(`Posted tax transaction ${tx.taxTxNumber} to General Ledger.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to post tax transaction.');
    } finally {
      setBusy(false);
    }
  }

  async function handleReverse(tx) {
    setBusy(true);
    try {
      await taxService.reverseTaxTransaction(tenantContext, tx.id, {
        reason: 'Tax filing adjustment / document cancellation',
        expectedVersion: tx.version
      });
      notify.success(`Reversed tax transaction ${tx.taxTxNumber}.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to reverse tax transaction.');
    } finally {
      setBusy(false);
    }
  }

  const byTaxCodeRows = Array.isArray(summaryReport?.byTaxCode) ? summaryReport.byTaxCode : [];

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.FINANCE_TAX_POST}>
        <div className={styles.formGrid}>
          <FormField label="GL Offset Account (for Posting)">
            <SelectInput
              value={offsetAccountId || activeGlAccounts[0]?.id || ''}
              onChange={(e) => setOffsetAccountId(e.target.value)}
              options={
                activeGlAccounts.length > 0
                  ? activeGlAccounts.map((a) => ({
                      value: a.id,
                      label: `${a.accountCode || a.account_code} - ${a.name}`
                    }))
                  : [{ value: '', label: 'No active GL accounts' }]
              }
            />
          </FormField>
        </div>
      </PermissionGate>

      <h3>Tax Transactions & Immutable Snapshots ({transactions.length})</h3>
      {transactions.length === 0 ? (
        <EmptyState
          title="No persisted tax transactions"
          description="Use the Calculation Workbench to save and post tax transactions."
        />
      ) : (
        <DataTable
          rows={transactions}
          columns={[
            { key: 'taxTxNumber', label: 'Tax Tx #' },
            { key: 'transactionDate', label: 'Date' },
            { key: 'direction', label: 'Direction' },
            {
              key: 'baseAmount',
              label: 'Base',
              render: (r) => formatCurrencyDisplay(r.baseAmount, r.currencyCode || currencyCode)
            },
            {
              key: 'taxAmount',
              label: 'Tax',
              render: (r) => formatCurrencyDisplay(r.taxAmount, r.currencyCode || currencyCode)
            },
            {
              key: 'withholdingAmount',
              label: 'Withholding',
              render: (r) =>
                formatCurrencyDisplay(r.withholdingAmount, r.currencyCode || currencyCode)
            },
            {
              key: 'status',
              label: 'Status',
              render: (r) => (
                <StatusBadge variant={txStatusVariant(r.status)}>{r.status}</StatusBadge>
              )
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (r) => (
                <div className={styles.actionsRow}>
                  {r.status === 'CALCULATED' && (
                    <PermissionGate permission={PERMISSIONS.FINANCE_TAX_POST}>
                      <Button size="sm" disabled={busy} onClick={() => handlePost(r)}>
                        Post to GL
                      </Button>
                    </PermissionGate>
                  )}
                  {r.status === 'POSTED' && (
                    <PermissionGate permission={PERMISSIONS.FINANCE_TAX_REVERSE}>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => handleReverse(r)}
                      >
                        Reverse
                      </Button>
                    </PermissionGate>
                  )}
                </div>
              )
            }
          ]}
        />
      )}

      <h3>Statutory Tax Summary by Tax Code ({byTaxCodeRows.length})</h3>
      {byTaxCodeRows.length > 0 && (
        <DataTable
          rows={byTaxCodeRows}
          columns={[
            { key: 'direction', label: 'Direction' },
            { key: 'taxCode', label: 'Tax Code' },
            { key: 'taxCategory', label: 'Category' },
            {
              key: 'taxableAmount',
              label: 'Taxable Base',
              render: (r) => formatCurrencyDisplay(r.taxableAmount, currencyCode)
            },
            {
              key: 'taxAmount',
              label: 'Tax Amount',
              render: (r) => formatCurrencyDisplay(r.taxAmount, currencyCode)
            },
            {
              key: 'withholdingAmount',
              label: 'Withholding',
              render: (r) => formatCurrencyDisplay(r.withholdingAmount, currencyCode)
            }
          ]}
        />
      )}

      <h3>Recent Tax Audit Trail ({auditEvents.length})</h3>
      {auditEvents.length > 0 && (
        <DataTable
          rows={auditEvents.slice(0, 15)}
          columns={[
            { key: 'sequenceNo', label: '#' },
            { key: 'entityType', label: 'Entity' },
            { key: 'documentNumber', label: 'Document' },
            { key: 'eventType', label: 'Event' },
            { key: 'summary', label: 'Summary' }
          ]}
        />
      )}
    </div>
  );
}
