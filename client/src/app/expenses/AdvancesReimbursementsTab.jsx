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

const { DEFAULT_CURRENCY_CODE, EXPENSE_REIMBURSEMENT_METHODS, PERMISSIONS, formatCurrencyDisplay } =
  shared;

export function AdvancesReimbursementsTab({
  tenantContext,
  claims = [],
  advances = [],
  reimbursements = [],
  bankAccounts = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);
  const today = new Date().toISOString().slice(0, 10);

  const openClaims = claims.filter(
    (c) =>
      ['APPROVED', 'POSTED'].includes(c.status) &&
      Number(c.reimbursable_amount) > Number(c.reimbursed_amount || 0)
  );

  const [advForm, setAdvForm] = useState({
    advanceDate: today,
    amount: '',
    purpose: '',
    bankAccountId: bankAccounts[0]?.id || ''
  });

  const [reimbForm, setReimbForm] = useState({
    claimId: openClaims[0]?.id || '',
    paymentDate: today,
    paymentMethod: 'BANK_TRANSFER',
    bankAccountId: bankAccounts[0]?.id || '',
    amount: ''
  });

  async function handleCreateAdvance(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await expenseService.createAdvance(tenantContext, {
        ...advForm,
        bankAccountId: advForm.bankAccountId || null
      });
      notify.success('Employee advance disbursed.');
      setAdvForm((p) => ({ ...p, amount: '', purpose: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to disburse advance.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateReimbursement(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await expenseService.createReimbursement(tenantContext, {
        claimId: reimbForm.claimId || openClaims[0]?.id,
        paymentDate: reimbForm.paymentDate,
        paymentMethod: reimbForm.paymentMethod,
        bankAccountId: reimbForm.bankAccountId || null,
        ...(reimbForm.amount ? { amount: reimbForm.amount } : {})
      });
      notify.success('Expense reimbursement released cleanly.');
      setReimbForm((p) => ({ ...p, amount: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to release reimbursement.');
    } finally {
      setBusy(false);
    }
  }

  async function handleReverseReimbursement(row) {
    setBusy(true);
    try {
      await expenseService.reverseReimbursement(tenantContext, row.id, {
        reversalReason: 'Reversed reimbursement payout from UI',
        expectedVersion: row.version
      });
      notify.success(`Reimbursement ${row.reimbursement_number} reversed.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to reverse reimbursement.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <div className={styles.panelGrid}>
        <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_EXPENSES_ADVANCE_MANAGE]}>
          <form onSubmit={handleCreateAdvance} className={styles.stack}>
            <h3>Issue Employee Expense Advance</h3>
            <div className={styles.formGrid}>
              <FormField label="Date" required>
                <TextInput
                  type="date"
                  value={advForm.advanceDate}
                  onChange={(e) => setAdvForm((p) => ({ ...p, advanceDate: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Amount" required>
                <TextInput
                  value={advForm.amount}
                  onChange={(e) => setAdvForm((p) => ({ ...p, amount: e.target.value }))}
                  placeholder="10000.0000"
                  required
                />
              </FormField>
              <FormField label="Disburse From Bank">
                <SelectInput
                  value={advForm.bankAccountId}
                  onChange={(e) => setAdvForm((p) => ({ ...p, bankAccountId: e.target.value }))}
                >
                  <option value="">Cash Clearing GL</option>
                  {bankAccounts.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.account_code} — {b.account_name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Purpose" required>
                <TextInput
                  value={advForm.purpose}
                  onChange={(e) => setAdvForm((p) => ({ ...p, purpose: e.target.value }))}
                  placeholder="Field trip float"
                  required
                />
              </FormField>
            </div>
            <Button type="submit" disabled={busy}>
              Disburse Advance
            </Button>
          </form>
        </PermissionGate>

        <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_EXPENSES_REIMBURSE]}>
          <form onSubmit={handleCreateReimbursement} className={styles.stack}>
            <h3>Release Expense Reimbursement (SoD)</h3>
            <div className={styles.formGrid}>
              <FormField label="Approved Claim" required>
                <SelectInput
                  value={reimbForm.claimId}
                  onChange={(e) => setReimbForm((p) => ({ ...p, claimId: e.target.value }))}
                >
                  <option value="">Select claim due</option>
                  {openClaims.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.claim_number} — {c.title} (
                      {formatCurrencyDisplay(
                        Number(c.reimbursable_amount) - Number(c.reimbursed_amount || 0),
                        c.currency_code || currencyCode
                      )}
                      )
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Payment Date" required>
                <TextInput
                  type="date"
                  value={reimbForm.paymentDate}
                  onChange={(e) => setReimbForm((p) => ({ ...p, paymentDate: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Method">
                <SelectInput
                  value={reimbForm.paymentMethod}
                  onChange={(e) => setReimbForm((p) => ({ ...p, paymentMethod: e.target.value }))}
                >
                  {EXPENSE_REIMBURSEMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Pay From Bank">
                <SelectInput
                  value={reimbForm.bankAccountId}
                  onChange={(e) => setReimbForm((p) => ({ ...p, bankAccountId: e.target.value }))}
                >
                  <option value="">Cash Clearing GL</option>
                  {bankAccounts.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.account_code} — {b.account_name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Amount (Blank = Full Due)">
                <TextInput
                  value={reimbForm.amount}
                  onChange={(e) => setReimbForm((p) => ({ ...p, amount: e.target.value }))}
                  placeholder="Optional partial amount"
                />
              </FormField>
            </div>
            <Button type="submit" disabled={busy || openClaims.length === 0}>
              Release Reimbursement
            </Button>
          </form>
        </PermissionGate>
      </div>

      <h3>Employee Advances ({advances.length})</h3>
      {advances.length === 0 ? (
        <EmptyState title="No employee advances issued" description="Disburse an advance above." />
      ) : (
        <DataTable
          rows={advances}
          columns={[
            { key: 'advance_number', label: 'Advance #' },
            { key: 'purpose', label: 'Purpose' },
            {
              key: 'amount',
              label: 'Amount',
              render: (r) => formatCurrencyDisplay(r.amount, r.currency_code || currencyCode)
            },
            {
              key: 'unapplied_amount',
              label: 'Unapplied',
              render: (r) =>
                formatCurrencyDisplay(r.unapplied_amount, r.currency_code || currencyCode)
            },
            {
              key: 'status',
              label: 'Status',
              render: (r) => (
                <StatusBadge variant={r.status === 'SETTLED' ? 'success' : 'warning'}>
                  {r.status}
                </StatusBadge>
              )
            }
          ]}
        />
      )}

      <h3>Released Reimbursements ({reimbursements.length})</h3>
      {reimbursements.length > 0 && (
        <DataTable
          rows={reimbursements}
          columns={[
            { key: 'reimbursement_number', label: 'Reimbursement #' },
            { key: 'claim_number', label: 'Claim #' },
            { key: 'payment_method', label: 'Method' },
            {
              key: 'amount',
              label: 'Amount',
              render: (r) => formatCurrencyDisplay(r.amount, r.currency_code || currencyCode)
            },
            {
              key: 'status',
              label: 'Status',
              render: (r) => (
                <StatusBadge variant={r.status === 'POSTED' ? 'success' : 'danger'}>
                  {r.status}
                </StatusBadge>
              )
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (r) =>
                r.status === 'POSTED' ? (
                  <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_EXPENSES_REVERSE]}>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={busy}
                      onClick={() => handleReverseReimbursement(r)}
                    >
                      Reverse
                    </Button>
                  </PermissionGate>
                ) : null
            }
          ]}
        />
      )}
    </div>
  );
}
