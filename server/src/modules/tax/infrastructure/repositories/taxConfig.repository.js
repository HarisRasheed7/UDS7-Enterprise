'use strict';

const { toDateOnly } = require('./taxCommon.repository');

function mapJurisdiction(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    jurisdictionCode: r.jurisdiction_code,
    name: r.name,
    countryCode: r.country_code,
    regionCode: r.region_code,
    authorityName: r.authority_name,
    filingFrequency: r.filing_frequency,
    currencyCode: r.currency_code,
    isActive: Boolean(r.is_active),
    version: Number(r.version),
    createdBy: r.created_by,
    updatedBy: r.updated_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

function mapRateVersion(r) {
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    taxCodeId: r.tax_code_id,
    versionNumber: Number(r.version_number),
    ratePercent: String(r.rate_percent),
    effectiveFrom: toDateOnly(r.effective_from),
    effectiveTo: toDateOnly(r.effective_to),
    isInclusive: Boolean(r.is_inclusive),
    status: r.status,
    notes: r.notes,
    createdBy: r.created_by,
    createdAt: r.created_at
  };
}

function mapTaxCode(r, rateVersions = undefined) {
  if (!r) return null;
  const out = {
    id: r.id,
    organizationId: r.organization_id,
    jurisdictionId: r.jurisdiction_id,
    taxProfileId: r.tax_profile_id,
    taxCode: r.tax_code,
    name: r.name,
    taxCategory: r.tax_category,
    scopeType: r.scope_type,
    outputTaxAccountId: r.output_tax_account_id,
    inputTaxAccountId: r.input_tax_account_id,
    withholdingAccountId: r.withholding_account_id,
    roundingMode: r.rounding_mode,
    roundingPrecision: Number(r.rounding_precision),
    isRecoverable: Boolean(r.is_recoverable),
    isCompound: Boolean(r.is_compound),
    isActive: Boolean(r.is_active),
    description: r.description,
    version: Number(r.version),
    createdBy: r.created_by,
    updatedBy: r.updated_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
  if (rateVersions !== undefined) {
    out.rateVersions = rateVersions;
  }
  return out;
}

function mapTaxGroup(r, items = undefined) {
  if (!r) return null;
  const out = {
    id: r.id,
    organizationId: r.organization_id,
    groupCode: r.group_code,
    name: r.name,
    scopeType: r.scope_type,
    isActive: Boolean(r.is_active),
    description: r.description,
    version: Number(r.version),
    createdBy: r.created_by,
    updatedBy: r.updated_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
  if (items !== undefined) {
    out.items = items;
  }
  return out;
}

function mapTaxGroupItem(r) {
  return {
    id: r.id,
    organizationId: r.organization_id,
    groupId: r.group_id,
    taxCodeId: r.tax_code_id,
    sequenceNo: Number(r.sequence_no),
    applyOn: r.apply_on,
    isActive: Boolean(r.is_active),
    taxCode: r.tax_code || undefined,
    taxCodeName: r.tax_code_name || undefined,
    createdAt: r.created_at
  };
}

async function listJurisdictions(client, organizationId, { activeOnly = false } = {}) {
  const params = [organizationId];
  let extra = '';
  if (activeOnly) {
    extra = ' AND is_active = TRUE';
  }
  const { rows } = await client.query(
    `SELECT * FROM tax_jurisdictions WHERE organization_id = $1${extra} ORDER BY jurisdiction_code ASC`,
    params
  );
  return rows.map(mapJurisdiction);
}

async function findJurisdictionById(client, organizationId, id) {
  const { rows } = await client.query(
    `SELECT * FROM tax_jurisdictions WHERE organization_id = $1 AND id = $2`,
    [organizationId, id]
  );
  return mapJurisdiction(rows[0]);
}

async function insertJurisdiction(client, data) {
  const { rows } = await client.query(
    `INSERT INTO tax_jurisdictions (
       organization_id, jurisdiction_code, name, country_code, region_code,
       authority_name, filing_frequency, currency_code, is_active, created_by, updated_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
     RETURNING *`,
    [
      data.organizationId,
      data.jurisdictionCode,
      data.name,
      data.countryCode,
      data.regionCode || null,
      data.authorityName || null,
      data.filingFrequency || 'MONTHLY',
      data.currencyCode || 'PKR',
      data.isActive !== false,
      data.actorUserId || null
    ]
  );
  return mapJurisdiction(rows[0]);
}

async function updateJurisdiction(client, organizationId, id, data) {
  const { rows } = await client.query(
    `UPDATE tax_jurisdictions
     SET name = COALESCE($3, name),
         region_code = CASE WHEN $4::boolean THEN $5 ELSE region_code END,
         authority_name = CASE WHEN $6::boolean THEN $7 ELSE authority_name END,
         filing_frequency = COALESCE($8, filing_frequency),
         currency_code = COALESCE($9, currency_code),
         is_active = COALESCE($10, is_active),
         updated_by = $11,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      id,
      data.name ?? null,
      data.regionCode !== undefined,
      data.regionCode ?? null,
      data.authorityName !== undefined,
      data.authorityName ?? null,
      data.filingFrequency ?? null,
      data.currencyCode ?? null,
      data.isActive !== undefined ? data.isActive : null,
      data.actorUserId || null
    ]
  );
  return mapJurisdiction(rows[0]);
}

async function listRateVersionsByTaxCode(client, organizationId, taxCodeId) {
  const { rows } = await client.query(
    `SELECT * FROM tax_rate_versions
     WHERE organization_id = $1 AND tax_code_id = $2
     ORDER BY version_number DESC`,
    [organizationId, taxCodeId]
  );
  return rows.map(mapRateVersion);
}

async function listTaxCodes(client, organizationId, { activeOnly = false, scopeType = null } = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (activeOnly) {
    where.push('is_active = TRUE');
  }
  if (scopeType) {
    params.push(scopeType);
    where.push(`(scope_type = $${params.length} OR scope_type = 'BOTH')`);
  }
  const { rows } = await client.query(
    `SELECT * FROM tax_codes WHERE ${where.join(' AND ')} ORDER BY tax_code ASC`,
    params
  );

  const result = [];
  for (const row of rows) {
    const rates = await listRateVersionsByTaxCode(client, organizationId, row.id);
    result.push(mapTaxCode(row, rates));
  }
  return result;
}

async function findTaxCodeById(client, organizationId, id) {
  const { rows } = await client.query(
    `SELECT * FROM tax_codes WHERE organization_id = $1 AND id = $2`,
    [organizationId, id]
  );
  if (!rows[0]) return null;
  const rates = await listRateVersionsByTaxCode(client, organizationId, id);
  return mapTaxCode(rows[0], rates);
}

async function insertTaxCode(client, data) {
  const { rows } = await client.query(
    `INSERT INTO tax_codes (
       organization_id, jurisdiction_id, tax_profile_id, tax_code, name,
       tax_category, scope_type, output_tax_account_id, input_tax_account_id,
       withholding_account_id, rounding_mode, rounding_precision, is_recoverable,
       is_compound, is_active, description, created_by, updated_by
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9,
       $10, $11, $12, $13,
       $14, $15, $16, $17, $17
     ) RETURNING *`,
    [
      data.organizationId,
      data.jurisdictionId || null,
      data.taxProfileId || null,
      data.taxCode,
      data.name,
      data.taxCategory || 'GST_VAT',
      data.scopeType || 'BOTH',
      data.outputTaxAccountId || null,
      data.inputTaxAccountId || null,
      data.withholdingAccountId || null,
      data.roundingMode || 'HALF_UP',
      data.roundingPrecision ?? 2,
      data.isRecoverable !== false,
      Boolean(data.isCompound),
      data.isActive !== false,
      data.description || null,
      data.actorUserId || null
    ]
  );
  return mapTaxCode(rows[0], []);
}

async function updateTaxCode(client, organizationId, id, data) {
  const { rows } = await client.query(
    `UPDATE tax_codes
     SET jurisdiction_id = CASE WHEN $3::boolean THEN $4 ELSE jurisdiction_id END,
         tax_profile_id = CASE WHEN $5::boolean THEN $6 ELSE tax_profile_id END,
         name = COALESCE($7, name),
         tax_category = COALESCE($8, tax_category),
         scope_type = COALESCE($9, scope_type),
         output_tax_account_id = CASE WHEN $10::boolean THEN $11 ELSE output_tax_account_id END,
         input_tax_account_id = CASE WHEN $12::boolean THEN $13 ELSE input_tax_account_id END,
         withholding_account_id = CASE WHEN $14::boolean THEN $15 ELSE withholding_account_id END,
         rounding_mode = COALESCE($16, rounding_mode),
         rounding_precision = COALESCE($17, rounding_precision),
         is_recoverable = COALESCE($18, is_recoverable),
         is_compound = COALESCE($19, is_compound),
         is_active = COALESCE($20, is_active),
         description = CASE WHEN $21::boolean THEN $22 ELSE description END,
         updated_by = $23,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      id,
      data.jurisdictionId !== undefined,
      data.jurisdictionId ?? null,
      data.taxProfileId !== undefined,
      data.taxProfileId ?? null,
      data.name ?? null,
      data.taxCategory ?? null,
      data.scopeType ?? null,
      data.outputTaxAccountId !== undefined,
      data.outputTaxAccountId ?? null,
      data.inputTaxAccountId !== undefined,
      data.inputTaxAccountId ?? null,
      data.withholdingAccountId !== undefined,
      data.withholdingAccountId ?? null,
      data.roundingMode ?? null,
      data.roundingPrecision ?? null,
      data.isRecoverable !== undefined ? data.isRecoverable : null,
      data.isCompound !== undefined ? data.isCompound : null,
      data.isActive !== undefined ? data.isActive : null,
      data.description !== undefined,
      data.description ?? null,
      data.actorUserId || null
    ]
  );
  if (!rows[0]) return null;
  const rates = await listRateVersionsByTaxCode(client, organizationId, id);
  return mapTaxCode(rows[0], rates);
}

/**
 * Inserts an immutable versioned tax rate row and, if active prior rates overlap
 * without an explicit effective_to date before the new effectiveFrom, cleanly closes
 * them the day before and marks them SUPERSEDED so historical lookups remain exact.
 */
async function insertRateVersion(client, data) {
  await client.query(
    `UPDATE tax_rate_versions
     SET status = 'SUPERSEDED',
         effective_to = COALESCE(effective_to, ($3::date - INTERVAL '1 day')::date)
     WHERE organization_id = $1
       AND tax_code_id = $2
       AND status = 'ACTIVE'
       AND effective_from < $3::date`,
    [data.organizationId, data.taxCodeId, data.effectiveFrom]
  );

  const { rows: maxRows } = await client.query(
    `SELECT COALESCE(MAX(version_number), 0) AS max_ver
     FROM tax_rate_versions
     WHERE organization_id = $1 AND tax_code_id = $2`,
    [data.organizationId, data.taxCodeId]
  );
  const nextVer = Number(maxRows[0].max_ver) + 1;

  const { rows } = await client.query(
    `INSERT INTO tax_rate_versions (
       organization_id, tax_code_id, version_number, rate_percent,
       effective_from, effective_to, is_inclusive, status, notes, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE', $8, $9)
     RETURNING *`,
    [
      data.organizationId,
      data.taxCodeId,
      nextVer,
      data.ratePercent,
      data.effectiveFrom,
      data.effectiveTo || null,
      Boolean(data.isInclusive),
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return mapRateVersion(rows[0]);
}

async function listTaxGroupItems(client, organizationId, groupId) {
  const { rows } = await client.query(
    `SELECT gi.*, tc.tax_code, tc.name AS tax_code_name
     FROM tax_group_items gi
     JOIN tax_codes tc
       ON tc.organization_id = gi.organization_id AND tc.id = gi.tax_code_id
     WHERE gi.organization_id = $1 AND gi.group_id = $2
     ORDER BY gi.sequence_no ASC`,
    [organizationId, groupId]
  );
  return rows.map(mapTaxGroupItem);
}

async function listTaxGroups(client, organizationId, { activeOnly = false } = {}) {
  const where = activeOnly ? ' AND is_active = TRUE' : '';
  const { rows } = await client.query(
    `SELECT * FROM tax_groups WHERE organization_id = $1${where} ORDER BY group_code ASC`,
    [organizationId]
  );
  const groups = [];
  for (const row of rows) {
    const items = await listTaxGroupItems(client, organizationId, row.id);
    groups.push(mapTaxGroup(row, items));
  }
  return groups;
}

async function findTaxGroupById(client, organizationId, id) {
  const { rows } = await client.query(
    `SELECT * FROM tax_groups WHERE organization_id = $1 AND id = $2`,
    [organizationId, id]
  );
  if (!rows[0]) return null;
  const items = await listTaxGroupItems(client, organizationId, id);
  return mapTaxGroup(rows[0], items);
}

async function insertTaxGroup(client, data) {
  const { rows } = await client.query(
    `INSERT INTO tax_groups (
       organization_id, group_code, name, scope_type, is_active, description, created_by, updated_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
     RETURNING *`,
    [
      data.organizationId,
      data.groupCode,
      data.name,
      data.scopeType || 'BOTH',
      data.isActive !== false,
      data.description || null,
      data.actorUserId || null
    ]
  );
  const group = rows[0];
  for (const item of data.items || []) {
    await client.query(
      `INSERT INTO tax_group_items (
         organization_id, group_id, tax_code_id, sequence_no, apply_on, is_active
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        data.organizationId,
        group.id,
        item.taxCodeId,
        item.sequenceNo,
        item.applyOn || 'BASE',
        item.isActive !== false
      ]
    );
  }
  const items = await listTaxGroupItems(client, data.organizationId, group.id);
  return mapTaxGroup(group, items);
}

async function updateTaxGroup(client, organizationId, id, data) {
  const { rows } = await client.query(
    `UPDATE tax_groups
     SET name = COALESCE($3, name),
         scope_type = COALESCE($4, scope_type),
         is_active = COALESCE($5, is_active),
         description = CASE WHEN $6::boolean THEN $7 ELSE description END,
         updated_by = $8,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      id,
      data.name ?? null,
      data.scopeType ?? null,
      data.isActive !== undefined ? data.isActive : null,
      data.description !== undefined,
      data.description ?? null,
      data.actorUserId || null
    ]
  );
  if (!rows[0]) return null;
  if (Array.isArray(data.items)) {
    await client.query(`DELETE FROM tax_group_items WHERE organization_id = $1 AND group_id = $2`, [
      organizationId,
      id
    ]);
    for (const item of data.items) {
      await client.query(
        `INSERT INTO tax_group_items (
           organization_id, group_id, tax_code_id, sequence_no, apply_on, is_active
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          organizationId,
          id,
          item.taxCodeId,
          item.sequenceNo,
          item.applyOn || 'BASE',
          item.isActive !== false
        ]
      );
    }
  }
  const items = await listTaxGroupItems(client, organizationId, id);
  return mapTaxGroup(rows[0], items);
}

module.exports = {
  listJurisdictions,
  findJurisdictionById,
  insertJurisdiction,
  updateJurisdiction,
  listRateVersionsByTaxCode,
  listTaxCodes,
  findTaxCodeById,
  insertTaxCode,
  updateTaxCode,
  insertRateVersion,
  listTaxGroupItems,
  listTaxGroups,
  findTaxGroupById,
  insertTaxGroup,
  updateTaxGroup
};
