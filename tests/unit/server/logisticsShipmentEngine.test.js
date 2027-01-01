'use strict';

const logDomain = require('../../../server/src/modules/logistics/domain');

describe('Logistics & Shipment Tracking Domain Engine', () => {
  test('calculates freight charges, tracking URLs, and pick/pack line validations', () => {
    expect(
      logDomain.resolveShippingChargePkr({
        carrier: { default_charge_pkr: '350.0000' },
        route: { base_rate_pkr: '500.0000' }
      })
    ).toBe('850.0000');

    expect(logDomain.buildTrackingUrl('https://track.pk/q/{trackingNumber}', 'TRK-0001')).toBe(
      'https://track.pk/q/TRK-0001'
    );

    const packed = logDomain.planPickPackLines({
      shipment: { shipment_number: 'SHP-000001', status: 'DRAFT' },
      stage: 'PACKED',
      existingLines: [
        { id: 'ln1', line_number: 1, planned_qty: '10.0000', picked_qty: '0', packed_qty: '0' }
      ],
      requestedLines: [{ lineId: 'ln1', packedQty: '6.0000', packageLabel: 'BOX-1' }]
    });
    expect(packed[0].pickedQty).toBe('6.0000');
    expect(packed[0].packedQty).toBe('6.0000');

    expect(() =>
      logDomain.planPickPackLines({
        shipment: { shipment_number: 'SHP-000001', status: 'PICKING' },
        stage: 'PACKED',
        existingLines: [
          {
            id: 'ln1',
            line_number: 1,
            planned_qty: '5.0000',
            picked_qty: '3.0000',
            packed_qty: '0'
          }
        ],
        requestedLines: [{ lineId: 'ln1', pickedQty: '3.0000', packedQty: '4.0000' }]
      })
    ).toThrow(/cannot exceed picked quantity/);
  });

  test('enforces packed-before-dispatch, carrier retry state, SoD POD confirmation, and cancel blocks', () => {
    expect(() =>
      logDomain.validateDispatchTransition({
        shipment: { shipment_number: 'SHP-000001', status: 'DRAFT' },
        lines: []
      })
    ).toThrow(/must be PACKED/);

    const failedSync = logDomain.validateDispatchTransition({
      shipment: { shipment_number: 'SHP-000001', status: 'PACKED', carrier_retry_count: 0 },
      lines: [{ id: 'ln1', packed_qty: '4.0000' }],
      carrier: {
        integration_connector_key: 'carrier.tcs.pk',
        tracking_url_template: 'https://tcs/{trackingNumber}'
      },
      simulateCarrierFailure: true
    });
    expect(failedSync.carrierSyncStatus).toBe('FAILED');
    expect(failedSync.carrierRetryCount).toBe(1);

    const retry = logDomain.validateCarrierRetry({
      shipment: {
        shipment_number: 'SHP-000001',
        status: 'DISPATCHED',
        carrier_retry_count: 1,
        tracking_number: 'TRK-SHP-000001'
      },
      simulateCarrierFailure: false
    });
    expect(retry.carrierSyncStatus).toBe('SYNCED');
    expect(retry.carrierRetryCount).toBe(2);

    expect(() =>
      logDomain.validatePodTransition({
        shipment: {
          shipment_number: 'SHP-000001',
          status: 'OUT_FOR_DELIVERY',
          dispatched_by: 'user-dispatch'
        },
        payload: { deliveryOutcome: 'DELIVERED_FULL', recipientName: 'Ali' },
        actorUserId: 'user-dispatch'
      })
    ).toThrow(/SOD_LOGISTICS_DELIVERY_HANDOFF/);

    expect(() =>
      logDomain.validateCancelShipment({
        shipment: { shipment_number: 'SHP-000001', status: 'DISPATCHED' }
      })
    ).toThrow(/Cannot cancel shipment/);
  });
});
