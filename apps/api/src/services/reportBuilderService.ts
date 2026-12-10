import { AppError } from '../utils/errors';

export type ReportCategory =
  | 'BILLING'
  | 'PATIENTS'
  | 'OPD'
  | 'IPD'
  | 'LABORATORY'
  | 'RADIOLOGY'
  | 'INVENTORY'
  | 'PROCUREMENT'
  | 'HR'
  | 'ASSETS';

export interface FieldDefinition {
  key: string;
  label: string;
  type: 'string' | 'number' | 'date';
  sensitivePermission?: string;
}

export const REPORT_FIELD_REGISTRY: Record<ReportCategory, FieldDefinition[]> = {
  BILLING: [
    { key: 'billNumber', label: 'Bill Number', type: 'string' },
    { key: 'billType', label: 'Bill Type', type: 'string' },
    { key: 'status', label: 'Status', type: 'string' },
    { key: 'billDate', label: 'Bill Date', type: 'date' },
    { key: 'grossTotal', label: 'Gross Total', type: 'number' },
    { key: 'totalDiscount', label: 'Discount', type: 'number' },
    { key: 'paidAmount', label: 'Paid Amount', type: 'number' },
  ],
  PATIENTS: [
    { key: 'mrn', label: 'MRN', type: 'string' },
    { key: 'gender', label: 'Gender', type: 'string' },
    { key: 'bloodGroup', label: 'Blood Group', type: 'string' },
    { key: 'city', label: 'City', type: 'string' },
    { key: 'createdAt', label: 'Registered At', type: 'date' },
  ],
  OPD: [
    { key: 'encounterNumber', label: 'Encounter #', type: 'string' },
    { key: 'type', label: 'Type', type: 'string' },
    { key: 'status', label: 'Status', type: 'string' },
    { key: 'createdAt', label: 'Visit Date', type: 'date' },
  ],
  IPD: [
    { key: 'admissionNumber', label: 'Admission #', type: 'string' },
    { key: 'status', label: 'Status', type: 'string' },
    { key: 'admissionDate', label: 'Admission Date', type: 'date' },
    { key: 'actualDischargeDate', label: 'Discharge Date', type: 'date' },
  ],
  LABORATORY: [
    { key: 'barcode', label: 'Sample Barcode', type: 'string' },
    { key: 'status', label: 'Status', type: 'string' },
    { key: 'createdAt', label: 'Created At', type: 'date' },
    { key: 'verifiedAt', label: 'Verified At', type: 'date' },
  ],
  RADIOLOGY: [
    { key: 'accessionNumber', label: 'Accession #', type: 'string' },
    { key: 'modality', label: 'Modality', type: 'string' },
    { key: 'status', label: 'Status', type: 'string' },
    { key: 'createdAt', label: 'Scheduled At', type: 'date' },
  ],
  INVENTORY: [
    { key: 'batchNumber', label: 'Batch #', type: 'string' },
    { key: 'status', label: 'Status', type: 'string' },
    { key: 'availableQty', label: 'Available Qty', type: 'number' },
    { key: 'purchaseRate', label: 'Purchase Rate', type: 'number' },
    { key: 'expiryDate', label: 'Expiry Date', type: 'date' },
  ],
  PROCUREMENT: [
    { key: 'poNumber', label: 'PO Number', type: 'string' },
    { key: 'status', label: 'Status', type: 'string' },
    { key: 'totalAmount', label: 'PO Amount', type: 'number' },
    { key: 'createdAt', label: 'Created At', type: 'date' },
  ],
  HR: [
    { key: 'employeeCode', label: 'Employee Code', type: 'string' },
    { key: 'designation', label: 'Designation', type: 'string' },
    { key: 'employmentType', label: 'Employment Type', type: 'string' },
    { key: 'status', label: 'Status', type: 'string' },
    { key: 'joiningDate', label: 'Joining Date', type: 'date' },
  ],
  ASSETS: [
    { key: 'assetCode', label: 'Asset Code', type: 'string' },
    { key: 'name', label: 'Asset Name', type: 'string' },
    { key: 'category', label: 'Category', type: 'string' },
    { key: 'status', label: 'Status', type: 'string' },
    { key: 'purchaseCost', label: 'Purchase Cost', type: 'number' },
  ],
};

export interface CustomReportRunParams {
  category: ReportCategory;
  fields: string[];
  filters?: {
    from?: string;
    to?: string;
    status?: string;
    branchId?: string;
    departmentId?: string;
  };
  groupBy?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

export function validateReportFields(category: ReportCategory, fields: string[], groupBy?: string, sortBy?: string) {
  const allowed = REPORT_FIELD_REGISTRY[category];
  if (!allowed) {
    throw AppError.badRequest(`Unsupported report category: ${category}`);
  }
  const allowedMap = new Map(allowed.map((f) => [f.key, f]));
  if (!Array.isArray(fields) || fields.length === 0) {
    throw AppError.badRequest('At least one allowlisted field must be selected');
  }
  for (const f of fields) {
    if (!allowedMap.has(f)) {
      throw AppError.badRequest(`Field "${f}" is not in the allowlisted registry for ${category}`);
    }
  }
  if (groupBy && !allowedMap.has(groupBy)) {
    throw AppError.badRequest(`groupBy field "${groupBy}" is not in the allowlisted registry for ${category}`);
  }
  if (sortBy && !allowedMap.has(sortBy)) {
    throw AppError.badRequest(`sortBy field "${sortBy}" is not in the allowlisted registry for ${category}`);
  }
  return allowedMap;
}

export async function executeCustomReport(
  prismaTenant: any,
  tenantId: string,
  userId: string,
  params: CustomReportRunParams
) {
  const allowedMap = validateReportFields(params.category, params.fields, params.groupBy, params.sortBy);
  const page = Math.max(1, Number(params.page || 1));
  const limit = Math.min(500, Math.max(1, Number(params.limit || 50)));
  const skip = (page - 1) * limit;
  const sortDir = params.sortDir === 'asc' ? 'asc' : 'desc';

  const dateFilter: any = {};
  if (params.filters?.from) {
    const d = new Date(params.filters.from);
    if (Number.isNaN(d.getTime())) throw AppError.badRequest('Invalid filters.from date');
    dateFilter.gte = d;
  }
  if (params.filters?.to) {
    const d = new Date(params.filters.to);
    if (Number.isNaN(d.getTime())) throw AppError.badRequest('Invalid filters.to date');
    dateFilter.lte = d;
  }
  const hasDate = Object.keys(dateFilter).length > 0;

  const select: Record<string, boolean> = {};
  for (const f of params.fields) select[f] = true;
  if (params.groupBy) select[params.groupBy] = true;
  if (params.sortBy) select[params.sortBy] = true;

  const orderBy = params.sortBy ? { [params.sortBy]: sortDir } : undefined;
  let rows: any[] = [];
  let totalCount = 0;

  const whereBase: any = { tenantId };
  if (params.filters?.status) whereBase.status = params.filters.status;

  switch (params.category) {
    case 'BILLING': {
      const w = { ...whereBase, ...(hasDate ? { billDate: dateFilter } : {}), ...(params.filters?.branchId ? { branchId: params.filters.branchId } : {}) };
      [rows, totalCount] = await Promise.all([
        prismaTenant.bill.findMany({ where: w, select, orderBy: orderBy || { billDate: 'desc' }, take: limit, skip }),
        prismaTenant.bill.count({ where: w }),
      ]);
      break;
    }
    case 'PATIENTS': {
      const w = { tenantId, ...(hasDate ? { createdAt: dateFilter } : {}) };
      [rows, totalCount] = await Promise.all([
        prismaTenant.patient.findMany({ where: w, select, orderBy: orderBy || { createdAt: 'desc' }, take: limit, skip }),
        prismaTenant.patient.count({ where: w }),
      ]);
      break;
    }
    case 'OPD': {
      const w = { ...whereBase, type: 'OPD', ...(hasDate ? { createdAt: dateFilter } : {}), ...(params.filters?.departmentId ? { departmentId: params.filters.departmentId } : {}) };
      [rows, totalCount] = await Promise.all([
        prismaTenant.encounter.findMany({ where: w, select, orderBy: orderBy || { createdAt: 'desc' }, take: limit, skip }),
        prismaTenant.encounter.count({ where: w }),
      ]);
      break;
    }
    case 'IPD': {
      const w = { ...whereBase, ...(hasDate ? { admissionDate: dateFilter } : {}), ...(params.filters?.departmentId ? { departmentId: params.filters.departmentId } : {}) };
      [rows, totalCount] = await Promise.all([
        prismaTenant.admission.findMany({ where: w, select, orderBy: orderBy || { admissionDate: 'desc' }, take: limit, skip }),
        prismaTenant.admission.count({ where: w }),
      ]);
      break;
    }
    case 'LABORATORY': {
      const w = { ...whereBase, ...(hasDate ? { createdAt: dateFilter } : {}) };
      [rows, totalCount] = await Promise.all([
        prismaTenant.labSample.findMany({ where: w, select, orderBy: orderBy || { createdAt: 'desc' }, take: limit, skip }),
        prismaTenant.labSample.count({ where: w }),
      ]);
      break;
    }
    case 'RADIOLOGY': {
      const w = { ...whereBase, ...(hasDate ? { createdAt: dateFilter } : {}) };
      [rows, totalCount] = await Promise.all([
        prismaTenant.radiologyStudy.findMany({ where: w, select, orderBy: orderBy || { createdAt: 'desc' }, take: limit, skip }),
        prismaTenant.radiologyStudy.count({ where: w }),
      ]);
      break;
    }
    case 'INVENTORY': {
      const w = { ...whereBase, ...(hasDate ? { expiryDate: dateFilter } : {}) };
      [rows, totalCount] = await Promise.all([
        prismaTenant.inventoryBatch.findMany({ where: w, select, orderBy: orderBy || { expiryDate: 'asc' }, take: limit, skip }),
        prismaTenant.inventoryBatch.count({ where: w }),
      ]);
      break;
    }
    case 'PROCUREMENT': {
      const w = { ...whereBase, ...(hasDate ? { createdAt: dateFilter } : {}) };
      [rows, totalCount] = await Promise.all([
        prismaTenant.purchaseOrder.findMany({ where: w, select, orderBy: orderBy || { createdAt: 'desc' }, take: limit, skip }),
        prismaTenant.purchaseOrder.count({ where: w }),
      ]);
      break;
    }
    case 'HR': {
      const w = { tenantId, ...(params.filters?.departmentId ? { departmentId: params.filters.departmentId } : {}) };
      [rows, totalCount] = await Promise.all([
        prismaTenant.employee.findMany({ where: w, select, orderBy: orderBy || { joiningDate: 'desc' }, take: limit, skip }),
        prismaTenant.employee.count({ where: w }),
      ]);
      break;
    }
    case 'ASSETS': {
      const w = { ...whereBase };
      [rows, totalCount] = await Promise.all([
        prismaTenant.asset.findMany({ where: w, select, orderBy: orderBy || { assetCode: 'asc' }, take: limit, skip }),
        prismaTenant.asset.count({ where: w }),
      ]);
      break;
    }
  }

  let groupedSummary: Array<{ group: string; count: number }> | undefined;
  if (params.groupBy) {
    const counts = new Map<string, number>();
    for (const r of rows) {
      const val = r[params.groupBy] === null || r[params.groupBy] === undefined ? 'Unassigned' : String(r[params.groupBy]);
      counts.set(val, (counts.get(val) || 0) + 1);
    }
    groupedSummary = Array.from(counts.entries()).map(([group, count]) => ({ group, count }));
  }

  // Project strictly to requested allowlisted fields
  const projected = rows.map((r) => {
    const out: Record<string, any> = {};
    for (const f of params.fields) {
      out[f] = r[f] instanceof Date ? r[f].toISOString() : r[f];
    }
    return out;
  });

  await prismaTenant.auditLog.create({
    data: {
      tenantId,
      userId,
      action: 'CUSTOM_REPORT_EXECUTED',
      entity: 'SavedReport',
      entityId: 'custom-report',
      after: { category: params.category, fields: params.fields, rowCount: projected.length },
    },
  });

  return {
    category: params.category,
    columns: params.fields.map((f) => ({ key: f, label: allowedMap.get(f)!.label, type: allowedMap.get(f)!.type })),
    rows: projected,
    groupedSummary,
    pagination: {
      page,
      limit,
      totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / limit)),
    },
  };
}
