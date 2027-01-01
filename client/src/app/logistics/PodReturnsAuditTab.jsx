'use client';

import { useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  FormField,
  PermissionGate,
  SelectInput,
  StatusBadge,
  TextInput
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { logisticsService } from '../../services';
import styles from './logistics.module.css';

const { LOG_POD_OUTCOMES, PERMISSIONS } = shared;

export function PodReturnsAuditTab({ tenantContext, shipments = [], auditEvents = [], onRefresh }) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const podEligible = shipments.filter((s) =>
    ['DISPATCHED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'].includes(s.status)
  );
  const failedShipments = shipments.filter((s) => s.status === 'FAILED_DELIVERY');

  const [podForm, setPodForm] = useState({
    shipmentId: '',
    deliveryOutcome: 'DELIVERED_FULL',
    recipientName: '',
    signatureRef: 'SIG-CAPTURED',
    failureReason: ''
  });

  async function handleRecordPod(e) {
    e.preventDefault();
    if (!podForm.shipmentId) {
      notify.error('Select an active shipment.');
      return;
    }
    setBusy(true);
    try {
      await logisticsService.recordProofOfDelivery(tenantContext, podForm.shipmentId, {
        deliveryOutcome: podForm.deliveryOutcome,
        recipientName: podForm.recipientName.trim() || null,
        signatureRef: podForm.signatureRef.trim() || null,
        failureReason: podForm.failureReason.trim() || null
      });
      notify.success('Proof of Delivery / Delivery status recorded.');
      setPodForm((p) => ({ ...p, recipientName: '', failureReason: '' }));
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to record POD.');
    } finally {
      setBusy(false);
    }
  }

  async function handleHandoffReturn(sh) {
    setBusy(true);
    try {
      const res = await logisticsService.handoffFailedDeliveryToReturn(tenantContext, sh.id, {
        reason: 'Customer refused failed delivery; return to stock',
        returnToStock: true
      });
      notify.success(`Created Sales Return ${res.salesReturn.returnNumber}.`);
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to handoff to Sales Return.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.LOGISTICS_POD_RECORD}>
        <form onSubmit={handleRecordPod} className={styles.detailCard}>
          <h3>Capture Proof of Delivery (SoD Maker-Checker) / Failed Delivery</h3>
          <div className={styles.formGrid}>
            <FormField label="Dispatched Shipment" required>
              <SelectInput
                value={podForm.shipmentId}
                onChange={(e) => setPodForm((p) => ({ ...p, shipmentId: e.target.value }))}
                options={[
                  { value: '', label: 'Select Dispatched Shipment' },
                  ...podEligible.map((s) => ({
                    value: s.id,
                    label: `${s.shipment_number} (${s.tracking_number || s.status})`
                  }))
                ]}
              />
            </FormField>
            <FormField label="Outcome">
              <SelectInput
                value={podForm.deliveryOutcome}
                onChange={(e) => setPodForm((p) => ({ ...p, deliveryOutcome: e.target.value }))}
                options={LOG_POD_OUTCOMES.map((o) => ({ value: o, label: o }))}
              />
            </FormField>
            <FormField label="Recipient Name">
              <TextInput
                value={podForm.recipientName}
                onChange={(e) => setPodForm((p) => ({ ...p, recipientName: e.target.value }))}
                placeholder="Salman Tariq"
              />
            </FormField>
            <FormField label="Signature Ref">
              <TextInput
                value={podForm.signatureRef}
                onChange={(e) => setPodForm((p) => ({ ...p, signatureRef: e.target.value }))}
              />
            </FormField>
            <FormField label="Failure Reason (if failed)">
              <TextInput
                value={podForm.failureReason}
                onChange={(e) => setPodForm((p) => ({ ...p, failureReason: e.target.value }))}
                placeholder="Consignee unavailable / refused"
              />
            </FormField>
          </div>
          <div className={styles.actionsRow} style={{ marginTop: '0.75rem' }}>
            <Button type="submit" disabled={busy}>
              Submit POD
            </Button>
          </div>
        </form>
      </PermissionGate>

      {failedShipments.length > 0 && (
        <div>
          <h3>Failed Deliveries Pending Return Handoff</h3>
          <DataTable
            rows={failedShipments}
            columns={[
              { key: 'shipment_number', label: 'Shipment #' },
              { key: 'sales_order_number', label: 'Sales Order #' },
              { key: 'tracking_number', label: 'Tracking #' },
              {
                key: 'status',
                label: 'Status',
                render: (r) => <StatusBadge status={r.status} />
              },
              {
                key: 'actions',
                label: 'Recovery',
                render: (r) => (
                  <PermissionGate permission={PERMISSIONS.LOGISTICS_POD_RECORD}>
                    <Button size="sm" disabled={busy} onClick={() => handleHandoffReturn(r)}>
                      Handoff to Sales Return
                    </Button>
                  </PermissionGate>
                )
              }
            ]}
          />
        </div>
      )}

      <div>
        <h3>Immutable Logistics Audit Trail</h3>
        <DataTable
          rows={auditEvents}
          columns={[
            { key: 'sequence_no', label: 'Seq #' },
            { key: 'entity_type', label: 'Entity' },
            { key: 'document_number', label: 'Document #' },
            { key: 'event_type', label: 'Event' },
            { key: 'summary', label: 'Summary' }
          ]}
        />
      </div>
    </div>
  );
}
