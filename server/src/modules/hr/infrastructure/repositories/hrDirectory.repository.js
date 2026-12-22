'use strict';

const { toDateOnly } = require('./hrCommon.repository');

function mapPosition(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    departmentId: r.department_id,
    departmentName: r.department_name || null,
    positionCode: r.position_code,
    title: r.title,
    jobGrade: r.job_grade,
    employmentCategory: r.employment_category,
    headcountLimit: r.headcount_limit !== null ? Number(r.headcount_limit) : null,
    description: r.description,
    status: r.status,
    version: Number(r.version),
    createdBy: r.created_by,
    updatedBy: r.updated_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

function mapSkill(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    skillCode: r.skill_code,
    name: r.name,
    category: r.category,
    isActive: Boolean(r.is_active),
    createdBy: r.created_by,
    createdAt: r.created_at
  };
}

function mapEmployee(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    userId: r.user_id,
    companyId: r.company_id,
    branchId: r.branch_id,
    departmentId: r.department_id,
    departmentName: r.department_name || null,
    positionId: r.position_id,
    positionTitle: r.position_title || null,
    managerEmployeeId: r.manager_employee_id,
    managerName: r.manager_name || null,
    employeeCode: r.employee_code,
    fullName: r.full_name,
    preferredName: r.preferred_name,
    workEmail: r.work_email,
    workPhone: r.work_phone,
    employmentType: r.employment_type,
    employmentStatus: r.employment_status,
    hireDate: toDateOnly(r.hire_date),
    probationEndDate: toDateOnly(r.probation_end_date),
    terminationDate: toDateOnly(r.termination_date),
    dateOfBirth: toDateOnly(r.date_of_birth),
    nationalIdNumber: r.national_id_number,
    gender: r.gender,
    maritalStatus: r.marital_status,
    personalEmail: r.personal_email,
    personalPhone: r.personal_phone,
    homeAddress: r.home_address,
    bankName: r.bank_name,
    bankAccountTitle: r.bank_account_title,
    bankAccountNumber: r.bank_account_number,
    bankIban: r.bank_iban,
    isArchived: Boolean(r.is_archived),
    archivedAt: r.archived_at,
    version: Number(r.version),
    createdBy: r.created_by,
    updatedBy: r.updated_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

async function listPositions(client, organizationId, { status = null } = {}) {
  const params = [organizationId];
  const where = ['p.organization_id = $1'];
  if (status) {
    params.push(status);
    where.push(`p.status = $${params.length}`);
  }
  const { rows } = await client.query(
    `SELECT p.*, d.name AS department_name
     FROM hr_positions p
     LEFT JOIN departments d
       ON d.organization_id = p.organization_id AND d.id = p.department_id
     WHERE ${where.join(' AND ')}
     ORDER BY p.position_code ASC`,
    params
  );
  return rows.map(mapPosition);
}

async function findPositionById(client, organizationId, id) {
  if (!id) return null;
  const { rows } = await client.query(
    `SELECT p.*, d.name AS department_name
     FROM hr_positions p
     LEFT JOIN departments d
       ON d.organization_id = p.organization_id AND d.id = p.department_id
     WHERE p.organization_id = $1 AND p.id = $2`,
    [organizationId, id]
  );
  return mapPosition(rows[0]);
}

async function countActiveEmployeesInPosition(
  client,
  organizationId,
  positionId,
  excludeEmpId = null
) {
  const params = [organizationId, positionId];
  let excludeClause = '';
  if (excludeEmpId) {
    params.push(excludeEmpId);
    excludeClause = ` AND id <> $${params.length}`;
  }
  const { rows } = await client.query(
    `SELECT COUNT(*)::int AS cnt
     FROM employees
     WHERE organization_id = $1
       AND position_id = $2
       AND is_archived = FALSE
       AND employment_status NOT IN ('TERMINATED', 'ARCHIVED')${excludeClause}`,
    params
  );
  return Number(rows[0].cnt || 0);
}

async function insertPosition(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_positions (
       organization_id, department_id, position_code, title, job_grade,
       employment_category, headcount_limit, description, status, created_by, updated_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
     RETURNING *`,
    [
      data.organizationId,
      data.departmentId || null,
      data.positionCode,
      data.title,
      data.jobGrade || null,
      data.employmentCategory || 'STAFF',
      data.headcountLimit ?? null,
      data.description || null,
      data.status || 'ACTIVE',
      data.actorUserId || null
    ]
  );
  return findPositionById(client, data.organizationId, rows[0].id);
}

async function updatePosition(client, organizationId, id, data) {
  const { rows } = await client.query(
    `UPDATE hr_positions
     SET department_id = CASE WHEN $3::boolean THEN $4 ELSE department_id END,
         title = COALESCE($5, title),
         job_grade = CASE WHEN $6::boolean THEN $7 ELSE job_grade END,
         employment_category = COALESCE($8, employment_category),
         headcount_limit = CASE WHEN $9::boolean THEN $10 ELSE headcount_limit END,
         description = CASE WHEN $11::boolean THEN $12 ELSE description END,
         status = COALESCE($13, status),
         updated_by = $14,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING id`,
    [
      organizationId,
      id,
      data.departmentId !== undefined,
      data.departmentId ?? null,
      data.title ?? null,
      data.jobGrade !== undefined,
      data.jobGrade ?? null,
      data.employmentCategory ?? null,
      data.headcountLimit !== undefined,
      data.headcountLimit ?? null,
      data.description !== undefined,
      data.description ?? null,
      data.status ?? null,
      data.actorUserId || null
    ]
  );
  if (!rows[0]) return null;
  return findPositionById(client, organizationId, id);
}

async function listSkills(client, organizationId) {
  const { rows } = await client.query(
    `SELECT * FROM hr_skills WHERE organization_id = $1 ORDER BY skill_code ASC`,
    [organizationId]
  );
  return rows.map(mapSkill);
}

async function findSkillById(client, organizationId, id) {
  if (!id) return null;
  const { rows } = await client.query(
    `SELECT * FROM hr_skills WHERE organization_id = $1 AND id = $2`,
    [organizationId, id]
  );
  return mapSkill(rows[0]);
}

async function insertSkill(client, data) {
  const { rows } = await client.query(
    `INSERT INTO hr_skills (organization_id, skill_code, name, category, is_active, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [
      data.organizationId,
      data.skillCode,
      data.name,
      data.category || null,
      data.isActive !== false,
      data.actorUserId || null
    ]
  );
  return mapSkill(rows[0]);
}

async function listEmployees(
  client,
  organizationId,
  { departmentId = null, employmentStatus = null, includeArchived = false, search = null } = {}
) {
  const params = [organizationId];
  const where = ['e.organization_id = $1'];
  if (!includeArchived) {
    where.push('e.is_archived = FALSE');
  }
  if (departmentId) {
    params.push(departmentId);
    where.push(`e.department_id = $${params.length}`);
  }
  if (employmentStatus) {
    params.push(employmentStatus);
    where.push(`e.employment_status = $${params.length}`);
  }
  if (search) {
    params.push(`%${String(search).trim()}%`);
    where.push(
      `(e.full_name ILIKE $${params.length} OR e.employee_code ILIKE $${params.length} OR COALESCE(e.work_email, '') ILIKE $${params.length})`
    );
  }

  const { rows } = await client.query(
    `SELECT e.*,
            d.name AS department_name,
            p.title AS position_title,
            m.full_name AS manager_name
     FROM employees e
     LEFT JOIN departments d ON d.organization_id = e.organization_id AND d.id = e.department_id
     LEFT JOIN hr_positions p ON p.organization_id = e.organization_id AND p.id = e.position_id
     LEFT JOIN employees m ON m.organization_id = e.organization_id AND m.id = e.manager_employee_id
     WHERE ${where.join(' AND ')}
     ORDER BY e.employee_code ASC`,
    params
  );
  return rows.map(mapEmployee);
}

async function findEmployeeById(client, organizationId, id) {
  if (!id) return null;
  const { rows } = await client.query(
    `SELECT e.*,
            d.name AS department_name,
            p.title AS position_title,
            m.full_name AS manager_name
     FROM employees e
     LEFT JOIN departments d ON d.organization_id = e.organization_id AND d.id = e.department_id
     LEFT JOIN hr_positions p ON p.organization_id = e.organization_id AND p.id = e.position_id
     LEFT JOIN employees m ON m.organization_id = e.organization_id AND m.id = e.manager_employee_id
     WHERE e.organization_id = $1 AND e.id = $2`,
    [organizationId, id]
  );
  return mapEmployee(rows[0]);
}

async function insertEmployee(client, data) {
  const { rows } = await client.query(
    `INSERT INTO employees (
       organization_id, user_id, company_id, branch_id, department_id,
       position_id, manager_employee_id, employee_code, full_name, preferred_name,
       work_email, work_phone, employment_type, employment_status, hire_date,
       probation_end_date, date_of_birth, national_id_number, gender, marital_status,
       personal_email, personal_phone, home_address, bank_name, bank_account_title,
       bank_account_number, bank_iban, created_by, updated_by
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9, $10,
       $11, $12, $13, $14, $15,
       $16, $17, $18, $19, $20,
       $21, $22, $23, $24, $25,
       $26, $27, $28, $28
     ) RETURNING id`,
    [
      data.organizationId,
      data.userId || null,
      data.companyId || null,
      data.branchId || null,
      data.departmentId || null,
      data.positionId || null,
      data.managerEmployeeId || null,
      data.employeeCode,
      data.fullName,
      data.preferredName || null,
      data.workEmail || null,
      data.workPhone || null,
      data.employmentType || 'FULL_TIME',
      data.employmentStatus || 'ACTIVE',
      data.hireDate,
      data.probationEndDate || null,
      data.dateOfBirth || null,
      data.nationalIdNumber || null,
      data.gender || null,
      data.maritalStatus || null,
      data.personalEmail || null,
      data.personalPhone || null,
      data.homeAddress || null,
      data.bankName || null,
      data.bankAccountTitle || null,
      data.bankAccountNumber || null,
      data.bankIban || null,
      data.actorUserId || null
    ]
  );
  return findEmployeeById(client, data.organizationId, rows[0].id);
}

async function updateEmployee(client, organizationId, id, data) {
  await client.query(
    `UPDATE employees
     SET user_id = CASE WHEN $3::boolean THEN $4 ELSE user_id END,
         company_id = CASE WHEN $5::boolean THEN $6 ELSE company_id END,
         branch_id = CASE WHEN $7::boolean THEN $8 ELSE branch_id END,
         department_id = CASE WHEN $9::boolean THEN $10 ELSE department_id END,
         position_id = CASE WHEN $11::boolean THEN $12 ELSE position_id END,
         manager_employee_id = CASE WHEN $13::boolean THEN $14 ELSE manager_employee_id END,
         full_name = COALESCE($15, full_name),
         preferred_name = CASE WHEN $16::boolean THEN $17 ELSE preferred_name END,
         work_email = CASE WHEN $18::boolean THEN $19 ELSE work_email END,
         work_phone = CASE WHEN $20::boolean THEN $21 ELSE work_phone END,
         employment_type = COALESCE($22, employment_type),
         employment_status = COALESCE($23, employment_status),
         probation_end_date = CASE WHEN $24::boolean THEN $25 ELSE probation_end_date END,
         termination_date = CASE WHEN $26::boolean THEN $27 ELSE termination_date END,
         date_of_birth = CASE WHEN $28::boolean THEN $29 ELSE date_of_birth END,
         national_id_number = CASE WHEN $30::boolean THEN $31 ELSE national_id_number END,
         gender = CASE WHEN $32::boolean THEN $33 ELSE gender END,
         marital_status = CASE WHEN $34::boolean THEN $35 ELSE marital_status END,
         personal_email = CASE WHEN $36::boolean THEN $37 ELSE personal_email END,
         personal_phone = CASE WHEN $38::boolean THEN $39 ELSE personal_phone END,
         home_address = CASE WHEN $40::boolean THEN $41 ELSE home_address END,
         bank_name = CASE WHEN $42::boolean THEN $43 ELSE bank_name END,
         bank_account_title = CASE WHEN $44::boolean THEN $45 ELSE bank_account_title END,
         bank_account_number = CASE WHEN $46::boolean THEN $47 ELSE bank_account_number END,
         bank_iban = CASE WHEN $48::boolean THEN $49 ELSE bank_iban END,
         updated_by = $50,
         version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [
      organizationId,
      id,
      data.userId !== undefined,
      data.userId ?? null,
      data.companyId !== undefined,
      data.companyId ?? null,
      data.branchId !== undefined,
      data.branchId ?? null,
      data.departmentId !== undefined,
      data.departmentId ?? null,
      data.positionId !== undefined,
      data.positionId ?? null,
      data.managerEmployeeId !== undefined,
      data.managerEmployeeId ?? null,
      data.fullName ?? null,
      data.preferredName !== undefined,
      data.preferredName ?? null,
      data.workEmail !== undefined,
      data.workEmail ?? null,
      data.workPhone !== undefined,
      data.workPhone ?? null,
      data.employmentType ?? null,
      data.employmentStatus ?? null,
      data.probationEndDate !== undefined,
      data.probationEndDate ?? null,
      data.terminationDate !== undefined,
      data.terminationDate ?? null,
      data.dateOfBirth !== undefined,
      data.dateOfBirth ?? null,
      data.nationalIdNumber !== undefined,
      data.nationalIdNumber ?? null,
      data.gender !== undefined,
      data.gender ?? null,
      data.maritalStatus !== undefined,
      data.maritalStatus ?? null,
      data.personalEmail !== undefined,
      data.personalEmail ?? null,
      data.personalPhone !== undefined,
      data.personalPhone ?? null,
      data.homeAddress !== undefined,
      data.homeAddress ?? null,
      data.bankName !== undefined,
      data.bankName ?? null,
      data.bankAccountTitle !== undefined,
      data.bankAccountTitle ?? null,
      data.bankAccountNumber !== undefined,
      data.bankAccountNumber ?? null,
      data.bankIban !== undefined,
      data.bankIban ?? null,
      data.actorUserId || null
    ]
  );
  return findEmployeeById(client, organizationId, id);
}

async function archiveOrRestoreEmployee(client, organizationId, id, { archive, actorUserId }) {
  await client.query(
    `UPDATE employees
     SET is_archived = $3,
         archived_at = CASE WHEN $3 THEN NOW() ELSE NULL END,
         employment_status = CASE WHEN $3 THEN 'ARCHIVED' ELSE 'ACTIVE' END,
         updated_by = $4,
         version = version + 1
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, id, Boolean(archive), actorUserId || null]
  );
  return findEmployeeById(client, organizationId, id);
}

async function listEmergencyContacts(client, organizationId, employeeId) {
  const { rows } = await client.query(
    `SELECT * FROM employee_emergency_contacts
     WHERE organization_id = $1 AND employee_id = $2
     ORDER BY is_primary DESC, created_at ASC`,
    [organizationId, employeeId]
  );
  return rows.map((r) => ({
    id: r.id,
    employeeId: r.employee_id,
    contactName: r.contact_name,
    relationship: r.relationship,
    phone: r.phone,
    alternatePhone: r.alternate_phone,
    isPrimary: Boolean(r.is_primary),
    createdAt: r.created_at
  }));
}

async function insertEmergencyContact(client, data) {
  const { rows } = await client.query(
    `INSERT INTO employee_emergency_contacts (
       organization_id, employee_id, contact_name, relationship,
       phone, alternate_phone, is_primary, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      data.organizationId,
      data.employeeId,
      data.contactName,
      data.relationship,
      data.phone,
      data.alternatePhone || null,
      Boolean(data.isPrimary),
      data.actorUserId || null
    ]
  );
  const r = rows[0];
  return {
    id: r.id,
    employeeId: r.employee_id,
    contactName: r.contact_name,
    relationship: r.relationship,
    phone: r.phone,
    alternatePhone: r.alternate_phone,
    isPrimary: Boolean(r.is_primary),
    createdAt: r.created_at
  };
}

async function listEmployeeSkills(client, organizationId, employeeId) {
  const { rows } = await client.query(
    `SELECT es.*, s.skill_code, s.name AS skill_name, s.category
     FROM employee_skills es
     JOIN hr_skills s ON s.organization_id = es.organization_id AND s.id = es.skill_id
     WHERE es.organization_id = $1 AND es.employee_id = $2
     ORDER BY s.skill_code ASC`,
    [organizationId, employeeId]
  );
  return rows.map((r) => ({
    id: r.id,
    employeeId: r.employee_id,
    skillId: r.skill_id,
    skillCode: r.skill_code,
    skillName: r.skill_name,
    category: r.category,
    proficiencyLevel: r.proficiency_level,
    certifiedDate: toDateOnly(r.certified_date),
    notes: r.notes
  }));
}

async function upsertEmployeeSkill(client, data) {
  const { rows } = await client.query(
    `INSERT INTO employee_skills (
       organization_id, employee_id, skill_id, proficiency_level,
       certified_date, notes, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (employee_id, skill_id)
     DO UPDATE SET proficiency_level = EXCLUDED.proficiency_level,
                   certified_date = EXCLUDED.certified_date,
                   notes = EXCLUDED.notes
     RETURNING *`,
    [
      data.organizationId,
      data.employeeId,
      data.skillId,
      data.proficiencyLevel || 'INTERMEDIATE',
      data.certifiedDate || null,
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function listEmployeeDocuments(client, organizationId, employeeId) {
  const { rows } = await client.query(
    `SELECT ed.*, d.title, d.original_filename, d.mime_type
     FROM employee_documents ed
     JOIN documents d ON d.organization_id = ed.organization_id AND d.id = ed.document_id
     WHERE ed.organization_id = $1 AND ed.employee_id = $2
     ORDER BY ed.created_at DESC`,
    [organizationId, employeeId]
  );
  return rows.map((r) => ({
    id: r.id,
    employeeId: r.employee_id,
    documentId: r.document_id,
    documentTitle: r.title,
    originalFilename: r.original_filename,
    mimeType: r.mime_type,
    documentCategory: r.document_category,
    expiryDate: toDateOnly(r.expiry_date),
    notes: r.notes,
    createdAt: r.created_at
  }));
}

async function insertEmployeeDocument(client, data) {
  const { rows } = await client.query(
    `INSERT INTO employee_documents (
       organization_id, employee_id, document_id, document_category,
       expiry_date, notes, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      data.organizationId,
      data.employeeId,
      data.documentId,
      data.documentCategory || 'OTHER',
      data.expiryDate || null,
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

module.exports = {
  listPositions,
  findPositionById,
  countActiveEmployeesInPosition,
  insertPosition,
  updatePosition,
  listSkills,
  findSkillById,
  insertSkill,
  listEmployees,
  findEmployeeById,
  insertEmployee,
  updateEmployee,
  archiveOrRestoreEmployee,
  listEmergencyContacts,
  insertEmergencyContact,
  listEmployeeSkills,
  upsertEmployeeSkill,
  listEmployeeDocuments,
  insertEmployeeDocument
};
