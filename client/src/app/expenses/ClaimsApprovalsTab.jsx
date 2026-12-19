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
import { expenseService } from '../../services';
import styles from './expenses.module.css';

const { DEFAULT_CURRENCY_CODE, EXPENSE_CLAIM_TYPES, PERMISSIONS, formatCurrencyDisplay } = shared;

function claimVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'REIMBURSED':
    case 'POSTED':
    case 'APPROVED':
      return 'success';
    case 'SUBMITTED':
    case 'RETURNED':
      return 'warning';
    case 'REJECTED':
    case 'REVERSED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function ClaimsApprovalsTab({
  tenantContext,
  claims = [],
  categories = [],
  costCenters = [],
  advances = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const today = new Date().toISOString().slice(0, 10);
  const [claimForm, setClaimForm] = useState({
    title: '',
    claimType: 'EMPLOYEE_REIMBURSEMENT',
    claimDate: today,
    categoryId: categories[0]?.id || '',
    costCenterId: '',
    advanceId: '',
    description: '',
    merchantName: '',
    quantity: '1.0000',
    unitPrice: '',
    receiptReference: ''
  });

  async function handleCreateClaim(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await expenseService.createClaim(tenantContext, {
        title: claimForm.title,
        claimType: claimForm.claimType,
        claimDate: claimForm.claimDate,
        costCenterId: claimForm.costCenterId || null,
        advanceId: claimForm.advanceId || null,
        submitImmediately: true,
        lines: [
          {
            expenseDate: claimForm.claimDate,
            categoryId: claimForm.categoryId || categories[0]?.id,
            costCenterId: claimForm.costCenterId || null,
            description: claimForm.description || claimForm.title,
            merchantName: claimForm.merchantName || null,
            isMileage: claimForm.claimType === 'MILEAGE',
            quantity: claimForm.quantity || '1.0000',
            ...(claimForm.unitPrice ? { unitPrice: claimForm.unitPrice } : {}),
            receiptReference: claimForm.receiptReference || null
          }
        ]
      });
      notify.success('Expense claim submitted cleanly.');
      setClaimForm((p) => ({
        ...p,
        title: '',
        description: '',
        merchantName: '',
        unitPrice: '',
        receiptReference: ''
      }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to submit expense claim.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDecide(row, decision) {
    setBusy(true);
    try {
      await expenseService.decideClaim(tenantContext, row.id, {
        decision,
        expectedVersion: row.version
      });
      notify.success(`Claim ${row.claim_number} ${decision.toLowerCase()}ed.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to record claim decision.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRecall(row) {
    setBusy(true);
    try {
      await expenseService.recallClaim(tenantContext, row.id, {
        reason: 'Recalled from UI for updated receipt or line correction',
        expectedVersion: row.version
      });
      notify.success(
        `Claim ${row.claim_number} recalled to revision ${Number(row.revision_no || 1) + 1}.`
      );
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to recall claim.');
    } finally {
      setBusy(false);
    }
  }

  async function handlePost(row) {
    setBusy(true);
    try {
      await expenseService.postClaim(tenantContext, row.id, { expectedVersion: row.version });
      notify.success(`Claim ${row.claim_number} posted to General Ledger.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to post claim to GL.');
    } finally {
      setBusy(false);
    }
  }

  async function handleReverse(row) {
    setBusy(true);
    try {
      await expenseService.reverseClaim(tenantContext, row.id, {
        reversalReason: 'Reversed from Expense workspace',
        expectedVersion: row.version
      });
      notify.success(`Claim ${row.claim_number} reversed.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to reverse claim.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_EXPENSES_CLAIM_MANAGE]}>
        <form onSubmit={handleCreateClaim} className={styles.stack}>
          <h3>Submit Expense / Mileage Claim</h3>
          <div className={styles.formGrid}>
            <FormField label="Claim Title" required>
              <TextInput
                value={claimForm.title}
                onChange={(e) => setClaimForm((p) => ({ ...p, title: e.target.value }))}
                placeholder="Client Visit — Lahore"
                required
              />
            </FormField>
            <FormField label="Claim Type">
              <SelectInput
                value={claimForm.claimType}
                onChange={(e) => setClaimForm((p) => ({ ...p, claimType: e.target.value }))}
              >
                {EXPENSE_CLAIM_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Expense Category" required>
              <SelectInput
                value={claimForm.categoryId}
                onChange={(e) => setClaimForm((p) => ({ ...p, categoryId: e.target.value }))}
              >
                <option value="">Select category</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} — {c.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Cost Center">
              <SelectInput
                value={claimForm.costCenterId}
                onChange={(e) => setClaimForm((p) => ({ ...p, costCenterId: e.target.value }))}
              >
                <option value="">Optional cost center</option>
                {costCenters.map((cc) => (
                  <option key={cc.id} value={cc.id}>
                    {cc.code} — {cc.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Apply Advance">
              <SelectInput
                value={claimForm.advanceId}
                onChange={(e) => setClaimForm((p) => ({ ...p, advanceId: e.target.value }))}
              >
                <option value="">None</option>
                {advances
                  .filter((a) => ['DISBURSED', 'PARTIALLY_SETTLED'].includes(a.status))
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.advance_number} (
                      {formatCurrencyDisplay(a.unapplied_amount, a.currency_code || currencyCode)})
                    </option>
                  ))}
              </SelectInput>
            </FormField>
            <FormField label="Date" required>
              <TextInput
                type="date"
                value={claimForm.claimDate}
                onChange={(e) => setClaimForm((p) => ({ ...p, claimDate: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Qty / Km">
              <TextInput
                value={claimForm.quantity}
                onChange={(e) => setClaimForm((p) => ({ ...p, quantity: e.target.value }))}
              />
            </FormField>
            <FormField label="Unit Amount">
              <TextInput
                value={claimForm.unitPrice}
                onChange={(e) => setClaimForm((p) => ({ ...p, unitPrice: e.target.value }))}
                placeholder="4500.0000"
              />
            </FormField>
            <FormField label="Merchant / Receipt Ref">
              <TextInput
                value={claimForm.receiptReference}
                onChange={(e) => setClaimForm((p) => ({ ...p, receiptReference: e.target.value }))}
                placeholder="RCP-2026-0041"
              />
            </FormField>
          </div>
          <Button type="submit" disabled={busy}>
            Submit Expense Claim
          </Button>
        </form>
      </PermissionGate>

      <h3>Expense Claims ({claims.length})</h3>
      {claims.length === 0 ? (
        <EmptyState
          title="No expense claims recorded"
          description="Submit a claim above to start."
        />
      ) : (
        <DataTable
          rows={claims}
          columns={[
            { key: 'claim_number', label: 'Claim #' },
            { key: 'title', label: 'Title' },
            { key: 'claim_type', label: 'Type' },
            {
              key: 'total_amount',
              label: 'Total',
              render: (r) => formatCurrencyDisplay(r.total_amount, r.currency_code || currencyCode)
            },
            {
              key: 'reimbursable_amount',
              label: 'Reimbursable',
              render: (r) =>
                formatCurrencyDisplay(r.reimbursable_amount, r.currency_code || currencyCode)
            },
            {
              key: 'status',
              label: 'Status',
              render: (r) => <StatusBadge variant={claimVariant(r.status)}>{r.status}</StatusBadge>
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (r) => (
                <div className={styles.actionsRow}>
                  {r.status === 'SUBMITTED' && (
                    <PermissionGate
                      requiredPermissions={[PERMISSIONS.FINANCE_EXPENSES_CLAIM_APPROVE]}
                    >
                      <Button size="sm" disabled={busy} onClick={() => handleDecide(r, 'APPROVE')}>
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => handleDecide(r, 'RETURN')}
                      >
                        Return
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={busy}
                        onClick={() => handleDecide(r, 'REJECT')}
                      >
                        Reject
                      </Button>
                    </PermissionGate>
                  )}
                  {r.status === 'APPROVED' && (
                    <>
                      <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_EXPENSES_POST]}>
                        <Button size="sm" disabled={busy} onClick={() => handlePost(r)}>
                          Post to GL
                        </Button>
                      </PermissionGate>
                      <PermissionGate
                        requiredPermissions={[PERMISSIONS.FINANCE_EXPENSES_CLAIM_MANAGE]}
                      >
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => handleRecall(r)}
                        >
                          Recall
                        </Button>
                      </PermissionGate>
                    </>
                  )}
                  {r.status === 'POSTED' && Number(r.reimbursed_amount || 0) === 0 && (
                    <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_EXPENSES_REVERSE]}>
                      <Button
                        size="sm"
                        variant="danger"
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
    </div>
  );
}
