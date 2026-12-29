import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import crypto from 'crypto';

const { storeState, makePrismaProxy, MockTenantViolationError } = vi.hoisted(() => {
  /**
   * Hermetic stateful relational & transactional mock for @enterprise-hms/database.
   */
  type StoreData = Record<string, any[]>;

  const storeState: {
    data: StoreData;
    failNextOp: { model: string; op: string; message?: string } | null;
  } = {
    data: {},
    failNextOp: null,
  };

  function cloneDeep<T>(obj: T): T {
    return structuredClone(obj);
  }

const TENANT_SCOPED_MODELS = new Set([
  'hospital',
  'branch',
  'department',
  'user',
  'staff',
  'doctor',
  'patient',
  'encounter',
  'admission',
  'investigationOrder',
  'labSample',
  'labResult',
  'criticalResult',
  'criticalResultAcknowledgment',
  'diagnosticCategory',
  'diagnosticService',
  'diagnosticParameter',
  'specimenType',
  'radiologyStudy',
  'radiologyReport',
  'radiologyImage',
  'prescription',
  'pharmacyDispensing',
  'product',
  'productCategory',
  'unit',
  'inventoryLocation',
  'inventoryBatch',
  'inventoryLedger',
  'supplier',
  'purchaseRequest',
  'purchaseOrder',
  'goodsReceipt',
  'chargeMaster',
  'tariff',
  'bill',
  'payment',
  'refund',
  'chartOfAccount',
  'journal',
  'insuranceProvider',
  'tpa',
  'patientInsurance',
  'claim',
  'claimSettlement',
  'auditLog',
  'systemSetting',
  'tenantEntitlement',
  'systemConfiguration',
]);

// Foreign-key relation metadata for nested create & include resolution
const CHILD_RELATIONS: Record<string, Record<string, { model: string; fk: string; isArray?: boolean }>> = {
  hospital: { tenant: { model: 'tenant', fk: 'tenantId', isArray: false } },
  branch: { hospital: { model: 'hospital', fk: 'hospitalId', isArray: false } },
  doctor: {
    user: { model: 'user', fk: 'userId', isArray: false },
    branch: { model: 'branch', fk: 'branchId', isArray: false },
  },
  staff: { user: { model: 'user', fk: 'userId', isArray: false } },
  department: { hospital: { model: 'hospital', fk: 'hospitalId', isArray: false } },
  patient: {
    allergies: { model: 'patientAllergy', fk: 'patientId', isArray: true },
    alerts: { model: 'patientAlert', fk: 'patientId', isArray: true },
  },
  encounter: {
    patient: { model: 'patient', fk: 'patientId', isArray: false },
    branch: { model: 'branch', fk: 'branchId', isArray: false },
    bills: { model: 'bill', fk: 'encounterId', isArray: true },
  },
  admission: {
    patient: { model: 'patient', fk: 'patientId', isArray: false },
    encounter: { model: 'encounter', fk: 'encounterId', isArray: false },
  },
  bed: {
    ward: { model: 'ward', fk: 'wardId', isArray: false },
  },
  diagnosticCategory: {
    services: { model: 'diagnosticService', fk: 'categoryId', isArray: true },
  },
  diagnosticService: {
    category: { model: 'diagnosticCategory', fk: 'categoryId', isArray: false },
    panels: { model: 'diagnosticPanel', fk: 'serviceId', isArray: true },
  },
  diagnosticPanel: {
    parameter: { model: 'diagnosticParameter', fk: 'parameterId', isArray: false },
    service: { model: 'diagnosticService', fk: 'serviceId', isArray: false },
  },
  diagnosticParameter: {
    ranges: { model: 'diagnosticParameterRange', fk: 'parameterId', isArray: true },
  },
  investigationOrder: {
    patient: { model: 'patient', fk: 'patientId', isArray: false },
    encounter: { model: 'encounter', fk: 'encounterId', isArray: false },
    items: { model: 'investigationOrderItem', fk: 'orderId', isArray: true },
  },
  investigationOrderItem: {
    order: { model: 'investigationOrder', fk: 'orderId', isArray: false },
    samples: { model: 'labSample', fk: 'orderItemId', isArray: true },
    labSample: { model: 'labSample', fk: 'orderItemId', isArray: false },
    service: { model: 'diagnosticService', fk: 'serviceId', isArray: false },
  },
  labSample: {
    patient: { model: 'patient', fk: 'patientId', isArray: false },
    orderItem: { model: 'investigationOrderItem', fk: 'orderItemId', isArray: false },
    results: { model: 'labResult', fk: 'sampleId', isArray: true },
    criticalResults: { model: 'criticalResult', fk: 'sampleId', isArray: true },
  },
  labResult: {
    sample: { model: 'labSample', fk: 'sampleId', isArray: false },
    parameter: { model: 'diagnosticParameter', fk: 'parameterId', isArray: false },
  },
  criticalResult: {
    sample: { model: 'labSample', fk: 'sampleId', isArray: false },
    acknowledgments: { model: 'criticalResultAcknowledgment', fk: 'criticalResultId', isArray: true },
  },
  radiologyStudy: {
    patient: { model: 'patient', fk: 'patientId', isArray: false },
    encounter: { model: 'encounter', fk: 'encounterId', isArray: false },
    orderItem: { model: 'investigationOrderItem', fk: 'orderItemId', isArray: false },
    report: { model: 'radiologyReport', fk: 'studyId', isArray: false },
    images: { model: 'radiologyImage', fk: 'studyId', isArray: true },
  },
  radiologyReport: {
    study: { model: 'radiologyStudy', fk: 'studyId', isArray: false },
  },
  prescription: {
    patient: { model: 'patient', fk: 'patientId', isArray: false },
    doctor: { model: 'doctor', fk: 'doctorId', isArray: false },
    items: { model: 'prescriptionItem', fk: 'prescriptionId', isArray: true },
    dispensings: { model: 'pharmacyDispensing', fk: 'prescriptionId', isArray: true },
  },
  pharmacyDispensing: {
    patient: { model: 'patient', fk: 'patientId', isArray: false },
    prescription: { model: 'prescription', fk: 'prescriptionId', isArray: false },
    items: { model: 'pharmacyDispensingItem', fk: 'dispensingId', isArray: true },
  },
  pharmacyDispensingItem: {
    dispensing: { model: 'pharmacyDispensing', fk: 'dispensingId', isArray: false },
    product: { model: 'product', fk: 'productId', isArray: false },
    batch: { model: 'inventoryBatch', fk: 'batchId', isArray: false },
  },
  product: {
    category: { model: 'productCategory', fk: 'categoryId', isArray: false },
    unit: { model: 'unit', fk: 'unitId', isArray: false },
    batches: { model: 'inventoryBatch', fk: 'productId', isArray: true },
  },
  inventoryBatch: {
    product: { model: 'product', fk: 'productId', isArray: false },
    location: { model: 'inventoryLocation', fk: 'locationId', isArray: false },
  },
  inventoryLedger: {
    product: { model: 'product', fk: 'productId', isArray: false },
    batch: { model: 'inventoryBatch', fk: 'batchId', isArray: false },
    location: { model: 'inventoryLocation', fk: 'locationId', isArray: false },
  },
  purchaseRequest: {
    items: { model: 'purchaseRequestItem', fk: 'requestId', isArray: true },
    department: { model: 'department', fk: 'departmentId', isArray: false },
    requestedBy: { model: 'user', fk: 'requestedById', isArray: false },
  },
  purchaseRequestItem: {
    product: { model: 'product', fk: 'productId', isArray: false },
  },
  purchaseOrder: {
    supplier: { model: 'supplier', fk: 'supplierId', isArray: false },
    request: { model: 'purchaseRequest', fk: 'requestId', isArray: false },
    items: { model: 'purchaseOrderItem', fk: 'poId', isArray: true },
    goodsReceipts: { model: 'goodsReceipt', fk: 'poId', isArray: true },
  },
  purchaseOrderItem: {
    product: { model: 'product', fk: 'productId', isArray: false },
    po: { model: 'purchaseOrder', fk: 'poId', isArray: false },
  },
  goodsReceipt: {
    supplier: { model: 'supplier', fk: 'supplierId', isArray: false },
    purchaseOrder: { model: 'purchaseOrder', fk: 'poId', isArray: false },
    items: { model: 'goodsReceiptItem', fk: 'receiptId', isArray: true },
  },
  goodsReceiptItem: {
    product: { model: 'product', fk: 'productId', isArray: false },
  },
  bill: {
    patient: { model: 'patient', fk: 'patientId', isArray: false },
    encounter: { model: 'encounter', fk: 'encounterId', isArray: false },
    items: { model: 'billItem', fk: 'billId', isArray: true },
    payments: { model: 'payment', fk: 'billId', isArray: true },
  },
  payment: {
    bill: { model: 'bill', fk: 'billId', isArray: false },
    patient: { model: 'patient', fk: 'patientId', isArray: false },
    refunds: { model: 'refund', fk: 'paymentId', isArray: true },
    receivedBy: { model: 'user', fk: 'receivedById', isArray: false },
  },
  refund: {
    payment: { model: 'payment', fk: 'paymentId', isArray: false },
  },
  chartOfAccount: {
    journalLines: { model: 'journalLine', fk: 'accountId', isArray: true },
  },
  journal: {
    lines: { model: 'journalLine', fk: 'journalId', isArray: true },
  },
  journalLine: {
    account: { model: 'chartOfAccount', fk: 'accountId', isArray: false },
    journal: { model: 'journal', fk: 'journalId', isArray: false },
  },
  claim: {
    bill: { model: 'bill', fk: 'billId', isArray: false },
    provider: { model: 'insuranceProvider', fk: 'providerId', isArray: false },
    tpa: { model: 'tpa', fk: 'tpaId', isArray: false },
    settlements: { model: 'claimSettlement', fk: 'claimId', isArray: true },
  },
  patientInsurance: {
    provider: { model: 'insuranceProvider', fk: 'providerId', isArray: false },
    tpa: { model: 'tpa', fk: 'tpaId', isArray: false },
    patient: { model: 'patient', fk: 'patientId', isArray: false },
  },
};

function getTable(name: string): any[] {
  if (!storeState.data[name]) storeState.data[name] = [];
  return storeState.data[name];
}

function matchesValue(recordVal: any, cond: any): boolean {
  if (cond === undefined) return true;
  if (cond === null || typeof cond !== 'object' || cond instanceof Date) {
    if (recordVal instanceof Date && cond instanceof Date) {
      return recordVal.getTime() === cond.getTime();
    }
    return recordVal === cond;
  }

  if ('equals' in cond && recordVal !== cond.equals) return false;
  if ('not' in cond && matchesValue(recordVal, cond.not)) return false;
  if ('in' in cond && !(cond.in as any[]).includes(recordVal)) return false;
  if ('notIn' in cond && (cond.notIn as any[]).includes(recordVal)) return false;
  if ('contains' in cond) {
    const s = String(recordVal || '').toLowerCase();
    const q = String(cond.contains || '').toLowerCase();
    if (!s.includes(q)) return false;
  }
  if ('startsWith' in cond) {
    if (!String(recordVal || '').startsWith(String(cond.startsWith))) return false;
  }
  if ('gt' in cond) {
    const a = recordVal instanceof Date ? recordVal.getTime() : Number(recordVal);
    const b = cond.gt instanceof Date ? cond.gt.getTime() : Number(cond.gt);
    if (!(a > b)) return false;
  }
  if ('gte' in cond) {
    const a = recordVal instanceof Date ? recordVal.getTime() : Number(recordVal);
    const b = cond.gte instanceof Date ? cond.gte.getTime() : Number(cond.gte);
    if (!(a >= b)) return false;
  }
  if ('lt' in cond) {
    const a = recordVal instanceof Date ? recordVal.getTime() : Number(recordVal);
    const b = cond.lt instanceof Date ? cond.lt.getTime() : Number(cond.lt);
    if (!(a < b)) return false;
  }
  if ('lte' in cond) {
    const a = recordVal instanceof Date ? recordVal.getTime() : Number(recordVal);
    const b = cond.lte instanceof Date ? cond.lte.getTime() : Number(cond.lte);
    if (!(a <= b)) return false;
  }
  return true;
}

function resolveCompoundWhere(where: any): any {
  if (!where || typeof where !== 'object') return where;
  const flat: any = {};
  for (const [k, v] of Object.entries(where)) {
    if (
      v &&
      typeof v === 'object' &&
      !(v instanceof Date) &&
      !Array.isArray(v) &&
      k.includes('_') &&
      !['AND', 'OR', 'NOT'].includes(k)
    ) {
      Object.assign(flat, v);
    } else {
      flat[k] = v;
    }
  }
  return flat;
}

function matchesWhere(modelName: string, row: any, rawWhere: any): boolean {
  if (!rawWhere) return true;
  const where = resolveCompoundWhere(rawWhere);
  for (const [key, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (key === 'AND') {
      const arr = Array.isArray(cond) ? cond : [cond];
      if (!arr.every((sub) => matchesWhere(modelName, row, sub))) return false;
      continue;
    }
    if (key === 'OR') {
      const arr = Array.isArray(cond) ? cond : [cond];
      if (!arr.some((sub) => matchesWhere(modelName, row, sub))) return false;
      continue;
    }
    if (key === 'NOT') {
      if (matchesWhere(modelName, row, cond)) return false;
      continue;
    }

    const rel = CHILD_RELATIONS[modelName]?.[key];
    if (rel && cond && typeof cond === 'object') {
      if (rel.isArray) {
        const children = getTable(rel.model).filter((c) => c[rel.fk] === row.id);
        if ('some' in cond && !children.some((c) => matchesWhere(rel.model, c, cond.some))) {
          return false;
        }
        if ('none' in cond && children.some((c) => matchesWhere(rel.model, c, cond.none))) {
          return false;
        }
        if ('every' in cond && !children.every((c) => matchesWhere(rel.model, c, cond.every))) {
          return false;
        }
      } else {
        const target = getTable(rel.model).find((p) => p.id === row[rel.fk]);
        if (!target || !matchesWhere(rel.model, target, cond)) return false;
      }
      continue;
    }

    if (!matchesValue(row[key], cond)) return false;
  }
  return true;
}

function hydrateRow(modelName: string, row: any, include?: any, select?: any): any {
  if (!row) return row;
  const base = cloneDeep(row);

  if (select) {
    const picked: any = {};
    for (const [k, spec] of Object.entries(select)) {
      if (!spec) continue;
      const rel = CHILD_RELATIONS[modelName]?.[k];
      if (rel) {
        picked[k] = resolveRelation(modelName, row, rel, spec);
      } else {
        picked[k] = base[k];
      }
    }
    return picked;
  }

  if (include) {
    for (const [k, spec] of Object.entries(include)) {
      if (!spec) continue;
      const rel = CHILD_RELATIONS[modelName]?.[k];
      if (rel) {
        base[k] = resolveRelation(modelName, row, rel, spec);
      }
    }
  }

  return base;
}

function resolveRelation(
  parentModel: string,
  row: any,
  rel: { model: string; fk: string; isArray?: boolean },
  spec: any
): any {
  const childInclude = typeof spec === 'object' ? spec.include : undefined;
  const childSelect = typeof spec === 'object' ? spec.select : undefined;
  const childWhere = typeof spec === 'object' ? spec.where : undefined;

  if (rel.isArray) {
    let items = getTable(rel.model).filter((c) => c[rel.fk] === row.id);
    if (childWhere) {
      items = items.filter((c) => matchesWhere(rel.model, c, childWhere));
    }
    if (typeof spec === 'object' && spec.orderBy) {
      items = applyOrderBy(items, spec.orderBy);
    }
    return items.map((c) => hydrateRow(rel.model, c, childInclude, childSelect));
  }

  // Forward belongs-to vs reverse has-one
  if (row[rel.fk] !== undefined && row[rel.fk] !== null) {
    const target = getTable(rel.model).find((p) => p.id === row[rel.fk]) || null;
    return target ? hydrateRow(rel.model, target, childInclude, childSelect) : null;
  }

  // Reverse has-one (e.g., investigationOrderItem.labSample -> labSample.orderItemId === row.id)
  const target = getTable(rel.model).find((c) => c[rel.fk] === row.id) || null;
  return target ? hydrateRow(rel.model, target, childInclude, childSelect) : null;
}

function applyOrderBy(rows: any[], orderBy: any): any[] {
  if (!orderBy) return rows;
  const specs = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((a, b) => {
    for (const s of specs) {
      const [field, dir] = Object.entries(s)[0] as [string, string];
      const av = a[field] instanceof Date ? a[field].getTime() : a[field];
      const bv = b[field] instanceof Date ? b[field].getTime() : b[field];
      if (av < bv) return dir === 'desc' ? 1 : -1;
      if (av > bv) return dir === 'desc' ? -1 : 1;
    }
    return 0;
  });
}

function applyFieldUpdate(row: any, data: any) {
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v)) {
      if ('increment' in v) {
        row[k] = Number(row[k] || 0) + Number(v.increment);
        continue;
      }
      if ('decrement' in v) {
        row[k] = Number(row[k] || 0) - Number(v.decrement);
        continue;
      }
      if ('set' in v) {
        row[k] = v.set;
        continue;
      }
    }
    row[k] = v;
  }
  row.updatedAt = new Date();
}

const MODEL_DEFAULTS: Record<string, Record<string, any>> = {
  supplier: { isActive: true },
  doctor: { isActive: true },
  product: { isActive: true },
  inventoryBatch: { status: 'ACTIVE' },
  inventoryLocation: { isActive: true },
  chartOfAccount: { isActive: true },
  insuranceProvider: { isActive: true },
  tpa: { isActive: true },
  diagnosticService: { status: 'ACTIVE' },
};

function createRecord(modelName: string, data: any): any {
  const table = getTable(modelName);
  const now = new Date();
  const dynamicDefaults: Record<string, any> =
    modelName === 'payment'
      ? { status: 'SUCCESS', paymentDate: now }
      : modelName === 'bill'
      ? { paidAmount: 0, payerExpected: 0, patientPayable: 0, outstandingAmount: 0, billDate: now }
      : {};
  const row: any = {
    id: data.id || globalThis.crypto.randomUUID(),
    createdAt: data.createdAt || now,
    updatedAt: data.updatedAt || now,
    ...(MODEL_DEFAULTS[modelName] || {}),
    ...dynamicDefaults,
  };

  const nestedCreates: Array<{ rel: { model: string; fk: string; isArray?: boolean }; items: any[] }> = [];

  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    const rel = CHILD_RELATIONS[modelName]?.[k];
    if (rel && v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
      if ('connect' in v && v.connect?.id) {
        row[rel.fk] = v.connect.id;
        continue;
      }
      if ('create' in v) {
        const list = Array.isArray(v.create) ? v.create : [v.create];
        nestedCreates.push({ rel, items: list });
        continue;
      }
      if ('createMany' in v && Array.isArray(v.createMany?.data)) {
        nestedCreates.push({ rel, items: v.createMany.data });
        continue;
      }
    }
    row[k] = v;
  }

  // Unique constraints relevant to concurrency / idempotency tests
  if (modelName === 'bill' && row.billNumber && table.some((b) => b.billNumber === row.billNumber)) {
    const err: any = new Error('Unique constraint failed on billNumber');
    err.code = 'P2002';
    err.meta = { target: ['billNumber'] };
    throw err;
  }

  table.push(row);

  for (const nc of nestedCreates) {
    for (const childData of nc.items) {
      createRecord(nc.rel.model, {
        ...childData,
        [nc.rel.fk]: row.id,
        ...(childData.tenantId === undefined && row.tenantId ? { tenantId: row.tenantId } : {}),
      });
    }
  }

  return row;
}

function buildDelegate(modelName: string, scopedTenantId?: string) {
  const maybeFail = (op: string) => {
    if (storeState.failNextOp && storeState.failNextOp.model === modelName && storeState.failNextOp.op === op) {
      const msg = storeState.failNextOp.message || `Simulated failure in ${modelName}.${op}`;
      storeState.failNextOp = null;
      throw new Error(msg);
    }
  };

  const scopeWhere = (where: any) => {
    if (!scopedTenantId || !TENANT_SCOPED_MODELS.has(modelName)) return where;
    if (!where) return { tenantId: scopedTenantId };
    return { AND: [where, { tenantId: scopedTenantId }] };
  };

  return {
    async findMany(args: any = {}) {
      maybeFail('findMany');
      let rows = getTable(modelName).filter((r) => matchesWhere(modelName, r, scopeWhere(args.where)));
      if (args.orderBy) rows = applyOrderBy(rows, args.orderBy);
      if (args.skip) rows = rows.slice(args.skip);
      if (args.take !== undefined) rows = rows.slice(0, args.take);
      return rows.map((r) => hydrateRow(modelName, r, args.include, args.select));
    },
    async findFirst(args: any = {}) {
      maybeFail('findFirst');
      let rows = getTable(modelName).filter((r) => matchesWhere(modelName, r, scopeWhere(args.where)));
      if (args.orderBy) rows = applyOrderBy(rows, args.orderBy);
      const hit = rows[0] || null;
      return hit ? hydrateRow(modelName, hit, args.include, args.select) : null;
    },
    async findUnique(args: any = {}) {
      maybeFail('findUnique');
      const rows = getTable(modelName).filter((r) => matchesWhere(modelName, r, scopeWhere(args.where)));
      const hit = rows[0] || null;
      return hit ? hydrateRow(modelName, hit, args.include, args.select) : null;
    },
    async count(args: any = {}) {
      maybeFail('count');
      return getTable(modelName).filter((r) => matchesWhere(modelName, r, scopeWhere(args.where))).length;
    },
    async aggregate(args: any = {}) {
      maybeFail('aggregate');
      const rows = getTable(modelName).filter((r) => matchesWhere(modelName, r, scopeWhere(args.where)));
      const res: any = { _count: rows.length };
      if (args._sum) {
        res._sum = {};
        for (const f of Object.keys(args._sum)) {
          res._sum[f] = rows.reduce((s, r) => s + Number(r[f] || 0), 0);
        }
      }
      return res;
    },
    async groupBy(args: any = {}) {
      maybeFail('groupBy');
      const rows = getTable(modelName).filter((r) => matchesWhere(modelName, r, scopeWhere(args.where)));
      const byFields: string[] = Array.isArray(args.by) ? args.by : [];
      const groups = new Map<string, any[]>();
      for (const r of rows) {
        const key = JSON.stringify(byFields.map((f) => r[f]));
        const list = groups.get(key) || [];
        list.push(r);
        groups.set(key, list);
      }
      return Array.from(groups.values()).map((grp) => {
        const out: any = {};
        for (const f of byFields) out[f] = grp[0][f];
        if (args._sum) {
          out._sum = {};
          for (const f of Object.keys(args._sum)) {
            out._sum[f] = grp.reduce((s, r) => s + Number(r[f] || 0), 0);
          }
        }
        if (args._count) {
          out._count = grp.length;
        }
        return out;
      });
    },
    async create(args: any) {
      maybeFail('create');
      const data = { ...args.data };
      if (scopedTenantId && TENANT_SCOPED_MODELS.has(modelName) && !data.tenantId) {
        data.tenantId = scopedTenantId;
      }
      const row = createRecord(modelName, data);
      return hydrateRow(modelName, row, args.include, args.select);
    },
    async createMany(args: any) {
      maybeFail('createMany');
      const list = Array.isArray(args.data) ? args.data : [];
      for (const item of list) {
        const data = { ...item };
        if (scopedTenantId && TENANT_SCOPED_MODELS.has(modelName) && !data.tenantId) {
          data.tenantId = scopedTenantId;
        }
        createRecord(modelName, data);
      }
      return { count: list.length };
    },
    async update(args: any) {
      maybeFail('update');
      const table = getTable(modelName);
      const row = table.find((r) => matchesWhere(modelName, r, scopeWhere(args.where)));
      if (!row) {
        const err: any = new Error(`${modelName} not found for update`);
        err.code = 'P2025';
        throw err;
      }
      applyFieldUpdate(row, args.data);
      return hydrateRow(modelName, row, args.include, args.select);
    },
    async updateMany(args: any) {
      maybeFail('updateMany');
      const table = getTable(modelName);
      const targets = table.filter((r) => matchesWhere(modelName, r, scopeWhere(args.where)));
      for (const row of targets) {
        applyFieldUpdate(row, args.data);
      }
      return { count: targets.length };
    },
    async upsert(args: any) {
      maybeFail('upsert');
      const table = getTable(modelName);
      const existing = table.find((r) => matchesWhere(modelName, r, scopeWhere(args.where)));
      if (existing) {
        applyFieldUpdate(existing, args.update);
        return hydrateRow(modelName, existing, args.include, args.select);
      }
      const createData = { ...args.create };
      if (scopedTenantId && TENANT_SCOPED_MODELS.has(modelName) && !createData.tenantId) {
        createData.tenantId = scopedTenantId;
      }
      const created = createRecord(modelName, createData);
      return hydrateRow(modelName, created, args.include, args.select);
    },
    async delete(args: any) {
      maybeFail('delete');
      const table = getTable(modelName);
      const idx = table.findIndex((r) => matchesWhere(modelName, r, scopeWhere(args.where)));
      if (idx === -1) {
        const err: any = new Error(`${modelName} not found for delete`);
        err.code = 'P2025';
        throw err;
      }
      const [removed] = table.splice(idx, 1);
      return removed;
    },
    async deleteMany(args: any = {}) {
      maybeFail('deleteMany');
      const table = getTable(modelName);
      const kept: any[] = [];
      let count = 0;
      for (const row of table) {
        if (matchesWhere(modelName, row, scopeWhere(args.where))) {
          count++;
        } else {
          kept.push(row);
        }
      }
      storeState.data[modelName] = kept;
      return { count };
    },
  };
}

function makePrismaProxy(scopedTenantId?: string): any {
  return new Proxy(
    {},
    {
      get(_target, prop: string) {
        if (prop === '$executeRaw' || prop === '$executeRawUnsafe') {
          return async () => 0;
        }
        if (prop === '$transaction') {
          return async (fnOrPromises: any) => {
            if (typeof fnOrPromises === 'function') {
              const snapshot = cloneDeep(storeState.data);
              try {
                return await fnOrPromises(makePrismaProxy(scopedTenantId));
              } catch (err) {
                // Rollback all in-memory mutations on any transaction error
                storeState.data = snapshot;
                throw err;
              }
            }
            return Promise.all(fnOrPromises);
          };
        }
        if (prop === 'then') return undefined;
        return buildDelegate(prop, scopedTenantId);
      },
    }
  );
}

class MockTenantViolationError extends Error {
  constructor(message = 'Cross-tenant access denied') {
    super(message);
    this.name = 'TenantViolationError';
  }
}

  return { storeState, makePrismaProxy, MockTenantViolationError };
});

vi.mock('@enterprise-hms/database', () => {
  const rootPrisma = makePrismaProxy(undefined);
  return {
    prisma: rootPrisma,
    TenantViolationError: MockTenantViolationError,
    createTenantClient: (tenantId: string) => makePrismaProxy(tenantId),
  };
});

import { roundMoney, calculateLineTotal, computeBillTotals } from '../apps/api/src/utils/money';
import {
  evaluateBillsClearance,
  getAdmissionBillingClearance,
} from '../apps/api/src/services/billingClearanceService';
import { chargeCaptureService } from '../apps/api/src/services/chargeCaptureService';
import { authService } from '../apps/api/src/services/authService';
import { entitlementService } from '../apps/api/src/services/entitlementService';
import { errorHandler } from '../apps/api/src/middleware/errorHandler';
import laboratoryRouter from '../apps/api/src/routes/laboratory';
import radiologyRouter from '../apps/api/src/routes/radiology';
import pharmacyRouter from '../apps/api/src/routes/pharmacy';
import inventoryRouter from '../apps/api/src/routes/inventory';
import procurementRouter from '../apps/api/src/routes/procurement';
import billingRouter from '../apps/api/src/routes/billing';
import financeRouter from '../apps/api/src/routes/finance';
import insuranceRouter from '../apps/api/src/routes/insurance';
import analyticsRouter from '../apps/api/src/routes/analytics';
import { ALL_PERMISSION_KEYS } from '../apps/api/src/utils/standardRoles';
import { resolvePresetModules } from '@enterprise-hms/modules';

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/laboratory', laboratoryRouter);
  app.use('/api/v1/radiology', radiologyRouter);
  app.use('/api/v1/pharmacy', pharmacyRouter);
  app.use('/api/v1/inventory', inventoryRouter);
  app.use('/api/v1/procurement', procurementRouter);
  app.use('/api/v1/billing', billingRouter);
  app.use('/api/v1/finance', financeRouter);
  app.use('/api/v1/insurance', insuranceRouter);
  app.use('/api/v1/analytics', analyticsRouter);
  app.use(errorHandler);
  return app;
}

const TENANT_A = 'tenant-a-id';
const TENANT_B = 'tenant-b-id';
const HOSP_A = 'hosp-a-id';
const HOSP_B = 'hosp-b-id';
const BRANCH_A = 'branch-a-id';
const BRANCH_B = 'branch-b-id';
const USER_A = 'user-a-id';
const USER_B = 'user-b-id';
const PATIENT_A = 'patient-a-id';
const PATIENT_B = 'patient-b-id';
const DOCTOR_A = 'doctor-a-id';
const ENCOUNTER_A = 'enc-a-id';
const ADMISSION_A = 'adm-a-id';
const LOC_PHARM_A = 'loc-pharm-a';
const LOC_MAIN_A = 'loc-main-a';

function mintToken(
  tenantId: string,
  userId: string,
  permissions: string[] = [...ALL_PERMISSION_KEYS],
  extra: Record<string, any> = {}
) {
  return authService.generateAccessToken({
    userId,
    tenantId,
    hospitalId: tenantId === TENANT_A ? HOSP_A : HOSP_B,
    branchId: tenantId === TENANT_A ? BRANCH_A : BRANCH_B,
    email: `${userId}@hms.local`,
    roles: ['HOSPITAL_ADMIN'],
    permissions,
    ...extra,
  } as any);
}

function seedFixtures() {
  const futureDate = new Date(Date.now() + 180 * 24 * 60 * 60 * 1000);
  const allModules = resolvePresetModules('full-enterprise').enabled;

  storeState.failNextOp = null;
  storeState.data = {
    tenant: [
      { id: TENANT_A, code: 'HOSP_A', name: 'Apollo Dev B', status: 'ACTIVE', isActive: true },
      { id: TENANT_B, code: 'HOSP_B', name: 'Fortis Other', status: 'ACTIVE', isActive: true },
    ],
    hospital: [
      { id: HOSP_A, tenantId: TENANT_A, name: 'Apollo Main', code: 'APL', isActive: true },
      { id: HOSP_B, tenantId: TENANT_B, name: 'Fortis Main', code: 'FRT', isActive: true },
    ],
    branch: [
      { id: BRANCH_A, tenantId: TENANT_A, hospitalId: HOSP_A, name: 'Main Branch', code: 'BR-A', isActive: true },
      { id: BRANCH_B, tenantId: TENANT_B, hospitalId: HOSP_B, name: 'Other Branch', code: 'BR-B', isActive: true },
    ],
    department: [
      { id: 'dept-a', tenantId: TENANT_A, hospitalId: HOSP_A, name: 'General Medicine', code: 'GEN' },
    ],
    user: [
      { id: USER_A, tenantId: TENANT_A, email: 'admin@a.hms', firstName: 'Dev', lastName: 'Operator', isActive: true },
      { id: 'user-rad-verifier', tenantId: TENANT_A, email: 'rad-verifier@a.hms', firstName: 'Rad', lastName: 'Verifier', isActive: true },
      { id: USER_B, tenantId: TENANT_B, email: 'admin@b.hms', firstName: 'Other', lastName: 'User', isActive: true },
    ],
    staff: [
      { id: 'staff-a', tenantId: TENANT_A, userId: USER_A, branchId: BRANCH_A, employeeCode: 'EMP01' },
      { id: 'staff-b', tenantId: TENANT_B, userId: USER_B, branchId: BRANCH_B, employeeCode: 'EMP02' },
    ],
    doctor: [
      { id: DOCTOR_A, tenantId: TENANT_A, userId: USER_A, branchId: BRANCH_A, specialization: 'Internal Medicine', registrationNo: 'MCI-101', isActive: true },
    ],
    patient: [
      {
        id: PATIENT_A,
        tenantId: TENANT_A,
        hospitalId: HOSP_A,
        mrn: 'MRN-A001',
        firstName: 'Aarav',
        lastName: 'Sharma',
        gender: 'MALE',
        dateOfBirth: new Date('1990-05-10'),
        phone: '9990001111',
      },
      {
        id: PATIENT_B,
        tenantId: TENANT_B,
        hospitalId: HOSP_B,
        mrn: 'MRN-B001',
        firstName: 'Meera',
        lastName: 'Nair',
        gender: 'FEMALE',
        dateOfBirth: new Date('1992-07-15'),
        phone: '9990002222',
      },
    ],
    encounter: [
      {
        id: ENCOUNTER_A,
        tenantId: TENANT_A,
        hospitalId: HOSP_A,
        branchId: BRANCH_A,
        patientId: PATIENT_A,
        type: 'IPD',
        status: 'ACTIVE',
      },
    ],
    admission: [
      {
        id: ADMISSION_A,
        tenantId: TENANT_A,
        hospitalId: HOSP_A,
        branchId: BRANCH_A,
        patientId: PATIENT_A,
        encounterId: ENCOUNTER_A,
        admissionNumber: 'ADM-2026-001',
        status: 'ADMITTED',
      },
    ],
    systemConfiguration: [
      { id: 'cfg-a', tenantId: TENANT_A, configKey: 'enabled_modules', configValue: allModules },
      { id: 'cfg-b', tenantId: TENANT_B, configKey: 'enabled_modules', configValue: allModules },
    ],
    tenantEntitlement: [],
    systemSetting: [],
    hospitalSetting: [],
    diagnosticCategory: [
      { id: 'cat-lab-a', tenantId: TENANT_A, name: 'Biochemistry', code: 'BIOCHEM' },
    ],
    diagnosticService: [
      {
        id: 'svc-cbc-a',
        tenantId: TENANT_A,
        categoryId: 'cat-lab-a',
        code: 'LAB-CBC',
        name: 'Complete Blood Count',
        price: 450,
        status: 'ACTIVE',
      },
    ],
    productCategory: [
      { id: 'pcat-a', tenantId: TENANT_A, name: 'Antibiotics', code: 'ABX' },
    ],
    unit: [
      { id: 'unit-a', tenantId: TENANT_A, name: 'Tablet', code: 'TAB' },
    ],
    product: [
      {
        id: 'prod-amox-a',
        tenantId: TENANT_A,
        name: 'Amoxicillin 500mg',
        code: 'MED-AMOX-500',
        categoryId: 'pcat-a',
        unitId: 'unit-a',
        reorderLevel: 10,
        taxRate: 5,
        requiresPrescription: true,
        isActive: true,
      },
    ],
    inventoryLocation: [
      { id: LOC_MAIN_A, tenantId: TENANT_A, hospitalId: HOSP_A, name: 'Central Store', type: 'MAIN_STORE', isActive: true },
      { id: LOC_PHARM_A, tenantId: TENANT_A, hospitalId: HOSP_A, name: 'Main Pharmacy', type: 'PHARMACY', isActive: true },
    ],
    inventoryBatch: [
      {
        id: 'batch-amox-a1',
        tenantId: TENANT_A,
        productId: 'prod-amox-a',
        locationId: LOC_PHARM_A,
        batchNumber: 'AMX-2026-01',
        expiryDate: futureDate,
        purchaseRate: 8,
        mrp: 15,
        sellingRate: 12,
        availableQty: 5,
        status: 'ACTIVE',
      },
    ],
    prescription: [
      {
        id: 'rx-a1',
        tenantId: TENANT_A,
        hospitalId: HOSP_A,
        patientId: PATIENT_A,
        doctorId: DOCTOR_A,
        encounterId: ENCOUNTER_A,
        prescriptionNumber: 'RX-2026-001',
        status: 'ACTIVE',
      },
    ],
    prescriptionItem: [
      {
        id: 'rxi-a1',
        tenantId: TENANT_A,
        prescriptionId: 'rx-a1',
        medicationName: 'Amoxicillin 500mg',
        dosage: '500mg',
        frequency: 'TID',
        duration: '5 days',
        quantity: 3,
      },
    ],
    chargeMaster: [],
    bill: [],
    billItem: [],
    payment: [],
    refund: [],
    auditLog: [],
    chartOfAccount: [],
    journal: [],
    journalLine: [],
    insuranceProvider: [],
    tpa: [],
    patientInsurance: [],
    claim: [],
    claimSettlement: [],
    supplier: [],
    purchaseRequest: [],
    purchaseRequestItem: [],
    purchaseOrder: [],
    purchaseOrderItem: [],
    goodsReceipt: [],
    goodsReceiptItem: [],
    investigationOrder: [],
    investigationOrderItem: [],
    labSample: [],
    labResult: [],
    criticalResult: [],
    criticalResultAcknowledgment: [],
    radiologyStudy: [],
    radiologyReport: [],
    radiologyImage: [],
    pharmacyDispensing: [],
    pharmacyDispensingItem: [],
    inventoryLedger: [],
    patientAllergy: [],
    patientAlert: [],
  };
}

describe('Developer B — Operational, Financial, Inventory & Reporting Workflows', () => {
  let app: express.Express;
  let tokenA: string;
  let tokenB: string;

  beforeEach(() => {
    seedFixtures();
    entitlementService.invalidateCache();
    app = createTestApp();
    tokenA = mintToken(TENANT_A, USER_A);
    tokenB = mintToken(TENANT_B, USER_B);
  });

  // =========================================================================
  // 1. PURE UNIT TESTS: MONEY, CLEARANCE & CHARGE CAPTURE
  // =========================================================================
  describe('1. Financial Math, Discharge Clearance & Charge Capture Services', () => {
    it('rounds monetary values accurately and avoids IEEE-754 drift', () => {
      expect(roundMoney(0.1 + 0.2)).toBe(0.3);
      expect(roundMoney(100.005)).toBe(100.01);
      expect(calculateLineTotal(3, 33.335, 10, 4.995)).toBe(95.01);

      const totals = computeBillTotals(
        [
          { quantity: 2, unitPrice: 120.125, discountAmount: 10.05, taxAmount: 12.115 },
          { quantity: 1, unitPrice: 55.4, discountAmount: 0, taxAmount: 2.77 },
        ],
        100,
        50
      );
      expect(totals.subTotal).toBe(295.65);
      expect(totals.totalDiscount).toBe(10.05);
      expect(totals.totalTax).toBe(14.89);
      expect(totals.grossTotal).toBe(300.49);
      expect(totals.outstandingAmount).toBe(200.49);
      expect(totals.patientPayable).toBe(150.49);
    });

    it('blocks IPD discharge when encounter has DRAFT, INVOICED, or PARTIALLY_PAID bills and clears once PAID/CANCELLED', async () => {
      storeState.data.bill.push(
        {
          id: 'bill-unpaid-1',
          tenantId: TENANT_A,
          hospitalId: HOSP_A,
          branchId: BRANCH_A,
          patientId: PATIENT_A,
          encounterId: ENCOUNTER_A,
          billNumber: 'INV-001',
          billType: 'IPD',
          status: 'INVOICED',
          grossTotal: 1500,
          paidAmount: 500,
          outstandingAmount: 1000,
        },
        {
          id: 'bill-cancelled-1',
          tenantId: TENANT_A,
          hospitalId: HOSP_A,
          branchId: BRANCH_A,
          patientId: PATIENT_A,
          encounterId: ENCOUNTER_A,
          billNumber: 'INV-002',
          billType: 'OPD',
          status: 'CANCELLED',
          grossTotal: 900,
          paidAmount: 0,
          outstandingAmount: 900,
        }
      );

      const tenantPrisma = makePrismaProxy(TENANT_A);
      const blocked = await getAdmissionBillingClearance(tenantPrisma, TENANT_A, ADMISSION_A);
      expect(blocked.cleared).toBe(false);
      expect(blocked.outstandingAmount).toBe(1000);
      expect(blocked.outstandingBills).toHaveLength(1);

      // Mark bill as PAID and verify clearance passes
      storeState.data.bill[0].paidAmount = 1500;
      storeState.data.bill[0].outstandingAmount = 0;
      storeState.data.bill[0].status = 'PAID';

      const cleared = await getAdmissionBillingClearance(tenantPrisma, TENANT_A, ADMISSION_A);
      expect(cleared.cleared).toBe(true);
      expect(cleared.outstandingAmount).toBe(0);
      expect(cleared.outstandingBills).toHaveLength(0);

      // Cross-tenant lookup must throw NotFound
      await expect(
        getAdmissionBillingClearance(makePrismaProxy(TENANT_B), TENANT_B, ADMISSION_A)
      ).rejects.toThrow('Admission not found');

      // Direct evaluator ignores PAID/CANCELLED and catches DRAFT
      const draftCheck = evaluateBillsClearance([
        { id: 'd1', billNumber: 'D-1', billType: 'IPD', status: 'DRAFT', grossTotal: 250, paidAmount: 0 },
      ]);
      expect(draftCheck.cleared).toBe(false);
      expect(draftCheck.outstandingAmount).toBe(250);
    });

    it('enforces idempotency by sourceModule + sourceReferenceId in chargeCaptureService', async () => {
      const tenantPrisma = makePrismaProxy(TENANT_A);
      const first = await chargeCaptureService.postCharge(
        {
          tenantId: TENANT_A,
          hospitalId: HOSP_A,
          branchId: BRANCH_A,
          patientId: PATIENT_A,
          encounterId: ENCOUNTER_A,
          chargeCode: 'LAB-CBC',
          description: 'Complete Blood Count',
          quantity: 1,
          unitPrice: 450,
          sourceModule: 'LAB',
          sourceReferenceId: 'order-item-xyz',
          createdById: USER_A,
        },
        tenantPrisma
      );

      const second = await chargeCaptureService.postCharge(
        {
          tenantId: TENANT_A,
          hospitalId: HOSP_A,
          branchId: BRANCH_A,
          patientId: PATIENT_A,
          encounterId: ENCOUNTER_A,
          chargeCode: 'LAB-CBC',
          description: 'Complete Blood Count',
          quantity: 1,
          unitPrice: 450,
          sourceModule: 'LAB',
          sourceReferenceId: 'order-item-xyz',
          createdById: USER_A,
        },
        tenantPrisma
      );

      expect(first.billId).toBe(second.billId);
      expect(second.amount).toBe(450);
      expect(second.deduplicated).toBe(true);
      expect(storeState.data.billItem).toHaveLength(1);
    });
  });

  // =========================================================================
  // 2. SECURITY: UNAUTHORIZED, MISSING PERMISSION & CROSS-TENANT ISOLATION
  // =========================================================================
  describe('2. Authentication, RBAC Permissions & Tenant/Branch Isolation', () => {
    it('rejects unauthenticated requests with 401 and missing permission with 403', async () => {
      const unauth = await request(app).get('/api/v1/billing/bills');
      expect(unauth.status).toBe(401);

      const limitedToken = mintToken(TENANT_A, USER_A, ['laboratory.worklist.read']);
      const forbidden = await request(app)
        .post('/api/v1/laboratory/orders')
        .set('Authorization', `Bearer ${limitedToken}`)
        .send({ patientId: PATIENT_A, tests: [{ testName: 'CBC' }] });
      expect(forbidden.status).toBe(403);
    });

    it('rejects cross-branch access when staff is restricted to Branch A', async () => {
      storeState.data.branch.push({
        id: 'branch-a2',
        tenantId: TENANT_A,
        hospitalId: HOSP_A,
        name: 'Branch A2',
        code: 'BR-A2',
        isActive: true,
      });

      const res = await request(app)
        .get('/api/v1/billing/bills')
        .set('Authorization', `Bearer ${tokenA}`)
        .set('x-branch-id', 'branch-a2');
      expect(res.status).toBe(403);
    });

    it('blocks Tenant B from reading or acting on Tenant A patient resources', async () => {
      const res = await request(app)
        .post('/api/v1/laboratory/orders')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({
          patientId: PATIENT_A,
          tests: [{ testName: 'CBC', price: 450 }],
        });
      expect([403, 404]).toContain(res.status);
      expect(storeState.data.investigationOrder).toHaveLength(0);
    });
  });

  // =========================================================================
  // 3. P0: LABORATORY ORDER -> SAMPLE -> RESULTS -> CRITICAL ALERT -> VALIDATE
  // =========================================================================
  describe('3. Laboratory Workflow, Critical Alerts & Rollback', () => {
    it('completes order -> collect -> critical result -> acknowledge -> validate -> public report', async () => {
      // Create order (price resolved from catalog service LAB-CBC -> 450 & billed automatically)
      const orderRes = await request(app)
        .post('/api/v1/laboratory/orders')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          patientId: PATIENT_A,
          encounterId: ENCOUNTER_A,
          doctorId: DOCTOR_A,
          priority: 'STAT',
          tests: [{ testCode: 'LAB-CBC', testName: 'Complete Blood Count' }],
        });
      expect(orderRes.status).toBe(201);
      const orderItemId = orderRes.body.data.items[0].id;
      expect(storeState.data.bill).toHaveLength(1);
      expect(storeState.data.bill[0].grossTotal).toBe(450);

      // Invalid transition: validation before collection does not exist; duplicate collection blocked after collect
      const collectRes = await request(app)
        .post('/api/v1/laboratory/samples/collect')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ orderItemId, specimenType: 'EDTA Whole Blood' });
      expect(collectRes.status).toBe(201);
      const sampleDbId = collectRes.body.data.id;
      const sampleBarcode = collectRes.body.data.sampleId;

      // Duplicate sample collection rejected
      const dupCollect = await request(app)
        .post('/api/v1/laboratory/samples/collect')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ orderItemId });
      expect([400, 409]).toContain(dupCollect.status);

      // Invalid state transition: validate before results entered
      const earlyValidate = await request(app)
        .post(`/api/v1/laboratory/samples/${sampleDbId}/validate`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({});
      expect(earlyValidate.status).toBe(400);

      // Public report without token must be rejected (401)
      const noTokenPublic = await request(app).get(`/api/v1/laboratory/report/public/${sampleBarcode}`);
      expect(noTokenPublic.status).toBe(401);

      // Enter results with critical value
      const resultRes = await request(app)
        .post(`/api/v1/laboratory/samples/${sampleDbId}/results`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          results: [
            {
              parameterName: 'Hemoglobin',
              value: '5.8',
              numericValue: 5.8,
              unit: 'g/dL',
              referenceRange: '13.5-17.5',
              flag: 'CRITICAL_LOW',
              isCritical: true,
              criticalMessage: 'Severe anemia < 6.0 g/dL',
            },
          ],
        });
      expect(resultRes.status).toBe(201);
      expect(resultRes.body.data.criticalTriggered).toBe(true);

      // Verify tenant isolation on DB-persisted critical results
      const alertsA = await request(app)
        .get('/api/v1/laboratory/critical-results')
        .set('Authorization', `Bearer ${tokenA}`);
      expect(alertsA.status).toBe(200);
      expect(alertsA.body.data).toHaveLength(1);
      const alertId = alertsA.body.data[0].id;

      const alertsB = await request(app)
        .get('/api/v1/laboratory/critical-results')
        .set('Authorization', `Bearer ${tokenB}`);
      expect(alertsB.status).toBe(200);
      expect(alertsB.body.data).toHaveLength(0);

      // Acknowledge critical result
      const ackRes = await request(app)
        .post(`/api/v1/laboratory/critical-results/${alertId}/acknowledge`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ method: 'PHONE', actionTaken: 'Physician notified immediately' });
      expect(ackRes.status).toBe(200);
      expect(ackRes.body.data.status).toBe('ACKNOWLEDGED');

      // Validate sample -> VERIFIED
      const validateRes = await request(app)
        .post(`/api/v1/laboratory/samples/${sampleDbId}/validate`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({});
      expect(validateRes.status).toBe(200);
      expect(validateRes.body.data.status).toBe('VERIFIED');

      // Public report now ready with signed token
      const reportToken = validateRes.body.data.publicReportToken;
      expect(reportToken).toBeTruthy();
      const postPublic = await request(app).get(
        `/api/v1/laboratory/report/public/${sampleBarcode}?token=${encodeURIComponent(reportToken)}`
      );
      expect(postPublic.status).toBe(200);
      expect(postPublic.body.data.ready).toBe(true);
      expect(postPublic.body.data.results[0].value).toBe('5.8');
      expect(postPublic.body.data.patient.dateOfBirth).toBeUndefined();
    });

    it('rolls back sample validation transaction when downstream update fails', async () => {
      const orderRes = await request(app)
        .post('/api/v1/laboratory/orders')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ patientId: PATIENT_A, tests: [{ testName: 'Glucose', price: 200 }] });
      const orderItemId = orderRes.body.data.items[0].id;

      const collectRes = await request(app)
        .post('/api/v1/laboratory/samples/collect')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ orderItemId });
      const sampleDbId = collectRes.body.data.id;

      await request(app)
        .post(`/api/v1/laboratory/samples/${sampleDbId}/results`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ results: [{ parameter: 'FBS', value: '98', unit: 'mg/dL' }] });

      storeState.failNextOp = { model: 'investigationOrderItem', op: 'update', message: 'DB failure' };
      const failedValidate = await request(app)
        .post(`/api/v1/laboratory/samples/${sampleDbId}/validate`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({});
      expect(failedValidate.status).toBe(500);

      // Verify rollback kept sample status TESTED instead of VERIFIED
      const sample = storeState.data.labSample.find((s) => s.id === sampleDbId);
      expect(sample.status).toBe('TESTED');
    });
  });

  // =========================================================================
  // 4. P0: RADIOLOGY ORDER -> SCHEDULE -> PERFORM -> REPORT -> VERIFY
  // =========================================================================
  describe('4. Radiology Imaging Workflow & Guards', () => {
    it('executes order -> schedule -> perform -> report -> verify and blocks verify without report', async () => {
      const orderRes = await request(app)
        .post('/api/v1/radiology/orders')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          patientId: PATIENT_A,
          encounterId: ENCOUNTER_A,
          modality: 'CT',
          bodyPart: 'Brain',
          priority: 'URGENT',
          clinicalIndication: 'Headache evaluation',
          price: 2500,
        });
      expect(orderRes.status).toBe(201);
      const studyId = orderRes.body.data.studies[0].id;
      expect(storeState.data.bill[0].grossTotal).toBe(2500);

      const schedRes = await request(app)
        .patch(`/api/v1/radiology/studies/${studyId}/schedule`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ scheduledTime: new Date(Date.now() + 3600000).toISOString() });
      expect(schedRes.status).toBe(200);
      expect(schedRes.body.data.status).toBe('SCHEDULED');

      const perfRes = await request(app)
        .post(`/api/v1/radiology/studies/${studyId}/perform`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({});
      expect(perfRes.status).toBe(200);
      expect(perfRes.body.data.status).toBe('IN_PROGRESS');

      // Guard: cannot verify before a RadiologyReport exists
      const radToken = mintToken(TENANT_A, USER_A, [...ALL_PERMISSION_KEYS], { roles: ['Hospital Admin'] });
      const radVerifierToken = mintToken(TENANT_A, 'user-rad-verifier', [...ALL_PERMISSION_KEYS], { roles: ['Hospital Admin'] });
      const blockedVerify = await request(app)
        .post(`/api/v1/radiology/studies/${studyId}/verify`)
        .set('Authorization', `Bearer ${radToken}`)
        .send({});
      expect(blockedVerify.status).toBe(400);

      storeState.data.radiologyImage.push({
        id: 'rad-img-1',
        tenantId: TENANT_A,
        studyId,
        fileKey: 'rad/test-scan.png',
        fileName: 'test-scan.png',
        mimeType: 'image/png',
        fileSize: 128,
        uploadedById: USER_A,
        createdAt: new Date(),
      });

      const reportRes = await request(app)
        .post(`/api/v1/radiology/studies/${studyId}/report`)
        .set('Authorization', `Bearer ${radToken}`)
        .send({
          findings: 'No acute intracranial hemorrhage.',
          impression: 'Normal non-contrast CT head.',
        });
      expect([200, 201]).toContain(reportRes.status);

      const verifyRes = await request(app)
        .post(`/api/v1/radiology/studies/${studyId}/verify`)
        .set('Authorization', `Bearer ${radVerifierToken}`)
        .send({});
      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.data.status).toBe('VERIFIED');
      expect(verifyRes.body.data.report.status).toBe('VERIFIED');

      // Re-performing a VERIFIED study must fail
      const rePerform = await request(app)
        .post(`/api/v1/radiology/studies/${studyId}/perform`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({});
      expect(rePerform.status).toBe(400);
    });
  });

  // =========================================================================
  // 5. P0: PHARMACY DISPENSE, CONCURRENCY, IDEMPOTENCY, ROLLBACK & RETURNS
  // =========================================================================
  describe('5. Pharmacy Dispensing, Stock Concurrency, Idempotency & Returns', () => {
    it('loads prescription by medicationName, dispenses stock, blocks duplicate Rx, handles idempotency & returns', async () => {
      const rxRes = await request(app)
        .get('/api/v1/pharmacy/prescriptions/rx-a1')
        .set('Authorization', `Bearer ${tokenA}`);
      expect(rxRes.status).toBe(200);
      expect(rxRes.body.data.items[0].fefoBatches).toHaveLength(1);

      const dispenseRes = await request(app)
        .post('/api/v1/pharmacy/dispense')
        .set('Authorization', `Bearer ${tokenA}`)
        .set('Idempotency-Key', 'disp-key-1')
        .send({
          prescriptionId: 'rx-a1',
          patientId: PATIENT_A,
          locationId: LOC_PHARM_A,
          items: [{ productId: 'prod-amox-a', batchId: 'batch-amox-a1', quantity: 3, unitPrice: 12 }],
        });
      expect(dispenseRes.status).toBe(201);
      expect(storeState.data.inventoryBatch[0].availableQty).toBe(2);
      expect(['PHARMACY', 'IPD']).toContain(storeState.data.bill[0].billType);
      expect(storeState.data.bill[0].grossTotal).toBe(36);

      const dispensingId = dispenseRes.body.data.dispensingId;
      expect(dispensingId).toBeTruthy();

      // Idempotency replay does not deduct again
      const replayRes = await request(app)
        .post('/api/v1/pharmacy/dispense')
        .set('Authorization', `Bearer ${tokenA}`)
        .set('Idempotency-Key', 'disp-key-1')
        .send({
          prescriptionId: 'rx-a1',
          patientId: PATIENT_A,
          locationId: LOC_PHARM_A,
          items: [{ productId: 'prod-amox-a', batchId: 'batch-amox-a1', quantity: 3 }],
        });
      expect(replayRes.status).toBe(200);
      expect(String(replayRes.body.message).toLowerCase()).toContain('idempotent replay');
      expect(storeState.data.inventoryBatch[0].availableQty).toBe(2);

      // Duplicate dispense of already DISPENSED prescription rejected
      const dupRx = await request(app)
        .post('/api/v1/pharmacy/dispense')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          prescriptionId: 'rx-a1',
          patientId: PATIENT_A,
          locationId: LOC_PHARM_A,
          items: [{ productId: 'prod-amox-a', batchId: 'batch-amox-a1', quantity: 1 }],
        });
      expect([400, 409]).toContain(dupRx.status);

      // Return 2 of 3 units -> stock goes 2 -> 4, dispensing status PARTIALLY_RETURNED
      const returnRes = await request(app)
        .post('/api/v1/pharmacy/returns')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          dispensingId,
          items: [{ productId: 'prod-amox-a', batchId: 'batch-amox-a1', quantity: 2, reason: 'Excess quantity' }],
        });
      expect(returnRes.status).toBe(200);
      expect(storeState.data.inventoryBatch[0].availableQty).toBe(4);
      expect(storeState.data.pharmacyDispensing[0].status).toBe('PARTIAL');

      // Returning 2 more (exceeding remaining 1 unit) must be rejected
      const overReturn = await request(app)
        .post('/api/v1/pharmacy/returns')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          dispensingId,
          items: [{ productId: 'prod-amox-a', batchId: 'batch-amox-a1', quantity: 2, reason: 'Invalid over-return' }],
        });
      expect(overReturn.status).toBe(400);
      expect(storeState.data.inventoryBatch[0].availableQty).toBe(4);
    });

    it('prevents negative stock under concurrent POS dispenses and rolls back on ledger error', async () => {
      // Available qty is 5; launch two concurrent 4-unit POS requests -> only 1 can succeed
      const req1 = request(app)
        .post('/api/v1/pharmacy/pos')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          locationId: LOC_PHARM_A,
          customerName: 'Walk-in 1',
          items: [{ productId: 'prod-amox-a', batchId: 'batch-amox-a1', quantity: 4 }],
          paymentMethod: 'CASH',
        });
      const req2 = request(app)
        .post('/api/v1/pharmacy/pos')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          locationId: LOC_PHARM_A,
          customerName: 'Walk-in 2',
          items: [{ productId: 'prod-amox-a', batchId: 'batch-amox-a1', quantity: 4 }],
          paymentMethod: 'UPI',
        });

      const [r1, r2] = await Promise.all([req1, req2]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      expect(statuses[0]).toBe(201);
      expect([400, 409]).toContain(statuses[1]);
      expect(storeState.data.inventoryBatch[0].availableQty).toBe(1);

      // Inject failure during ledger creation -> atomic stock decrement rolls back cleanly
      storeState.failNextOp = { model: 'inventoryLedger', op: 'create', message: 'Ledger write error' };
      const failedPos = await request(app)
        .post('/api/v1/pharmacy/pos')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          locationId: LOC_PHARM_A,
          customerName: 'Walk-in Rollback',
          items: [{ productId: 'prod-amox-a', batchId: 'batch-amox-a1', quantity: 1 }],
          paymentMethod: 'CASH',
        });
      expect(failedPos.status).toBe(500);
      expect(storeState.data.inventoryBatch[0].availableQty).toBe(1);
    });
  });

  // =========================================================================
  // 6. P0 & P1: INVENTORY BATCHES, EXPIRY, TRANSFERS & PROCUREMENT GRN
  // =========================================================================
  describe('6. Inventory Batch Tracking, Inter-Location Transfers & Procurement GRN', () => {
    it('blocks expired batch receipt, enforces atomic transfer, and fulfills PO via partial + final GRN', async () => {
      // Reject expired batch
      const expiredRes = await request(app)
        .post('/api/v1/inventory/batches')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          productId: 'prod-amox-a',
          locationId: LOC_MAIN_A,
          batchNumber: 'OLD-EXP-01',
          expiryDate: '2020-01-01',
          quantity: 10,
          purchaseRate: 5,
          mrp: 10,
          sellingRate: 8,
        });
      expect(expiredRes.status).toBe(400);

      // Reject negative adjustment exceeding available stock
      const overAdjust = await request(app)
        .post('/api/v1/inventory/adjustments')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          productId: 'prod-amox-a',
          batchId: 'batch-amox-a1',
          locationId: LOC_PHARM_A,
          quantity: -20,
          reason: 'Shrinkage',
        });
      expect([400, 409]).toContain(overAdjust.status);

      // Supplier + PR + Approve + PO + GRN
      const supRes = await request(app)
        .post('/api/v1/procurement/suppliers')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ name: 'MedCore Pharma', code: 'SUP-MEDCORE', phone: '9876543210' });
      expect(supRes.status).toBe(201);
      const supplierId = supRes.body.data.id;

      const patchSup = await request(app)
        .patch(`/api/v1/procurement/suppliers/${supplierId}`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ contactName: 'Ramesh Rao' });
      expect(patchSup.status).toBe(200);
      expect(patchSup.body.data.contactName).toBe('Ramesh Rao');

      const prRes = await request(app)
        .post('/api/v1/procurement/requests')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          priority: 'HIGH',
          items: [{ productId: 'prod-amox-a', quantity: 20 }],
        });
      expect(prRes.status).toBe(201);
      const requestId = prRes.body.data.id;

      // Reject PO created from unapproved PR
      const blockedPo = await request(app)
        .post('/api/v1/procurement/orders')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          supplierId,
          requestId,
          items: [{ productId: 'prod-amox-a', quantity: 20, unitPrice: 7 }],
        });
      expect(blockedPo.status).toBe(400);

      const appPr = await request(app)
        .patch(`/api/v1/procurement/requests/${requestId}/approve`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ approved: true });
      expect(appPr.status).toBe(200);
      expect(appPr.body.data.status).toBe('APPROVED');

      const poRes = await request(app)
        .post('/api/v1/procurement/orders')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          supplierId,
          requestId,
          items: [{ productId: 'prod-amox-a', quantity: 20, unitPrice: 7 }],
        });
      expect(poRes.status).toBe(201);
      const poId = poRes.body.data.id;

      const futureExp = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);

      // Partial GRN (12 of 20 units) into Central Store
      const grn1 = await request(app)
        .post('/api/v1/procurement/goods-receipts')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          supplierId,
          purchaseOrderId: poId,
          destinationLocationId: LOC_MAIN_A,
          invoiceNumber: 'INV-SUP-101',
          items: [
            {
              productId: 'prod-amox-a',
              batchNumber: 'AMX-2026-02',
              expiryDate: futureExp,
              quantity: 12,
              purchaseRate: 7,
              mrp: 15,
              sellingRate: 12,
            },
          ],
        });
      expect(grn1.status).toBe(201);
      expect(storeState.data.purchaseOrder.find((p) => p.id === poId).status).toBe('PARTIAL');

      // Cannot cancel a PARTIAL PO with goods received
      const cancelBlocked = await request(app)
        .post(`/api/v1/procurement/orders/${poId}/cancel`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ reason: 'Changed mind' });
      expect(cancelBlocked.status).toBe(400);

      // Final GRN (8 remaining units)
      const grn2 = await request(app)
        .post('/api/v1/procurement/goods-receipts')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          supplierId,
          purchaseOrderId: poId,
          destinationLocationId: LOC_MAIN_A,
          invoiceNumber: 'INV-SUP-102',
          items: [
            {
              productId: 'prod-amox-a',
              batchNumber: 'AMX-2026-02',
              expiryDate: futureExp,
              quantity: 8,
              purchaseRate: 7,
              mrp: 15,
              sellingRate: 12,
            },
          ],
        });
      expect(grn2.status).toBe(201);
      expect(storeState.data.purchaseOrder.find((p) => p.id === poId).status).toBe('COMPLETED');

      const mainBatch = storeState.data.inventoryBatch.find(
        (b) => b.locationId === LOC_MAIN_A && b.batchNumber === 'AMX-2026-02'
      );
      expect(mainBatch.availableQty).toBe(20);

      // Transfer 6 units from Central Store -> Main Pharmacy
      const transferRes = await request(app)
        .post('/api/v1/inventory/transfers')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          productId: 'prod-amox-a',
          batchId: mainBatch.id,
          fromLocationId: LOC_MAIN_A,
          toLocationId: LOC_PHARM_A,
          quantity: 6,
          notes: 'Replenish pharmacy counter',
        });
      expect(transferRes.status).toBe(201);
      expect(
        storeState.data.inventoryBatch.find((b) => b.id === mainBatch.id).availableQty
      ).toBe(14);
      const destBatch = storeState.data.inventoryBatch.find(
        (b) => b.locationId === LOC_PHARM_A && b.batchNumber === 'AMX-2026-02'
      );
      expect(destBatch.availableQty).toBe(6);
    });
  });

  // =========================================================================
  // 7. P0 & P1: BILLING LIFECYCLE, REFUNDS, ADVANCES, FINANCE, INSURANCE & REPORTS
  // =========================================================================
  describe('7. Billing, Advances, Refunds, Cashier Shift, GL, Insurance & Reports', () => {
    it('completes invoice -> payment -> refund/over-refund guard -> advance deposit/apply -> clearance', async () => {
      // Open cashier shift
      const openShift = await request(app)
        .post('/api/v1/billing/cashier/shifts/open')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ openingBalance: 1000 });
      expect([200, 201]).toContain(openShift.status);

      // Collect Patient Advance 500
      const advRes = await request(app)
        .post('/api/v1/billing/advances')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ patientId: PATIENT_A, amount: 500, paymentMethod: 'UPI', transactionRef: 'ADV-UPI-1' });
      expect(advRes.status).toBe(201);

      // Create bill (1200) -> finalize -> check clearance blocked -> apply advance (500) -> pay remaining (700)
      const billRes = await request(app)
        .post('/api/v1/billing/bills')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          patientId: PATIENT_A,
          encounterId: ENCOUNTER_A,
          billType: 'IPD',
          items: [{ serviceName: 'ICU Room Stay (2 Days)', quantity: 2, unitPrice: 600 }],
        });
      expect(billRes.status).toBe(201);
      const billId = billRes.body.data.id;

      const finRes = await request(app)
        .post(`/api/v1/billing/bills/${billId}/finalize`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({});
      expect(finRes.status).toBe(200);
      expect(finRes.body.data.status).toBe('INVOICED');

      const clrBefore = await request(app)
        .get(`/api/v1/billing/clearance/admission/${ADMISSION_A}`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(clrBefore.status).toBe(200);
      expect(clrBefore.body.data.cleared).toBe(false);
      expect(clrBefore.body.data.outstandingAmount).toBe(1200);

      // Apply 500 advance
      const applyRes = await request(app)
        .post(`/api/v1/billing/bills/${billId}/apply-advance`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ amount: 500 });
      expect(applyRes.status).toBe(201);
      expect(applyRes.body.data.bill.status).toBe('PARTIALLY_PAID');
      expect(applyRes.body.data.remainingAdvance).toBe(0);

      // Overpayment guard (try paying 800 on 700 remaining)
      const overPay = await request(app)
        .post(`/api/v1/billing/bills/${billId}/payments`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ amount: 800, paymentMethod: 'CARD', transactionRef: 'CARD-OVER' });
      expect(overPay.status).toBe(400);

      // Pay exact 700 with Idempotency-Key and transactionRef
      const payRes = await request(app)
        .post(`/api/v1/billing/bills/${billId}/payments`)
        .set('Authorization', `Bearer ${tokenA}`)
        .set('Idempotency-Key', 'pay-key-700')
        .send({ amount: 700, paymentMethod: 'CASH', transactionRef: 'CASH-700-A' });
      expect(payRes.status).toBe(201);
      expect(payRes.body.data.bill.status).toBe('PAID');
      const paymentId = payRes.body.data.payment.id;

      // Duplicate transactionRef rejected even without idempotency key
      const dupRef = await request(app)
        .post(`/api/v1/billing/bills/${billId}/payments`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ amount: 1, paymentMethod: 'CASH', transactionRef: 'CASH-700-A' });
      expect([400, 409]).toContain(dupRef.status);

      // Clearance now passes
      const clrAfter = await request(app)
        .get(`/api/v1/billing/clearance/admission/${ADMISSION_A}`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(clrAfter.status).toBe(200);
      expect(clrAfter.body.data.cleared).toBe(true);

      // Invoice & Receipt PDF endpoints return PDF buffers
      const invPdf = await request(app)
        .get(`/api/v1/billing/bills/${billId}/invoice-pdf`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(invPdf.status).toBe(200);
      expect(invPdf.headers['content-type']).toContain('application/pdf');

      const recPdf = await request(app)
        .get(`/api/v1/billing/payments/${paymentId}/receipt-pdf`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(recPdf.status).toBe(200);
      expect(recPdf.headers['content-type']).toContain('application/pdf');

      // Refund 200 (CASH) -> payment PARTIALLY_REFUNDED, bill PARTIALLY_PAID with balance 200
      const refRes = await request(app)
        .post(`/api/v1/billing/payments/${paymentId}/refund`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ amount: 200, refundMethod: 'CASH', reason: 'Billing rate adjustment' });
      expect(refRes.status).toBe(201);
      expect(storeState.data.bill.find((b) => b.id === billId).outstandingAmount).toBe(200);

      // Over-refund guard (trying to refund 600 when only 500 remains refundable)
      const overRef = await request(app)
        .post(`/api/v1/billing/payments/${paymentId}/refund`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ amount: 600, refundMethod: 'CASH', reason: 'Excess refund test' });
      expect(overRef.status).toBe(400);

      // Close cashier shift -> cashCollections 700 - cashRefunds 200 + opening 1000 = 1500 expected
      const closeShift = await request(app)
        .post('/api/v1/billing/cashier/shifts/close')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ closingBalance: 1500 });
      expect(closeShift.status).toBe(200);
      expect(closeShift.body.data.expectedClosingCash).toBe(1500);
      expect(closeShift.body.data.variance).toBe(0);
    });

    it('handles GL journals, finance reconciliation, insurance claim settlement, and operational reports', async () => {
      // Create Chart of Accounts for Tenant A and Tenant B
      const cashAcc = await request(app)
        .post('/api/v1/finance/accounts')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ accountCode: '1000', accountName: 'Cash at Hand', accountType: 'ASSET' });
      const revAcc = await request(app)
        .post('/api/v1/finance/accounts')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ accountCode: '4000', accountName: 'Hospital Revenue', accountType: 'REVENUE' });
      const foreignAcc = await request(app)
        .post('/api/v1/finance/accounts')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ accountCode: '9999', accountName: 'Tenant B Cash', accountType: 'ASSET' });
      expect(cashAcc.status).toBe(201);
      expect(revAcc.status).toBe(201);

      // Cross-tenant account reference rejected in journal entry
      const crossJournal = await request(app)
        .post('/api/v1/finance/journals')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          description: 'Cross tenant attempt',
          lines: [
            { accountId: foreignAcc.body.data.id, debit: 500, credit: 0 },
            { accountId: revAcc.body.data.id, debit: 0, credit: 500 },
          ],
        });
      expect([403, 404]).toContain(crossJournal.status);

      // Unbalanced journal rejected
      const unbalanced = await request(app)
        .post('/api/v1/finance/journals')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          description: 'Unbalanced entry',
          lines: [
            { accountId: cashAcc.body.data.id, debit: 500, credit: 0 },
            { accountId: revAcc.body.data.id, debit: 0, credit: 400 },
          ],
        });
      expect(unbalanced.status).toBe(400);

      // Balanced journal succeeds -> appears in Trial Balance
      const balanced = await request(app)
        .post('/api/v1/finance/journals')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          entryDate: new Date().toISOString().slice(0, 10),
          referenceNumber: 'JV-2026-01',
          description: 'Daily revenue posting',
          lines: [
            { accountId: cashAcc.body.data.id, debit: 1000, credit: 0 },
            { accountId: revAcc.body.data.id, debit: 0, credit: 1000 },
          ],
        });
      expect(balanced.status).toBe(201);

      const tbRes = await request(app)
        .get('/api/v1/finance/trial-balance')
        .set('Authorization', `Bearer ${tokenA}`);
      expect(tbRes.status).toBe(200);
      expect(tbRes.body.data.isBalanced).toBe(true);

      // Insurance Provider + Policy + Claim + Settle syncing Bill
      const billRes = await request(app)
        .post('/api/v1/billing/bills')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          patientId: PATIENT_A,
          branchId: BRANCH_A,
          billType: 'OPD',
          items: [{ serviceName: 'Surgical Package', quantity: 1, unitPrice: 2000 }],
        });
      const insBillId = billRes.body.data.id;
      await request(app)
        .post(`/api/v1/billing/bills/${insBillId}/finalize`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({});

      // Also create a CANCELLED bill to verify operational reports exclude it
      const cancBill = await request(app)
        .post('/api/v1/billing/bills')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          patientId: PATIENT_A,
          billType: 'OPD',
          items: [{ serviceName: 'Cancelled Test', quantity: 1, unitPrice: 9999 }],
        });
      await request(app)
        .post(`/api/v1/billing/bills/${cancBill.body.data.id}/cancel`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ reason: 'Entered by mistake' });

      const provRes = await request(app)
        .post('/api/v1/insurance/providers')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ name: 'Star Health', code: 'STAR-H' });
      expect(provRes.status).toBe(201);

      const claimRes = await request(app)
        .post('/api/v1/insurance/claims')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          billId: insBillId,
          providerId: provRes.body.data.id,
          claimedAmount: 2000,
        });
      expect(claimRes.status).toBe(201);

      const settleRes = await request(app)
        .post(`/api/v1/insurance/claims/${claimRes.body.data.id}/settle`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ approvedAmount: 1800, deductionAmount: 200, transactionRef: 'NEFT-INS-01' });
      expect(settleRes.status).toBe(200);
      const updatedInsBill = storeState.data.bill.find((b) => b.id === insBillId);
      expect(updatedInsBill.paidAmount).toBe(1800);
      expect(updatedInsBill.outstandingAmount).toBe(200);
      expect(updatedInsBill.status).toBe('PARTIALLY_PAID');

      // Reconciliation + Operational Reports
      const reconRes = await request(app)
        .get('/api/v1/finance/reconciliation')
        .set('Authorization', `Bearer ${tokenA}`);
      expect(reconRes.status).toBe(200);
      expect(reconRes.body.data.billing.grossBilled).toBe(2000);

      const billingReport = await request(app)
        .get('/api/v1/analytics/reports/billing-summary?branchId=all')
        .set('Authorization', `Bearer ${tokenA}`);
      expect(billingReport.status).toBe(200);
      // Cancelled 9999 bill must be excluded!
      expect(billingReport.body.data.totalBilled).toBe(2000);

      const invReport = await request(app)
        .get('/api/v1/analytics/reports/inventory-summary')
        .set('Authorization', `Bearer ${tokenA}`);
      expect(invReport.status).toBe(200);

      const exportCsv = await request(app)
        .post('/api/v1/analytics/export')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ reportType: 'FINANCIAL_SUMMARY', format: 'csv' });
      expect(exportCsv.status).toBe(200);
      expect(exportCsv.headers['content-type']).toContain('text/csv');
    });
  });
});
