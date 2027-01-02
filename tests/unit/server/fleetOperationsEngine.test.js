'use strict';

const engine = require('../../../server/src/modules/fleet/domain/fleetOperationsEngine');

describe('Fleet Operations & Compliance Domain Engine', () => {
  test('evaluates configurable jurisdiction compliance and blocks trip dispatch when mandatory document is expired', () => {
    const vehicle = {
      id: 'v-1',
      plate_number: 'LEA-26-7788',
      jurisdiction_code: 'PK-PUNJAB',
      current_odometer_km: '15000.00',
      status: 'ACTIVE'
    };
    const rules = [
      {
        rule_code: 'PUNJAB-FIT',
        jurisdiction_code: 'PK-PUNJAB',
        document_type: 'FITNESS_CERT',
        warning_days_before_expiry: 30,
        is_mandatory: true,
        block_dispatch_on_expiry: true,
        status: 'ACTIVE'
      }
    ];
    const expiredDocs = [
      {
        document_type: 'FITNESS_CERT',
        document_number: 'FIT-001',
        expiry_date: '2026-12-01',
        status: 'ACTIVE'
      }
    ];

    const blockedEval = engine.evaluateVehicleCompliance({
      vehicle,
      rules,
      documents: expiredDocs,
      referenceDate: '2027-01-02'
    });
    expect(blockedEval.complianceStatus).toBe('NON_COMPLIANT');
    expect(blockedEval.dispatchBlocked).toBe(true);
    expect(() =>
      engine.assertTripDispatchAllowed({
        vehicle,
        complianceEvaluation: blockedEval,
        startOdometerKm: '15000.00',
        referenceDate: '2027-01-02'
      })
    ).toThrow(/Dispatch blocked by jurisdiction compliance/i);

    const renewedDocs = [
      {
        document_type: 'FITNESS_CERT',
        document_number: 'FIT-002',
        expiry_date: '2027-12-31',
        status: 'ACTIVE'
      }
    ];
    const validEval = engine.evaluateVehicleCompliance({
      vehicle,
      rules,
      documents: renewedDocs,
      referenceDate: '2027-01-02'
    });
    expect(validEval.complianceStatus).toBe('COMPLIANT');
    expect(validEval.dispatchBlocked).toBe(false);
  });

  test('computes trip distance, fuel efficiency, PKR TCO, maintenance due status, and sensitive PII redaction', () => {
    const metrics = engine.computeCompletedTripMetrics({
      trip: { trip_number: 'TRP-000001', status: 'IN_PROGRESS', start_odometer_km: '15000.00' },
      endOdometerKm: '15450.00'
    });
    expect(metrics.distanceKm).toBe('450.00');

    expect(
      engine.evaluateMaintenanceDueStatus(
        { status: 'SCHEDULED', next_due_odometer_km: '15400.00', next_due_date: '2027-06-01' },
        '15450.00',
        '2027-01-02'
      )
    ).toBe('OVERDUE');

    const tco = engine.computeVehicleUtilizationAndCosts({
      vehicle: {
        id: 'v-1',
        vehicle_code: 'VEH-000001',
        plate_number: 'LEA-26-7788',
        vehicle_type: 'VAN',
        status: 'ACTIVE',
        current_odometer_km: '15450.00'
      },
      trips: [{ vehicle_id: 'v-1', status: 'COMPLETED', distance_km: '450.00' }],
      fuelExpenses: [
        {
          vehicle_id: 'v-1',
          status: 'APPROVED',
          entry_kind: 'FUEL',
          fuel_liters: '45.000',
          total_amount_pkr: '12600.0000'
        },
        {
          vehicle_id: 'v-1',
          status: 'APPROVED',
          entry_kind: 'TOLL',
          total_amount_pkr: '1400.0000'
        }
      ],
      documents: [{ vehicle_id: 'v-1', renewal_cost_pkr: '5000.0000' }],
      maintenanceSchedules: [
        { vehicle_id: 'v-1', status: 'COMPLETED', actual_cost_pkr: '3500.0000' }
      ]
    });
    expect(tco.totalDistanceKm).toBe('450.00');
    expect(tco.fuelEfficiencyKmPerL).toBe('10.00');
    expect(tco.totalTcoPkr).toBe('22500.0000');
    expect(tco.costPerKmPkr).toBe('50.0000');

    const maskedDriver = engine.redactDriverRow(
      {
        id: 'd-1',
        driver_code: 'DRV-000001',
        full_name: 'Tariq Mahmood',
        license_number: 'LHR-884412',
        national_id: '35202-1234567-1',
        personal_phone: '0300-1112233',
        home_address: 'Model Town Lahore'
      },
      false
    );
    expect(maskedDriver.licenseNumber).toBe('***4412');
    expect(maskedDriver.nationalId).toBeNull();
    expect(maskedDriver.homeAddress).toBeNull();
    expect(maskedDriver.sensitiveDataMasked).toBe(true);
  });
});
