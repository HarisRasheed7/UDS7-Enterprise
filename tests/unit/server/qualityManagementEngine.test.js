'use strict';

const qmEngine = require('../../../server/src/modules/quality/domain/qmEvaluationEngine');

describe('Quality Management Domain Engine', () => {
  test('computes deterministic sample quantities for FIXED_QTY, PERCENTAGE, and FULL_100', () => {
    expect(
      qmEngine.computeSampleQty({
        inspectedQty: '50.0000',
        samplingType: 'FIXED_QTY',
        sampleSizeValue: '8.0000'
      })
    ).toBe('8.0000');

    expect(
      qmEngine.computeSampleQty({
        inspectedQty: '40.0000',
        samplingType: 'PERCENTAGE',
        sampleSizeValue: '15.0000'
      })
    ).toBe('6.0000');

    expect(
      qmEngine.computeSampleQty({
        inspectedQty: '12.0000',
        samplingType: 'FULL_100',
        sampleSizeValue: '1.0000'
      })
    ).toBe('12.0000');
  });

  test('validates checkpoint definitions and evaluates numeric, boolean, and visual checks', () => {
    const defs = qmEngine.validateCheckpointDefinitions([
      {
        checkpointCode: 'dim-01',
        checkpointName: 'Diameter mm',
        checkType: 'NUMERIC_RANGE',
        minValue: '9.8000',
        maxValue: '10.2000',
        isCritical: true
      },
      {
        checkpointCode: 'seal-01',
        checkpointName: 'Hermetic Seal',
        checkType: 'BOOLEAN_PASS_FAIL'
      },
      {
        checkpointCode: 'vis-01',
        checkpointName: 'Surface Finish',
        checkType: 'VISUAL_GRADE',
        acceptableGrades: ['A', 'B']
      }
    ]);

    expect(defs[0].checkpointCode).toBe('DIM-01');
    expect(defs[1].expectedBoolean).toBe(true);

    const passNum = qmEngine.evaluateCheckpointMeasurement({
      checkpoint: defs[0],
      measurement: { measuredValue: '10.1000' }
    });
    expect(passNum.isPassed).toBe(true);

    const failNum = qmEngine.evaluateCheckpointMeasurement({
      checkpoint: defs[0],
      measurement: { measuredValue: '10.5000' }
    });
    expect(failNum.isPassed).toBe(false);
    expect(failNum.isCritical).toBe(true);

    const failGrade = qmEngine.evaluateCheckpointMeasurement({
      checkpoint: defs[2],
      measurement: { measuredGrade: 'C' }
    });
    expect(failGrade.isPassed).toBe(false);
  });

  test('enforces SoD on disposition approval and prevents closing NCR with open CAPA', () => {
    expect(() =>
      qmEngine.validateDispositionTransition({
        inspection: {
          inspection_number: 'INS-000001',
          status: 'PENDING_APPROVAL',
          disposition: 'PENDING',
          submitted_by: 'user-maker',
          failed_qty: '0.0000'
        },
        disposition: 'ACCEPT',
        actorUserId: 'user-maker'
      })
    ).toThrow(/SOD_QUALITY_DISPOSITION_APPROVAL/);

    const ok = qmEngine.validateDispositionTransition({
      inspection: {
        inspection_number: 'INS-000001',
        status: 'PENDING_APPROVAL',
        disposition: 'PENDING',
        submitted_by: 'user-maker',
        failed_qty: '0.0000'
      },
      disposition: 'ACCEPT',
      actorUserId: 'user-checker'
    });
    expect(ok.nextStatus).toBe('PASSED');
    expect(ok.targetLotQcStatus).toBe('RELEASED');

    expect(() =>
      qmEngine.validateNcrTransition({
        ncr: { ncr_number: 'NCR-000001', status: 'CAPA_REQUIRED', requires_capa: true },
        nextStatus: 'CLOSED',
        capas: [{ capa_number: 'CAPA-000001', status: 'IN_PROGRESS' }]
      })
    ).toThrow(/unverified CAPA/);
  });
});
