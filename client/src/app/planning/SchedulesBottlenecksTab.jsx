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
import { productionPlanningService } from '../../services';
import styles from './planning.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS, PP_SCHEDULING_MODES, formatCurrencyDisplay } = shared;

export function SchedulesBottlenecksTab({
  tenantContext,
  schedules = [],
  auditEvents = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);
  const [selectedSchedule, setSelectedSchedule] = useState(null);

  const today = new Date().toISOString().slice(0, 10);
  const nextMonth = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);

  const [form, setForm] = useState({
    name: 'Bi-Weekly Finite Schedule',
    horizonStart: today,
    horizonEnd: nextMonth,
    schedulingMode: 'FINITE_CAPACITY',
    submitImmediately: true
  });

  async function inspectSchedule(scheduleId) {
    try {
      const detail = await productionPlanningService.getScheduleById(tenantContext, scheduleId);
      setSelectedSchedule(detail);
    } catch (err) {
      notify.error(err?.message || 'Unable to inspect production schedule.');
    }
  }

  async function handleGenerate(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const created = await productionPlanningService.createSchedule(tenantContext, {
        ...form,
        currencyCode
      });
      notify.success(`Schedule "${created.scheduleNumber}" generated.`);
      setSelectedSchedule(created);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to generate production schedule.');
    } finally {
      setBusy(false);
    }
  }

  async function handleApprove(sch) {
    setBusy(true);
    try {
      const decided = await productionPlanningService.decideSchedule(tenantContext, sch.id, {
        decision: 'APPROVE',
        expectedVersion: sch.version
      });
      notify.success(`Schedule ${decided.scheduleNumber} approved.`);
      setSelectedSchedule(decided);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to approve schedule.');
    } finally {
      setBusy(false);
    }
  }

  async function handleReplan(sch) {
    setBusy(true);
    try {
      const replanned = await productionPlanningService.replanSchedule(tenantContext, sch.id, {
        expectedVersion: sch.version
      });
      notify.success(`Schedule ${replanned.scheduleNumber} re-planned safely.`);
      setSelectedSchedule(replanned);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to re-plan schedule.');
    } finally {
      setBusy(false);
    }
  }

  async function handleReleaseOrder(po) {
    setBusy(true);
    try {
      const out = await productionPlanningService.releasePlannedOrder(tenantContext, po.id, {});
      notify.success(`Released ${po.plannedOrderNumber} -> MO ${out.productionOrder.moNumber}`);
      if (selectedSchedule) await inspectSchedule(selectedSchedule.id);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to release planned order.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.PLANNING_SCHEDULE_MANAGE}>
        <form onSubmit={handleGenerate} className={styles.stack}>
          <h3>Generate Finite Production Schedule</h3>
          <div className={styles.formGrid}>
            <FormField label="Schedule Name" required>
              <TextInput
                value={form.name}
                onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Horizon Start" required>
              <TextInput
                type="date"
                value={form.horizonStart}
                onChange={(e) => setForm((p) => ({ ...p, horizonStart: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Horizon End" required>
              <TextInput
                type="date"
                value={form.horizonEnd}
                onChange={(e) => setForm((p) => ({ ...p, horizonEnd: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Scheduling Mode">
              <SelectInput
                value={form.schedulingMode}
                onChange={(e) => setForm((p) => ({ ...p, schedulingMode: e.target.value }))}
                options={PP_SCHEDULING_MODES.map((m) => ({ value: m, label: m }))}
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button type="submit" disabled={busy}>
              Run Finite Scheduler
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div>
        <h3>Production Schedules ({schedules.length})</h3>
        {schedules.length === 0 ? (
          <EmptyState
            title="No schedules generated yet"
            description="Add demand forecasts in Tab 1 and run the finite capacity scheduler above."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'scheduleNumber', label: 'Schedule #' },
              { key: 'name', label: 'Name' },
              { key: 'schedulingMode', label: 'Mode' },
              { key: 'totalPlannedOrders', label: 'Orders' },
              { key: 'totalBottleneckCount', label: 'Bottlenecks' },
              { key: 'totalExceptionCount', label: 'Exceptions' },
              {
                key: 'estimatedTotalCost',
                label: 'Est. Cost',
                render: (row) => formatCurrencyDisplay(row.estimatedTotalCost, currencyCode)
              },
              {
                key: 'status',
                label: 'Status',
                render: (row) => <StatusBadge status={row.status} />
              },
              {
                key: 'actions',
                label: 'Inspect',
                render: (row) => (
                  <Button size="sm" variant="secondary" onClick={() => inspectSchedule(row.id)}>
                    Inspect
                  </Button>
                )
              }
            ]}
            rows={schedules}
          />
        )}
      </div>

      {selectedSchedule ? (
        <div className={styles.stack}>
          <div className={styles.detailCard}>
            <div className={styles.actionsRow}>
              <strong>
                {selectedSchedule.scheduleNumber} · {selectedSchedule.name} (
                {selectedSchedule.status})
              </strong>
              <PermissionGate permission={PERMISSIONS.PLANNING_SCHEDULE_APPROVE}>
                {(selectedSchedule.status === 'DRAFT' ||
                  selectedSchedule.status === 'PENDING_APPROVAL') && (
                  <Button size="sm" disabled={busy} onClick={() => handleApprove(selectedSchedule)}>
                    Approve Baseline
                  </Button>
                )}
              </PermissionGate>
              <PermissionGate permission={PERMISSIONS.PLANNING_SCHEDULE_MANAGE}>
                {selectedSchedule.status !== 'RELEASED' &&
                  selectedSchedule.status !== 'SUPERSEDED' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => handleReplan(selectedSchedule)}
                    >
                      Re-plan Unreleased
                    </Button>
                  )}
              </PermissionGate>
            </div>
          </div>

          <h3>Planned Orders ({(selectedSchedule.plannedOrders || []).length})</h3>
          <DataTable
            columns={[
              { key: 'plannedOrderNumber', label: 'Planned Order #' },
              { key: 'productSku', label: 'SKU' },
              { key: 'plannedQty', label: 'Qty' },
              { key: 'priority', label: 'Priority' },
              { key: 'scheduledStartDate', label: 'Start' },
              { key: 'scheduledEndDate', label: 'End' },
              { key: 'materialReadiness', label: 'Materials' },
              {
                key: 'status',
                label: 'Status',
                render: (row) => <StatusBadge status={row.status} />
              },
              {
                key: 'release',
                label: 'Release to MO',
                render: (row) =>
                  row.status === 'RELEASED' ? (
                    <span>{row.releasedMoNumber}</span>
                  ) : ['APPROVED', 'PARTIALLY_RELEASED'].includes(selectedSchedule.status) ? (
                    <PermissionGate permission={PERMISSIONS.PLANNING_SCHEDULE_RELEASE}>
                      <Button size="sm" disabled={busy} onClick={() => handleReleaseOrder(row)}>
                        Release
                      </Button>
                    </PermissionGate>
                  ) : (
                    <span className={styles.muted}>Needs Approval</span>
                  )
              }
            ]}
            rows={selectedSchedule.plannedOrders || []}
          />

          {(selectedSchedule.exceptions || []).length > 0 ? (
            <>
              <h3>Capacity & Material Exceptions ({selectedSchedule.exceptions.length})</h3>
              <DataTable
                columns={[
                  { key: 'exceptionType', label: 'Type' },
                  { key: 'severity', label: 'Severity' },
                  { key: 'exceptionDate', label: 'Date' },
                  { key: 'message', label: 'Message' }
                ]}
                rows={selectedSchedule.exceptions}
              />
            </>
          ) : null}
        </div>
      ) : null}

      <div>
        <h3>Planning Audit Trail ({auditEvents.length})</h3>
        {auditEvents.length > 0 ? (
          <DataTable
            columns={[
              { key: 'documentNumber', label: 'Document #' },
              { key: 'eventType', label: 'Event' },
              { key: 'summary', label: 'Summary' }
            ]}
            rows={auditEvents.slice(0, 20)}
          />
        ) : null}
      </div>
    </div>
  );
}
