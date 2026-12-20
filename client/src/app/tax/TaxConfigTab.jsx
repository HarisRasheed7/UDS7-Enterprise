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
import { taxService } from '../../services';
import styles from './tax.module.css';

const {
  DEFAULT_CURRENCY_CODE,
  PERMISSIONS,
  TAX_CATEGORIES,
  TAX_FILING_FREQUENCIES,
  TAX_ROUNDING_MODES,
  TAX_SCOPES
} = shared;

export function TaxConfigTab({
  tenantContext,
  jurisdictions = [],
  taxCodes = [],
  taxGroups = [],
  glAccounts = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [jurForm, setJurForm] = useState({
    jurisdictionCode: '',
    name: '',
    countryCode: 'PK',
    regionCode: '',
    authorityName: '',
    filingFrequency: 'MONTHLY',
    currencyCode
  });

  const [codeForm, setCodeForm] = useState({
    jurisdictionId: '',
    taxCode: '',
    name: '',
    taxCategory: 'GST_VAT',
    scopeType: 'BOTH',
    outputTaxAccountId: '',
    inputTaxAccountId: '',
    withholdingAccountId: '',
    roundingMode: 'HALF_UP',
    roundingPrecision: '2',
    ratePercent: '18',
    effectiveFrom: new Date().toISOString().slice(0, 10),
    isInclusive: false
  });

  const [rateForm, setRateForm] = useState({
    taxCodeId: '',
    ratePercent: '',
    effectiveFrom: new Date().toISOString().slice(0, 10),
    isInclusive: false,
    notes: ''
  });

  const [groupForm, setGroupForm] = useState({
    groupCode: '',
    name: '',
    scopeType: 'BOTH',
    primaryTaxCodeId: '',
    secondaryTaxCodeId: '',
    secondaryApplyOn: 'COMPOUND_ON_PREVIOUS'
  });

  async function handleCreateJurisdiction(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await taxService.createJurisdiction(tenantContext, {
        ...jurForm,
        regionCode: jurForm.regionCode || null,
        authorityName: jurForm.authorityName || null
      });
      notify.success(`Tax jurisdiction "${jurForm.jurisdictionCode}" created.`);
      setJurForm((p) => ({
        ...p,
        jurisdictionCode: '',
        name: '',
        regionCode: '',
        authorityName: ''
      }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create tax jurisdiction.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateTaxCode(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await taxService.createTaxCode(tenantContext, {
        jurisdictionId: codeForm.jurisdictionId || null,
        taxCode: codeForm.taxCode,
        name: codeForm.name,
        taxCategory: codeForm.taxCategory,
        scopeType: codeForm.scopeType,
        outputTaxAccountId: codeForm.outputTaxAccountId || null,
        inputTaxAccountId: codeForm.inputTaxAccountId || null,
        withholdingAccountId: codeForm.withholdingAccountId || null,
        roundingMode: codeForm.roundingMode,
        roundingPrecision: Number(codeForm.roundingPrecision || 2),
        initialRate: {
          ratePercent: codeForm.ratePercent,
          effectiveFrom: codeForm.effectiveFrom,
          isInclusive: Boolean(codeForm.isInclusive)
        }
      });
      notify.success(`Tax code "${codeForm.taxCode}" created.`);
      setCodeForm((p) => ({ ...p, taxCode: '', name: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create tax code.');
    } finally {
      setBusy(false);
    }
  }

  async function handleAddRateVersion(e) {
    e.preventDefault();
    const targetId = rateForm.taxCodeId || taxCodes[0]?.id;
    if (!targetId) return;
    setBusy(true);
    try {
      await taxService.addTaxRateVersion(tenantContext, targetId, {
        ratePercent: rateForm.ratePercent,
        effectiveFrom: rateForm.effectiveFrom,
        isInclusive: Boolean(rateForm.isInclusive),
        notes: rateForm.notes || null
      });
      notify.success('New effective-dated tax rate version added.');
      setRateForm((p) => ({ ...p, ratePercent: '', notes: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to add rate version.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateGroup(e) {
    e.preventDefault();
    if (!groupForm.primaryTaxCodeId) return;
    setBusy(true);
    try {
      const items = [
        { taxCodeId: groupForm.primaryTaxCodeId, sequenceNo: 1, applyOn: 'BASE', isActive: true }
      ];
      if (
        groupForm.secondaryTaxCodeId &&
        groupForm.secondaryTaxCodeId !== groupForm.primaryTaxCodeId
      ) {
        items.push({
          taxCodeId: groupForm.secondaryTaxCodeId,
          sequenceNo: 2,
          applyOn: groupForm.secondaryApplyOn,
          isActive: true
        });
      }
      await taxService.createTaxGroup(tenantContext, {
        groupCode: groupForm.groupCode,
        name: groupForm.name,
        scopeType: groupForm.scopeType,
        items
      });
      notify.success(`Tax group "${groupForm.groupCode}" created.`);
      setGroupForm((p) => ({ ...p, groupCode: '', name: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create tax group.');
    } finally {
      setBusy(false);
    }
  }

  const activeGlOptions = [
    { value: '', label: 'None' },
    ...glAccounts
      .filter((a) => a.status === 'ACTIVE')
      .map((a) => ({ value: a.id, label: `${a.accountCode || a.account_code} - ${a.name}` }))
  ];

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.FINANCE_TAX_CONFIG_MANAGE}>
        <div className={styles.panelGrid}>
          <form onSubmit={handleCreateJurisdiction} className={styles.stack}>
            <h3>Create Tax Jurisdiction</h3>
            <div className={styles.formGrid}>
              <FormField label="Code" required>
                <TextInput
                  value={jurForm.jurisdictionCode}
                  onChange={(e) => setJurForm((p) => ({ ...p, jurisdictionCode: e.target.value }))}
                  placeholder="PK-FED"
                  required
                />
              </FormField>
              <FormField label="Name" required>
                <TextInput
                  value={jurForm.name}
                  onChange={(e) => setJurForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Federal Board of Revenue"
                  required
                />
              </FormField>
              <FormField label="Country ISO2" required>
                <TextInput
                  value={jurForm.countryCode}
                  onChange={(e) => setJurForm((p) => ({ ...p, countryCode: e.target.value }))}
                  maxLength={2}
                  required
                />
              </FormField>
              <FormField label="Filing Frequency">
                <SelectInput
                  value={jurForm.filingFrequency}
                  onChange={(e) => setJurForm((p) => ({ ...p, filingFrequency: e.target.value }))}
                  options={TAX_FILING_FREQUENCIES.map((v) => ({ value: v, label: v }))}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Save Jurisdiction
              </Button>
            </div>
          </form>

          <form onSubmit={handleCreateTaxCode} className={styles.stack}>
            <h3>Create Configurable Tax Code & Initial Rate</h3>
            <div className={styles.formGrid}>
              <FormField label="Tax Code" required>
                <TextInput
                  value={codeForm.taxCode}
                  onChange={(e) => setCodeForm((p) => ({ ...p, taxCode: e.target.value }))}
                  placeholder="GST-18"
                  required
                />
              </FormField>
              <FormField label="Name" required>
                <TextInput
                  value={codeForm.name}
                  onChange={(e) => setCodeForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Standard Sales Tax"
                  required
                />
              </FormField>
              <FormField label="Category">
                <SelectInput
                  value={codeForm.taxCategory}
                  onChange={(e) => setCodeForm((p) => ({ ...p, taxCategory: e.target.value }))}
                  options={TAX_CATEGORIES.map((v) => ({ value: v, label: v }))}
                />
              </FormField>
              <FormField label="Scope">
                <SelectInput
                  value={codeForm.scopeType}
                  onChange={(e) => setCodeForm((p) => ({ ...p, scopeType: e.target.value }))}
                  options={TAX_SCOPES.map((v) => ({ value: v, label: v }))}
                />
              </FormField>
              <FormField label="Rate %" required>
                <TextInput
                  type="number"
                  step="0.01"
                  value={codeForm.ratePercent}
                  onChange={(e) => setCodeForm((p) => ({ ...p, ratePercent: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Effective From" required>
                <TextInput
                  type="date"
                  value={codeForm.effectiveFrom}
                  onChange={(e) => setCodeForm((p) => ({ ...p, effectiveFrom: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Rounding Mode">
                <SelectInput
                  value={codeForm.roundingMode}
                  onChange={(e) => setCodeForm((p) => ({ ...p, roundingMode: e.target.value }))}
                  options={TAX_ROUNDING_MODES.map((v) => ({ value: v, label: v }))}
                />
              </FormField>
              <FormField label="Output GL Account">
                <SelectInput
                  value={codeForm.outputTaxAccountId}
                  onChange={(e) =>
                    setCodeForm((p) => ({ ...p, outputTaxAccountId: e.target.value }))
                  }
                  options={activeGlOptions}
                />
              </FormField>
              <FormField label="Input GL Account">
                <SelectInput
                  value={codeForm.inputTaxAccountId}
                  onChange={(e) =>
                    setCodeForm((p) => ({ ...p, inputTaxAccountId: e.target.value }))
                  }
                  options={activeGlOptions}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Create Tax Code
              </Button>
            </div>
          </form>
        </div>

        <div className={styles.panelGrid}>
          <form onSubmit={handleAddRateVersion} className={styles.stack}>
            <h3>Add Effective-Dated Rate Version</h3>
            <div className={styles.formGrid}>
              <FormField label="Tax Code" required>
                <SelectInput
                  value={rateForm.taxCodeId || taxCodes[0]?.id || ''}
                  onChange={(e) => setRateForm((p) => ({ ...p, taxCodeId: e.target.value }))}
                  options={
                    taxCodes.length > 0
                      ? taxCodes.map((c) => ({ value: c.id, label: `${c.taxCode} - ${c.name}` }))
                      : [{ value: '', label: 'Create a tax code first' }]
                  }
                />
              </FormField>
              <FormField label="New Rate %" required>
                <TextInput
                  type="number"
                  step="0.01"
                  value={rateForm.ratePercent}
                  onChange={(e) => setRateForm((p) => ({ ...p, ratePercent: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Effective From" required>
                <TextInput
                  type="date"
                  value={rateForm.effectiveFrom}
                  onChange={(e) => setRateForm((p) => ({ ...p, effectiveFrom: e.target.value }))}
                  required
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy || taxCodes.length === 0}>
                Publish Rate Version
              </Button>
            </div>
          </form>

          <form onSubmit={handleCreateGroup} className={styles.stack}>
            <h3>Create Multi-Component / Compound Tax Group</h3>
            <div className={styles.formGrid}>
              <FormField label="Group Code" required>
                <TextInput
                  value={groupForm.groupCode}
                  onChange={(e) => setGroupForm((p) => ({ ...p, groupCode: e.target.value }))}
                  placeholder="GRP-GST-CESS"
                  required
                />
              </FormField>
              <FormField label="Group Name" required>
                <TextInput
                  value={groupForm.name}
                  onChange={(e) => setGroupForm((p) => ({ ...p, name: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Primary Tax Code" required>
                <SelectInput
                  value={groupForm.primaryTaxCodeId || taxCodes[0]?.id || ''}
                  onChange={(e) =>
                    setGroupForm((p) => ({ ...p, primaryTaxCodeId: e.target.value }))
                  }
                  options={
                    taxCodes.length > 0
                      ? taxCodes.map((c) => ({ value: c.id, label: c.taxCode }))
                      : [{ value: '', label: 'No tax codes' }]
                  }
                />
              </FormField>
              <FormField label="Secondary Component">
                <SelectInput
                  value={groupForm.secondaryTaxCodeId}
                  onChange={(e) =>
                    setGroupForm((p) => ({ ...p, secondaryTaxCodeId: e.target.value }))
                  }
                  options={[
                    { value: '', label: 'None (Single Component)' },
                    ...taxCodes.map((c) => ({ value: c.id, label: c.taxCode }))
                  ]}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy || taxCodes.length === 0}>
                Save Tax Group
              </Button>
            </div>
          </form>
        </div>
      </PermissionGate>

      <h3>Tax Jurisdictions ({jurisdictions.length})</h3>
      {jurisdictions.length === 0 ? (
        <EmptyState
          title="No tax jurisdictions"
          description="Create a jurisdiction to group statutory authorities."
        />
      ) : (
        <DataTable
          rows={jurisdictions}
          columns={[
            { key: 'jurisdictionCode', label: 'Code' },
            { key: 'name', label: 'Authority / Jurisdiction' },
            { key: 'countryCode', label: 'Country' },
            { key: 'filingFrequency', label: 'Filing' },
            { key: 'currencyCode', label: 'Currency' },
            {
              key: 'isActive',
              label: 'Status',
              render: (r) => (
                <StatusBadge variant={r.isActive ? 'success' : 'neutral'}>
                  {r.isActive ? 'ACTIVE' : 'INACTIVE'}
                </StatusBadge>
              )
            }
          ]}
        />
      )}

      <h3>Configured Tax Codes & Effective Rate Versions ({taxCodes.length})</h3>
      {taxCodes.length === 0 ? (
        <EmptyState
          title="No tax codes"
          description="Create a configurable tax code with an effective-dated rate."
        />
      ) : (
        <DataTable
          rows={taxCodes}
          columns={[
            { key: 'taxCode', label: 'Code' },
            { key: 'name', label: 'Name' },
            { key: 'taxCategory', label: 'Category' },
            { key: 'scopeType', label: 'Scope' },
            {
              key: 'rounding',
              label: 'Rounding',
              render: (r) => `${r.roundingMode} (${r.roundingPrecision}dp)`
            },
            {
              key: 'rates',
              label: 'Active / Historical Rates',
              render: (r) =>
                (r.rateVersions || [])
                  .map(
                    (rv) =>
                      `v${rv.versionNumber}: ${Number(rv.ratePercent)}% from ${rv.effectiveFrom} [${rv.status}]`
                  )
                  .join(' | ') || 'None'
            }
          ]}
        />
      )}

      <h3>Multi-Component Tax Groups ({taxGroups.length})</h3>
      {taxGroups.length > 0 && (
        <DataTable
          rows={taxGroups}
          columns={[
            { key: 'groupCode', label: 'Group Code' },
            { key: 'name', label: 'Name' },
            { key: 'scopeType', label: 'Scope' },
            {
              key: 'components',
              label: 'Components',
              render: (r) =>
                (r.items || [])
                  .map((it) => `${it.sequenceNo}. ${it.taxCode || it.taxCodeId} (${it.applyOn})`)
                  .join(', ')
            }
          ]}
        />
      )}
    </div>
  );
}
