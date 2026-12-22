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
import { hrService } from '../../services';
import styles from './hr.module.css';

const { HR_EMPLOYMENT_TYPES, HR_POSITION_CATEGORIES, PERMISSIONS } = shared;

function statusVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'ACTIVE':
      return 'success';
    case 'PROBATION':
    case 'ONBOARDING':
    case 'ON_LEAVE':
      return 'warning';
    case 'SUSPENDED':
    case 'TERMINATED':
    case 'ARCHIVED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function DirectoryPositionsTab({
  tenantContext,
  departments = [],
  positions = [],
  skills = [],
  employees = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);
  const [selectedEmp, setSelectedEmp] = useState(null);

  const [posForm, setPosForm] = useState({
    positionCode: '',
    title: '',
    departmentId: '',
    jobGrade: '',
    employmentCategory: 'STAFF',
    headcountLimit: ''
  });

  const [skillForm, setSkillForm] = useState({
    skillCode: '',
    name: '',
    category: ''
  });

  const [empForm, setEmpForm] = useState({
    fullName: '',
    workEmail: '',
    workPhone: '',
    departmentId: '',
    positionId: '',
    managerEmployeeId: '',
    employmentType: 'FULL_TIME',
    hireDate: new Date().toISOString().slice(0, 10),
    nationalIdNumber: '',
    bankName: '',
    bankAccountNumber: ''
  });

  async function handleCreatePosition(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await hrService.createPosition(tenantContext, {
        positionCode: posForm.positionCode,
        title: posForm.title,
        departmentId: posForm.departmentId || null,
        jobGrade: posForm.jobGrade || null,
        employmentCategory: posForm.employmentCategory,
        headcountLimit: posForm.headcountLimit ? Number(posForm.headcountLimit) : null
      });
      notify.success(`Position "${posForm.positionCode}" created.`);
      setPosForm((p) => ({ ...p, positionCode: '', title: '', jobGrade: '', headcountLimit: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create HR position.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateSkill(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await hrService.createSkill(tenantContext, {
        skillCode: skillForm.skillCode,
        name: skillForm.name,
        category: skillForm.category || null
      });
      notify.success(`Skill "${skillForm.skillCode}" created.`);
      setSkillForm({ skillCode: '', name: '', category: '' });
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create HR skill.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateEmployee(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await hrService.createEmployee(tenantContext, {
        fullName: empForm.fullName,
        workEmail: empForm.workEmail || null,
        workPhone: empForm.workPhone || null,
        departmentId: empForm.departmentId || null,
        positionId: empForm.positionId || null,
        managerEmployeeId: empForm.managerEmployeeId || null,
        employmentType: empForm.employmentType,
        hireDate: empForm.hireDate,
        nationalIdNumber: empForm.nationalIdNumber || null,
        bankName: empForm.bankName || null,
        bankAccountNumber: empForm.bankAccountNumber || null
      });
      notify.success(`Employee "${empForm.fullName}" onboarded.`);
      setEmpForm((p) => ({
        ...p,
        fullName: '',
        workEmail: '',
        workPhone: '',
        nationalIdNumber: '',
        bankName: '',
        bankAccountNumber: ''
      }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to onboard employee.');
    } finally {
      setBusy(false);
    }
  }

  async function handleInspectEmployee(emp) {
    try {
      const detail = await hrService.getEmployeeById(tenantContext, emp.id);
      setSelectedEmp(detail);
    } catch (err) {
      notify.error(err?.message || 'Unable to load employee profile.');
    }
  }

  async function handleArchiveToggle(emp) {
    setBusy(true);
    try {
      const action = emp.isArchived ? 'RESTORE' : 'ARCHIVE';
      await hrService.archiveOrRestoreEmployee(tenantContext, emp.id, {
        action,
        expectedVersion: emp.version
      });
      notify.success(`Employee ${emp.employeeCode} ${action.toLowerCase()}d.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to archive/restore employee.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.HR_EMPLOYEES_MANAGE}>
        <div className={styles.panelGrid}>
          <form onSubmit={handleCreatePosition} className={styles.stack}>
            <h3>Create Designation / Position</h3>
            <div className={styles.formGrid}>
              <FormField label="Position Code" required>
                <TextInput
                  value={posForm.positionCode}
                  onChange={(e) => setPosForm((p) => ({ ...p, positionCode: e.target.value }))}
                  placeholder="POS-ENG-01"
                  required
                />
              </FormField>
              <FormField label="Title" required>
                <TextInput
                  value={posForm.title}
                  onChange={(e) => setPosForm((p) => ({ ...p, title: e.target.value }))}
                  placeholder="Senior Software Engineer"
                  required
                />
              </FormField>
              <FormField label="Department">
                <SelectInput
                  value={posForm.departmentId}
                  onChange={(e) => setPosForm((p) => ({ ...p, departmentId: e.target.value }))}
                  options={[
                    { value: '', label: 'Organization Wide' },
                    ...departments.map((d) => ({ value: d.id, label: `${d.code} - ${d.name}` }))
                  ]}
                />
              </FormField>
              <FormField label="Category">
                <SelectInput
                  value={posForm.employmentCategory}
                  onChange={(e) =>
                    setPosForm((p) => ({ ...p, employmentCategory: e.target.value }))
                  }
                  options={HR_POSITION_CATEGORIES.map((v) => ({ value: v, label: v }))}
                />
              </FormField>
              <FormField label="Headcount Cap">
                <TextInput
                  type="number"
                  min="1"
                  value={posForm.headcountLimit}
                  onChange={(e) => setPosForm((p) => ({ ...p, headcountLimit: e.target.value }))}
                  placeholder="Optional"
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Save Position
              </Button>
            </div>
          </form>

          <form onSubmit={handleCreateSkill} className={styles.stack}>
            <h3>Register HR Skill</h3>
            <div className={styles.formGrid}>
              <FormField label="Skill Code" required>
                <TextInput
                  value={skillForm.skillCode}
                  onChange={(e) => setSkillForm((p) => ({ ...p, skillCode: e.target.value }))}
                  placeholder="SKL-FIN"
                  required
                />
              </FormField>
              <FormField label="Skill Name" required>
                <TextInput
                  value={skillForm.name}
                  onChange={(e) => setSkillForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="IFRS Accounting"
                  required
                />
              </FormField>
              <FormField label="Category">
                <TextInput
                  value={skillForm.category}
                  onChange={(e) => setSkillForm((p) => ({ ...p, category: e.target.value }))}
                  placeholder="Finance"
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Save Skill
              </Button>
            </div>
          </form>
        </div>

        <form onSubmit={handleCreateEmployee} className={styles.stack}>
          <h3>Onboard Employee Record</h3>
          <div className={styles.formGrid}>
            <FormField label="Full Name" required>
              <TextInput
                value={empForm.fullName}
                onChange={(e) => setEmpForm((p) => ({ ...p, fullName: e.target.value }))}
                placeholder="Ayesha Khan"
                required
              />
            </FormField>
            <FormField label="Work Email">
              <TextInput
                type="email"
                value={empForm.workEmail}
                onChange={(e) => setEmpForm((p) => ({ ...p, workEmail: e.target.value }))}
                placeholder="ayesha@company.com"
              />
            </FormField>
            <FormField label="Department">
              <SelectInput
                value={empForm.departmentId}
                onChange={(e) => setEmpForm((p) => ({ ...p, departmentId: e.target.value }))}
                options={[
                  { value: '', label: 'Unassigned' },
                  ...departments.map((d) => ({ value: d.id, label: `${d.code} - ${d.name}` }))
                ]}
              />
            </FormField>
            <FormField label="Position">
              <SelectInput
                value={empForm.positionId}
                onChange={(e) => setEmpForm((p) => ({ ...p, positionId: e.target.value }))}
                options={[
                  { value: '', label: 'Unassigned' },
                  ...positions.map((p) => ({
                    value: p.id,
                    label: `${p.positionCode} - ${p.title}`
                  }))
                ]}
              />
            </FormField>
            <FormField label="Reporting Manager">
              <SelectInput
                value={empForm.managerEmployeeId}
                onChange={(e) => setEmpForm((p) => ({ ...p, managerEmployeeId: e.target.value }))}
                options={[
                  { value: '', label: 'None (Top Level)' },
                  ...employees.map((e) => ({
                    value: e.id,
                    label: `${e.employeeCode} - ${e.fullName}`
                  }))
                ]}
              />
            </FormField>
            <FormField label="Employment Type">
              <SelectInput
                value={empForm.employmentType}
                onChange={(e) => setEmpForm((p) => ({ ...p, employmentType: e.target.value }))}
                options={HR_EMPLOYMENT_TYPES.map((v) => ({ value: v, label: v }))}
              />
            </FormField>
            <FormField label="Hire Date" required>
              <TextInput
                type="date"
                value={empForm.hireDate}
                onChange={(e) => setEmpForm((p) => ({ ...p, hireDate: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="CNIC / National ID (Restricted)">
              <TextInput
                value={empForm.nationalIdNumber}
                onChange={(e) => setEmpForm((p) => ({ ...p, nationalIdNumber: e.target.value }))}
                placeholder="Protected by personal_view"
              />
            </FormField>
            <FormField label="Bank Name (Restricted)">
              <TextInput
                value={empForm.bankName}
                onChange={(e) => setEmpForm((p) => ({ ...p, bankName: e.target.value }))}
                placeholder="Protected by bank_view"
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button type="submit" disabled={busy}>
              Create Employee
            </Button>
          </div>
        </form>
      </PermissionGate>

      <h3>Employee Directory ({employees.length})</h3>
      {employees.length === 0 ? (
        <EmptyState
          title="No employee profiles"
          description="Onboard employees with department, position, and manager assignments."
        />
      ) : (
        <DataTable
          rows={employees}
          columns={[
            { key: 'employeeCode', label: 'Code' },
            { key: 'fullName', label: 'Name' },
            { key: 'departmentName', label: 'Department', render: (r) => r.departmentName || '-' },
            { key: 'positionTitle', label: 'Position', render: (r) => r.positionTitle || '-' },
            { key: 'managerName', label: 'Manager', render: (r) => r.managerName || '-' },
            { key: 'employmentType', label: 'Type' },
            {
              key: 'employmentStatus',
              label: 'Status',
              render: (r) => (
                <StatusBadge variant={statusVariant(r.employmentStatus)}>
                  {r.employmentStatus}
                </StatusBadge>
              )
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (r) => (
                <div className={styles.actionsRow}>
                  <Button size="sm" variant="secondary" onClick={() => handleInspectEmployee(r)}>
                    Profile
                  </Button>
                  <PermissionGate permission={PERMISSIONS.HR_EMPLOYEES_MANAGE}>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => handleArchiveToggle(r)}
                    >
                      {r.isArchived ? 'Restore' : 'Archive'}
                    </Button>
                  </PermissionGate>
                </div>
              )
            }
          ]}
        />
      )}

      {selectedEmp && (
        <div className={styles.detailCard}>
          <h4>
            {selectedEmp.employeeCode} — {selectedEmp.fullName}
          </h4>
          <p className={styles.muted}>
            Status: {selectedEmp.employmentStatus} | Hire Date: {selectedEmp.hireDate} | Personal
            Visible: {selectedEmp.accessFlags?.personalVisible ? 'Yes' : 'Masked'} | Bank Visible:{' '}
            {selectedEmp.accessFlags?.bankVisible ? 'Yes' : 'Masked'} | Compensation Visible:{' '}
            {selectedEmp.accessFlags?.compensationVisible ? 'Yes' : 'Masked'}
          </p>
          {selectedEmp.accessFlags?.personalVisible && (
            <p className={styles.muted}>
              National ID: {selectedEmp.nationalIdNumber || 'N/A'} | Personal Phone:{' '}
              {selectedEmp.personalPhone || 'N/A'}
            </p>
          )}
          {selectedEmp.accessFlags?.bankVisible && (
            <p className={styles.muted}>
              Bank: {selectedEmp.bankName || 'N/A'} | Account:{' '}
              {selectedEmp.bankAccountNumber || 'N/A'}
            </p>
          )}
        </div>
      )}

      <h3>
        Positions ({positions.length}) & Skills ({skills.length})
      </h3>
      {positions.length > 0 && (
        <DataTable
          rows={positions}
          columns={[
            { key: 'positionCode', label: 'Code' },
            { key: 'title', label: 'Title' },
            {
              key: 'departmentName',
              label: 'Department',
              render: (r) => r.departmentName || 'All'
            },
            { key: 'employmentCategory', label: 'Category' },
            {
              key: 'headcountLimit',
              label: 'Cap',
              render: (r) => (r.headcountLimit ? String(r.headcountLimit) : 'Unlimited')
            }
          ]}
        />
      )}
    </div>
  );
}
