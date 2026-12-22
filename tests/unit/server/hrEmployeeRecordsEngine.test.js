'use strict';

const hrDomain = require('../../../server/src/modules/hr/domain');

describe('Phase 36 HR & Employee Records Domain Engine (Privacy, Hierarchy & PKR Compensation)', () => {
  it('masks PII, bank details, contracts, and documents unless explicit HR privacy permissions are granted', () => {
    const rawEmp = {
      id: 'emp-1',
      organizationId: 'org-1',
      employeeCode: 'EMP-000001',
      fullName: 'Sara Tariq',
      employmentType: 'FULL_TIME',
      employmentStatus: 'ACTIVE',
      hireDate: '2026-01-15',
      nationalIdNumber: '35202-1234567-1',
      personalPhone: '+92-300-1112233',
      homeAddress: 'Lahore',
      bankName: 'HBL',
      bankAccountNumber: '001122334455',
      bankIban: 'PK36HABB00001122334455',
      emergencyContacts: [{ contactName: 'Ali Tariq', phone: '0300-9998877' }],
      contracts: [{ contractNumber: 'CNT-000001', baseSalary: '180000.0000', status: 'ACTIVE' }],
      documents: [{ documentId: 'doc-1', documentCategory: 'CONTRACT' }],
      skills: [{ skillCode: 'IFRS', proficiencyLevel: 'EXPERT' }],
      version: 1
    };

    const basicOnly = hrDomain.redactEmployeeProfile(rawEmp, {
      canViewPersonal: false,
      canViewBank: false,
      canViewCompensation: false,
      canViewDocuments: false
    });
    expect(basicOnly.employeeCode).toBe('EMP-000001');
    expect(basicOnly.nationalIdNumber).toBeUndefined();
    expect(basicOnly.bankAccountNumber).toBeUndefined();
    expect(basicOnly.emergencyContacts).toBeUndefined();
    expect(basicOnly.contracts).toBeUndefined();
    expect(basicOnly.documents).toBeUndefined();
    expect(basicOnly.skills).toHaveLength(1);
    expect(basicOnly.accessFlags.personalVisible).toBe(false);

    const fullAccess = hrDomain.redactEmployeeProfile(rawEmp, {
      canViewPersonal: true,
      canViewBank: true,
      canViewCompensation: true,
      canViewDocuments: true
    });
    expect(fullAccess.nationalIdNumber).toBe('35202-1234567-1');
    expect(fullAccess.bankIban).toBe('PK36HABB00001122334455');
    expect(fullAccess.contracts).toHaveLength(1);
    expect(fullAccess.documents).toHaveLength(1);
  });

  it('prevents circular reporting chains, enforces position headcount caps, and validates lifecycle SoD', () => {
    const rows = [
      { id: 'e1', managerEmployeeId: null },
      { id: 'e2', managerEmployeeId: 'e1' },
      { id: 'e3', managerEmployeeId: 'e2' }
    ];

    expect(() => hrDomain.assertNoManagerCycle('e1', 'e1', rows)).toThrow(/own reporting manager/);
    expect(() => hrDomain.assertNoManagerCycle('e1', 'e3', rows)).toThrow(/Circular manager/);
    expect(() => hrDomain.assertNoManagerCycle('e3', 'e1', rows)).not.toThrow();

    expect(() =>
      hrDomain.assertPositionHeadcountCapacity(
        { positionCode: 'POS-1', status: 'ACTIVE', headcountLimit: 2 },
        2,
        true
      )
    ).toThrow(/headcount limit/);

    expect(() =>
      hrDomain.assertLifecycleEventDecidable(
        {
          eventNumber: 'HRL-000001',
          status: 'SUBMITTED',
          createdBy: 'u-hr1',
          submittedBy: 'u-hr1'
        },
        'u-hr1'
      )
    ).toThrow(/SOD_HR_LIFECYCLE_APPROVAL/);
  });

  it('resolves termination/rehire lifecycle states and computes deterministic PKR payroll commitments', () => {
    const emp = {
      id: 'e1',
      departmentId: 'd1',
      positionId: 'p1',
      managerEmployeeId: null,
      employmentStatus: 'PROBATION',
      terminationDate: null
    };

    const confirmed = hrDomain.resolveLifecycleUpdates(emp, {
      eventType: 'PROBATION_CONFIRM',
      effectiveDate: '2026-04-01'
    });
    expect(confirmed.employmentStatus).toBe('ACTIVE');

    const terminated = hrDomain.resolveLifecycleUpdates(emp, {
      eventType: 'TERMINATION',
      effectiveDate: '2026-09-30'
    });
    expect(terminated.employmentStatus).toBe('TERMINATED');
    expect(terminated.terminationDate).toBe('2026-09-30');

    const summary = hrDomain.computeHeadcountSummary(
      [
        { employmentStatus: 'ACTIVE', isArchived: false },
        { employmentStatus: 'PROBATION', isArchived: false },
        { employmentStatus: 'TERMINATED', isArchived: false }
      ],
      [
        { status: 'ACTIVE', baseSalary: '200000.0000', allowancesAmount: '25000.0000' },
        { status: 'SUPERSEDED', baseSalary: '150000.0000', allowancesAmount: '10000.0000' }
      ]
    );
    expect(summary.activeCount).toBe(1);
    expect(summary.probationCount).toBe(1);
    expect(summary.terminatedOrArchived).toBe(1);
    expect(summary.totalMonthlyPayrollCommitment).toBe('225000.0000');
  });
});
