'use strict';

const domain = require('../../domain');

async function hydrateLinesForRevision(client, organizationId, revisionId) {
  const { rows: lineRows } = await client.query(
    `SELECT l.*, cp.sku AS component_sku, cp.name AS component_name,
            cp.standard_cost AS component_standard_cost, u.code AS uom_code
     FROM bom_lines l
     INNER JOIN products cp ON cp.organization_id = l.organization_id AND cp.id = l.component_product_id
     INNER JOIN units_of_measure u ON u.organization_id = l.organization_id AND u.id = l.uom_id
     WHERE l.organization_id = $1 AND l.bom_revision_id = $2
     ORDER BY l.line_number ASC`,
    [organizationId, revisionId]
  );

  const subsByLine = new Map();
  if (lineRows.length > 0) {
    const lineIds = lineRows.map((l) => l.id);
    const { rows: subRows } = await client.query(
      `SELECT s.*, sp.sku AS substitute_sku, sp.name AS substitute_name, u.code AS uom_code
       FROM bom_line_substitutes s
       INNER JOIN products sp ON sp.organization_id = s.organization_id AND sp.id = s.substitute_product_id
       INNER JOIN units_of_measure u ON u.organization_id = s.organization_id AND u.id = s.uom_id
       WHERE s.organization_id = $1 AND s.bom_line_id = ANY($2::uuid[])
       ORDER BY s.priority_rank ASC`,
      [organizationId, lineIds]
    );
    for (const sr of subRows) {
      if (!subsByLine.has(sr.bom_line_id)) subsByLine.set(sr.bom_line_id, []);
      subsByLine.get(sr.bom_line_id).push(sr);
    }
  }

  return lineRows.map((l) => domain.serializeBomLine(l, subsByLine.get(l.id) || []));
}

async function listBomHeaders(client, organizationId, { productId = null, status = null } = {}) {
  const params = [organizationId];
  let where = 'WHERE h.organization_id = $1';
  if (productId) {
    params.push(productId);
    where += ` AND h.product_id = $${params.length}`;
  }
  if (status) {
    params.push(status);
    where += ` AND h.status = $${params.length}`;
  }

  const { rows } = await client.query(
    `SELECT h.*, p.sku AS product_sku, p.name AS product_name, u.code AS uom_code
     FROM bom_headers h
     INNER JOIN products p ON p.organization_id = h.organization_id AND p.id = h.product_id
     INNER JOIN units_of_measure u ON u.organization_id = h.organization_id AND u.id = h.uom_id
     ${where}
     ORDER BY h.created_at DESC
     LIMIT 100`,
    params
  );

  if (rows.length === 0) return [];
  const headerIds = rows.map((r) => r.id);
  const { rows: revRows } = await client.query(
    `SELECT * FROM bom_revisions
     WHERE organization_id = $1 AND bom_header_id = ANY($2::uuid[])
     ORDER BY revision_number DESC`,
    [organizationId, headerIds]
  );
  const revByHeader = new Map();
  for (const rev of revRows) {
    if (!revByHeader.has(rev.bom_header_id)) revByHeader.set(rev.bom_header_id, []);
    revByHeader.get(rev.bom_header_id).push(domain.serializeBomRevision(rev, []));
  }

  return rows.map((h) => {
    const revs = revByHeader.get(h.id) || [];
    const active = revs.find((r) => r.id === h.active_revision_id) || null;
    return domain.serializeBomHeader(h, { revisions: revs, activeRevision: active });
  });
}

async function findBomHeaderById(client, organizationId, headerId, { forUpdate = false } = {}) {
  const lockClause = forUpdate ? 'FOR UPDATE OF h' : '';
  const { rows } = await client.query(
    `SELECT h.*, p.sku AS product_sku, p.name AS product_name, u.code AS uom_code
     FROM bom_headers h
     INNER JOIN products p ON p.organization_id = h.organization_id AND p.id = h.product_id
     INNER JOIN units_of_measure u ON u.organization_id = h.organization_id AND u.id = h.uom_id
     WHERE h.organization_id = $1 AND h.id = $2
     ${lockClause}
     LIMIT 1`,
    [organizationId, headerId]
  );
  if (!rows[0]) return null;

  const { rows: revRows } = await client.query(
    `SELECT * FROM bom_revisions
     WHERE organization_id = $1 AND bom_header_id = $2
     ORDER BY revision_number DESC`,
    [organizationId, headerId]
  );

  const hydratedRevs = [];
  for (const rev of revRows) {
    const lines = await hydrateLinesForRevision(client, organizationId, rev.id);
    hydratedRevs.push(domain.serializeBomRevision(rev, lines));
  }
  const activeRevision = hydratedRevs.find((r) => r.id === rows[0].active_revision_id) || null;
  return domain.serializeBomHeader(rows[0], {
    revisions: hydratedRevs,
    activeRevision
  });
}

async function findBomRevisionById(client, organizationId, revisionId, { forUpdate = false } = {}) {
  const lockClause = forUpdate ? 'FOR UPDATE OF r' : '';
  const { rows } = await client.query(
    `SELECT r.*, h.id AS header_id, h.bom_code, h.name AS header_name,
            h.product_id, h.uom_id AS header_uom_id, h.bom_type, h.base_quantity,
            h.routing_id, h.currency_code, h.is_default, h.active_revision_id, h.status AS header_status,
            p.sku AS product_sku, p.name AS product_name, u.code AS header_uom_code
     FROM bom_revisions r
     INNER JOIN bom_headers h ON h.organization_id = r.organization_id AND h.id = r.bom_header_id
     INNER JOIN products p ON p.organization_id = h.organization_id AND p.id = h.product_id
     INNER JOIN units_of_measure u ON u.organization_id = h.organization_id AND u.id = h.uom_id
     WHERE r.organization_id = $1 AND r.id = $2
     ${lockClause}
     LIMIT 1`,
    [organizationId, revisionId]
  );
  if (!rows[0]) return null;
  const r = rows[0];
  const lines = await hydrateLinesForRevision(client, organizationId, r.id);
  const revision = domain.serializeBomRevision(r, lines);
  const header = domain.serializeBomHeader(
    {
      id: r.header_id,
      organization_id: r.organization_id,
      bom_code: r.bom_code,
      name: r.header_name,
      product_id: r.product_id,
      product_sku: r.product_sku,
      product_name: r.product_name,
      uom_id: r.header_uom_id,
      uom_code: r.header_uom_code,
      bom_type: r.bom_type,
      base_quantity: r.base_quantity,
      routing_id: r.routing_id,
      currency_code: r.currency_code,
      is_default: r.is_default,
      active_revision_id: r.active_revision_id,
      status: r.header_status
    },
    { revisions: [revision], activeRevision: revision }
  );
  return { header, revision };
}

async function listBomDependencyEdges(client, organizationId, { excludeRevisionId = null } = {}) {
  const params = [organizationId];
  let excl = '';
  if (excludeRevisionId) {
    params.push(excludeRevisionId);
    excl = ` AND r.id <> $${params.length}`;
  }
  const { rows } = await client.query(
    `SELECT h.product_id AS parent_product_id,
            l.component_product_id AS child_product_id,
            s.substitute_product_id
     FROM bom_headers h
     INNER JOIN bom_revisions r ON r.organization_id = h.organization_id AND r.bom_header_id = h.id
     INNER JOIN bom_lines l ON l.organization_id = r.organization_id AND l.bom_revision_id = r.id
     LEFT JOIN bom_line_substitutes s ON s.organization_id = l.organization_id AND s.bom_line_id = l.id
     WHERE h.organization_id = $1
       AND h.status = 'ACTIVE'
       AND r.status IN ('ACTIVE', 'PENDING_APPROVAL', 'DRAFT')${excl}`,
    params
  );

  const edges = new Map();
  for (const row of rows) {
    if (!edges.has(row.parent_product_id)) edges.set(row.parent_product_id, new Set());
    edges.get(row.parent_product_id).add(row.child_product_id);
    if (row.substitute_product_id) {
      edges.get(row.parent_product_id).add(row.substitute_product_id);
    }
  }
  const arrayMap = new Map();
  for (const [k, set] of edges.entries()) {
    arrayMap.set(k, [...set]);
  }
  return arrayMap;
}

async function findEffectiveActiveBomsMap(client, organizationId, effectiveDate) {
  const { rows } = await client.query(
    `SELECT r.*, h.id AS header_id, h.bom_code, h.name AS header_name,
            h.product_id, h.uom_id AS header_uom_id, h.bom_type, h.base_quantity,
            h.routing_id, h.currency_code, h.is_default, h.active_revision_id, h.status AS header_status,
            p.sku AS product_sku, p.name AS product_name, u.code AS header_uom_code
     FROM bom_headers h
     INNER JOIN bom_revisions r ON r.organization_id = h.organization_id AND r.id = h.active_revision_id
     INNER JOIN products p ON p.organization_id = h.organization_id AND p.id = h.product_id
     INNER JOIN units_of_measure u ON u.organization_id = h.organization_id AND u.id = h.uom_id
     WHERE h.organization_id = $1
       AND h.status = 'ACTIVE'
       AND r.status = 'ACTIVE'
       AND r.effective_from <= $2::date
       AND (r.effective_to IS NULL OR r.effective_to >= $2::date)
     ORDER BY h.is_default DESC, h.created_at DESC`,
    [organizationId, effectiveDate]
  );

  const byProductId = new Map();
  for (const r of rows) {
    if (byProductId.has(r.product_id)) continue;
    const lines = await hydrateLinesForRevision(client, organizationId, r.id);
    const revision = domain.serializeBomRevision(r, lines);
    const header = domain.serializeBomHeader(
      {
        id: r.header_id,
        organization_id: r.organization_id,
        bom_code: r.bom_code,
        name: r.header_name,
        product_id: r.product_id,
        product_sku: r.product_sku,
        product_name: r.product_name,
        uom_id: r.header_uom_id,
        uom_code: r.header_uom_code,
        bom_type: r.bom_type,
        base_quantity: r.base_quantity,
        routing_id: r.routing_id,
        currency_code: r.currency_code,
        is_default: r.is_default,
        active_revision_id: r.active_revision_id,
        status: r.header_status
      },
      { revisions: [revision], activeRevision: revision }
    );
    byProductId.set(r.product_id, { header, revision });
  }
  return byProductId;
}

async function insertBomHeader(client, organizationId, data) {
  const { rows } = await client.query(
    `INSERT INTO bom_headers (
       organization_id, company_id, branch_id, bom_code, name, product_id, uom_id,
       bom_type, base_quantity, routing_id, currency_code, is_default, status, notes, created_by, updated_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'ACTIVE', $13, $14::uuid, $14::uuid)
     RETURNING id`,
    [
      organizationId,
      data.companyId || null,
      data.branchId || null,
      data.bomCode,
      data.name,
      data.productId,
      data.uomId,
      data.bomType || 'STANDARD',
      data.baseQuantity || '1.0000',
      data.routingId || null,
      data.currencyCode || 'PKR',
      data.isDefault !== false,
      data.notes || null,
      data.createdBy || null
    ]
  );
  return rows[0].id;
}

async function insertBomRevision(client, organizationId, bomHeaderId, data) {
  const { rows } = await client.query(
    `INSERT INTO bom_revisions (
       organization_id, bom_header_id, revision_code, revision_number, effective_from,
       effective_to, status, yield_pct, estimated_unit_cost, change_notes,
       submitted_by, submitted_at, created_by, updated_by
     )
     VALUES (
       $1, $2, $3, $4, COALESCE($5::date, CURRENT_DATE),
       $6::date, $7::varchar, $8, $9, $10,
       $11::uuid, $12::timestamptz, $13::uuid, $13::uuid
     )
     RETURNING id`,
    [
      organizationId,
      bomHeaderId,
      data.revisionCode,
      data.revisionNumber,
      data.effectiveFrom || null,
      data.effectiveTo || null,
      data.status || 'DRAFT',
      data.yieldPct || 100,
      data.estimatedUnitCost || '0.0000',
      data.changeNotes || null,
      data.status === 'PENDING_APPROVAL' ? data.createdBy || null : null,
      data.status === 'PENDING_APPROVAL' ? new Date().toISOString() : null,
      data.createdBy || null
    ]
  );
  return rows[0].id;
}

async function replaceRevisionLines(client, organizationId, bomRevisionId, lines = []) {
  await client.query(`DELETE FROM bom_lines WHERE organization_id = $1 AND bom_revision_id = $2`, [
    organizationId,
    bomRevisionId
  ]);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const { rows: insertedLine } = await client.query(
      `INSERT INTO bom_lines (
         organization_id, bom_revision_id, line_number, component_product_id, uom_id,
         quantity, scrap_factor_pct, rounding_mode, is_phantom, operation_seq, notes
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id`,
      [
        organizationId,
        bomRevisionId,
        line.lineNumber || i + 1,
        line.componentProductId,
        line.uomId,
        line.quantity,
        line.scrapFactorPct ?? 0,
        line.roundingMode || 'ROUND_4',
        Boolean(line.isPhantom),
        line.operationSeq || null,
        line.notes || null
      ]
    );
    const bomLineId = insertedLine[0].id;
    for (const sub of line.substitutes || []) {
      await client.query(
        `INSERT INTO bom_line_substitutes (
           organization_id, bom_line_id, substitute_product_id, uom_id,
           conversion_ratio, priority_rank, notes
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          organizationId,
          bomLineId,
          sub.substituteProductId,
          sub.uomId,
          sub.conversionRatio || '1.000000',
          sub.priorityRank || 1,
          sub.notes || null
        ]
      );
    }
  }
}

async function getNextRevisionNumber(client, organizationId, bomHeaderId) {
  const { rows } = await client.query(
    `SELECT COALESCE(MAX(revision_number), 0)::integer + 1 AS next_num
     FROM bom_revisions
     WHERE organization_id = $1 AND bom_header_id = $2`,
    [organizationId, bomHeaderId]
  );
  return Number(rows[0]?.next_num || 1);
}

async function updateBomRevisionFields(client, organizationId, revisionId, updates) {
  await client.query(
    `UPDATE bom_revisions
     SET effective_from = COALESCE($3::date, effective_from),
         effective_to = COALESCE($4::date, effective_to),
         yield_pct = COALESCE($5::numeric, yield_pct),
         estimated_unit_cost = COALESCE($6::numeric, estimated_unit_cost),
         change_notes = COALESCE($7::text, change_notes),
         rejection_reason = COALESCE($8::text, rejection_reason),
         status = COALESCE($9::varchar, status),
         submitted_by = COALESCE($10::uuid, submitted_by),
         submitted_at = COALESCE($11::timestamptz, submitted_at),
         approved_by = COALESCE($12::uuid, approved_by),
         approved_at = COALESCE($13::timestamptz, approved_at),
         obsoleted_by = COALESCE($14::uuid, obsoleted_by),
         obsoleted_at = COALESCE($15::timestamptz, obsoleted_at),
         updated_by = $16::uuid,
         version = version + 1,
         updated_at = NOW()
     WHERE organization_id = $1 AND id = $2`,
    [
      organizationId,
      revisionId,
      updates.effectiveFrom || null,
      updates.effectiveTo || null,
      updates.yieldPct ?? null,
      updates.estimatedUnitCost ?? null,
      updates.changeNotes || null,
      updates.rejectionReason || null,
      updates.status || null,
      updates.submittedBy || null,
      updates.submittedAt || null,
      updates.approvedBy || null,
      updates.approvedAt || null,
      updates.obsoletedBy || null,
      updates.obsoletedAt || null,
      updates.updatedBy || null
    ]
  );
}

async function supersedeActiveRevisionsForHeader(
  client,
  organizationId,
  bomHeaderId,
  { exceptRevisionId, actorUserId }
) {
  await client.query(
    `UPDATE bom_revisions
     SET status = 'OBSOLETE',
         obsoleted_by = $4::uuid,
         obsoleted_at = NOW(),
         updated_by = $4::uuid,
         version = version + 1,
         updated_at = NOW()
     WHERE organization_id = $1
       AND bom_header_id = $2
       AND id <> $3
       AND status = 'ACTIVE'`,
    [organizationId, bomHeaderId, exceptRevisionId, actorUserId || null]
  );
}

async function setHeaderActiveRevision(client, organizationId, bomHeaderId, revisionId, updatedBy) {
  await client.query(
    `UPDATE bom_headers
     SET active_revision_id = $3::uuid,
         updated_by = $4::uuid,
         version = version + 1,
         updated_at = NOW()
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, bomHeaderId, revisionId || null, updatedBy || null]
  );
}

module.exports = {
  listBomHeaders,
  findBomHeaderById,
  findBomRevisionById,
  listBomDependencyEdges,
  findEffectiveActiveBomsMap,
  insertBomHeader,
  insertBomRevision,
  replaceRevisionLines,
  getNextRevisionNumber,
  updateBomRevisionFields,
  supersedeActiveRevisionsForHeader,
  setHeaderActiveRevision
};
