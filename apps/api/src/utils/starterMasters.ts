import crypto from 'crypto';
import {
  STANDARD_ROLE_NAMES,
  standardRolePermissionIds,
  ensurePermissionCatalog,
} from './standardRoles';

export interface SeedStarterMastersInput {
  tenantId: string;
  hospitalId: string;
  branchId: string;
  enabledModules: Set<string>;
  maxBeds?: number;
}

/**
 * Seeds safe, non-PII baseline operational master data for a newly provisioned
 * hospital/clinic so core clinical, inventory, pharmacy, IPD, diagnostic,
 * billing, and GL workflows function cleanly on day one without blocking on
 * empty dropdowns.
 */
export async function seedHospitalStarterMasters(
  tx: any,
  input: SeedStarterMastersInput
): Promise<void> {
  const { tenantId, hospitalId, branchId, enabledModules } = input;
  const prefix = tenantId.replace(/-/g, '').slice(0, 8).toUpperCase();

  // 0. Default Clinical Departments
  if (tx.department) {
    const existingDept = await tx.department.findFirst({
      where: { branchId },
      select: { id: true },
    });
    if (!existingDept) {
      await tx.department.createMany({
        data: [
          { branchId, name: 'General Medicine', code: 'GEN', type: 'CLINICAL', isActive: true },
          { branchId, name: 'Emergency Department', code: 'ER', type: 'EMERGENCY', isActive: true },
        ],
        skipDuplicates: true,
      });
    }
  }

  // 1. Default Storage Locations (Inventory / Pharmacy)
  if (enabledModules.has('inventory') || enabledModules.has('pharmacy')) {
    const existingLoc = await tx.inventoryLocation.findFirst({
      where: { tenantId, hospitalId },
      select: { id: true },
    });
    if (!existingLoc) {
      await tx.inventoryLocation.createMany({
        data: [
          {
            tenantId,
            hospitalId,
            branchId,
            name: 'Main Pharmacy Store',
            type: 'PHARMACY',
            isActive: true,
          },
          {
            tenantId,
            hospitalId,
            branchId,
            name: 'Central Medical Store',
            type: 'MAIN_STORE',
            isActive: true,
          },
        ],
      });
    }
  }

  // 1b. Starter Medicine Catalog (common generics, editable)
  if ((enabledModules.has('inventory') || enabledModules.has('pharmacy')) && tx.product) {
    const existingProduct = await tx.product.findFirst({
      where: { tenantId },
      select: { id: true },
    });
    if (!existingProduct) {
      const unitSuffix = tenantId.replace(/-/g, '').slice(0, 6);
      const starterMedicines = [
        {
          code: `${prefix}-MED-PARA500`,
          name: 'Paracetamol 500mg Tablet',
          categoryName: 'Analgesics & Antipyretics',
          unitName: 'Tablet',
          genericName: 'Paracetamol',
          dosageForm: 'Tablet',
          strength: '500mg',
          requiresPrescription: false,
          reorderLevel: 50,
          taxRate: 5,
        },
        {
          code: `${prefix}-MED-PARA650`,
          name: 'Paracetamol 650mg Tablet',
          categoryName: 'Analgesics & Antipyretics',
          unitName: 'Tablet',
          genericName: 'Paracetamol',
          dosageForm: 'Tablet',
          strength: '650mg',
          requiresPrescription: false,
          reorderLevel: 50,
          taxRate: 18,
        },
        {
          code: `${prefix}-MED-AMOX500`,
          name: 'Amoxicillin 500mg Capsule',
          categoryName: 'Antibiotics',
          unitName: 'Capsule',
          genericName: 'Amoxicillin',
          dosageForm: 'Capsule',
          strength: '500mg',
          requiresPrescription: true,
          reorderLevel: 30,
          taxRate: 12,
        },
        {
          code: `${prefix}-MED-AZIT500`,
          name: 'Azithromycin 500mg Tablet',
          categoryName: 'Antibiotics',
          unitName: 'Tablet',
          genericName: 'Azithromycin',
          dosageForm: 'Tablet',
          strength: '500mg',
          requiresPrescription: true,
          reorderLevel: 20,
          taxRate: 12,
        },
        {
          code: `${prefix}-MED-PANT40`,
          name: 'Pantoprazole 40mg Tablet',
          categoryName: 'Gastrointestinal',
          unitName: 'Tablet',
          genericName: 'Pantoprazole',
          dosageForm: 'Tablet',
          strength: '40mg',
          requiresPrescription: false,
          reorderLevel: 30,
          taxRate: 12,
        },
        {
          code: `${prefix}-MED-CET10`,
          name: 'Cetirizine 10mg Tablet',
          categoryName: 'Antihistamines',
          unitName: 'Tablet',
          genericName: 'Cetirizine',
          dosageForm: 'Tablet',
          strength: '10mg',
          requiresPrescription: false,
          reorderLevel: 30,
          taxRate: 12,
        },
        {
          code: `${prefix}-MED-MET500`,
          name: 'Metformin 500mg Tablet',
          categoryName: 'Antidiabetics',
          unitName: 'Tablet',
          genericName: 'Metformin',
          dosageForm: 'Tablet',
          strength: '500mg',
          requiresPrescription: true,
          reorderLevel: 30,
          taxRate: 5,
        },
      ];

      const catMap = new Map<string, string>();
      const unitMap = new Map<string, string>();
      const genMap = new Map<string, string>();

      for (const med of starterMedicines) {
        let categoryId = catMap.get(med.categoryName);
        if (!categoryId && tx.productCategory) {
          let cat = await tx.productCategory.findFirst({
            where: { tenantId, name: med.categoryName },
            select: { id: true },
          });
          if (!cat) {
            cat = await tx.productCategory.create({
              data: { tenantId, name: med.categoryName },
              select: { id: true },
            });
          }
          categoryId = cat.id;
          catMap.set(med.categoryName, categoryId!);
        }

        let unitId = unitMap.get(med.unitName);
        if (!unitId && tx.unit) {
          const scopedUnitName = `${med.unitName}-${unitSuffix}`;
          let unit = await tx.unit.findFirst({
            where: { tenantId, name: { in: [med.unitName, scopedUnitName] } },
            select: { id: true },
          });
          if (!unit) {
            unit = await tx.unit.create({
              data: { tenantId, name: scopedUnitName },
              select: { id: true },
            });
          }
          unitId = unit.id;
          unitMap.set(med.unitName, unitId!);
        }

        let genericId: string | null = genMap.get(med.genericName) || null;
        if (!genericId && tx.genericMedicine) {
          const scopedGenName = `${med.genericName}-${unitSuffix}`;
          let gen = await tx.genericMedicine.findFirst({
            where: { tenantId, name: { in: [med.genericName, scopedGenName] } },
            select: { id: true },
          });
          if (!gen) {
            gen = await tx.genericMedicine.create({
              data: { tenantId, name: scopedGenName },
              select: { id: true },
            });
          }
          genericId = gen.id;
          genMap.set(med.genericName, genericId!);
        }

        if (categoryId && unitId) {
          await tx.product.create({
            data: {
              tenantId,
              name: med.name,
              code: med.code,
              categoryId,
              unitId,
              genericId,
              dosageForm: med.dosageForm,
              strength: med.strength,
              requiresPrescription: med.requiresPrescription,
              reorderLevel: med.reorderLevel,
              taxRate: med.taxRate,
            },
          });
        }
      }
    }
  }

  // 2. Default Ward & Beds (IPD / ICU) respecting license maxBeds
  if (enabledModules.has('ipd') || enabledModules.has('icu')) {
    const existingWard = await tx.ward.findFirst({
      where: { tenantId, branchId },
      select: { id: true },
    });
    if (!existingWard) {
      const capLimit = typeof input.maxBeds === 'number' && input.maxBeds > 0 ? input.maxBeds : 20;
      const genBedsCount = Math.min(4, Math.max(1, capLimit));
      const genWard = await tx.ward.create({
        data: {
          tenantId,
          branchId,
          name: 'General Ward',
          code: `WARD-GEN-${prefix}`,
          wardType: 'GENERAL',
          capacity: genBedsCount,
          floor: 'Ground Floor',
          status: 'ACTIVE',
        },
      });
      await tx.bed.createMany({
        data: Array.from({ length: genBedsCount }, (_, idx) => ({
          wardId: genWard.id,
          bedNumber: `GW-${String(idx + 1).padStart(2, '0')}`,
          bedType: 'REGULAR',
          status: 'AVAILABLE',
        })),
      });

      const remainingBeds = capLimit - genBedsCount;
      if (enabledModules.has('icu') && remainingBeds > 0) {
        const icuBedsCount = Math.min(2, remainingBeds);
        const icuWard = await tx.ward.create({
          data: {
            tenantId,
            branchId,
            name: 'Intensive Care Unit (ICU)',
            code: `WARD-ICU-${prefix}`,
            wardType: 'ICU',
            capacity: icuBedsCount,
            floor: '1st Floor',
            status: 'ACTIVE',
          },
        });
        await tx.bed.createMany({
          data: Array.from({ length: icuBedsCount }, (_, idx) => ({
            wardId: icuWard.id,
            bedNumber: `ICU-${String(idx + 1).padStart(2, '0')}`,
            bedType: 'ICU',
            status: 'AVAILABLE',
          })),
        });
      }
    }
  }

  // 3. Default Operating Theatre if OT module enabled
  if (enabledModules.has('ot') && tx.operatingTheatre) {
    const existingOt = await tx.operatingTheatre.findFirst({
      where: { tenantId, branchId },
      select: { id: true },
    });
    if (!existingOt) {
      await tx.operatingTheatre.create({
        data: {
          tenantId,
          branchId,
          name: 'Main Operating Theatre 1',
          code: `OT-1-${prefix}`,
          type: 'MAJOR',
          status: 'AVAILABLE',
        },
      });
    }
  }

  // 4. Default Billing Tariff & Core Charge Masters
  if (enabledModules.has('billing')) {
    const existingTariff = await tx.tariff.findFirst({
      where: { tenantId, hospitalId },
      select: { id: true },
    });
    if (!existingTariff) {
      const chargeSeeds = [
        { code: `${prefix}:CONSULT-OPD`, name: 'OPD Consultation', category: 'CONSULTATION', price: 500 },
        { code: `${prefix}:ER-TRIAGE`, name: 'Emergency Triage & Assessment', category: 'PROCEDURE', price: 300 },
        { code: `${prefix}:IPD-BED-DAY`, name: 'General Ward Bed Charge (Per Day)', category: 'BED', price: 1500 },
        { code: `${prefix}:LAB-CBC`, name: 'Complete Blood Count (CBC)', category: 'LABORATORY', price: 350 },
        { code: `${prefix}:LAB-CRP`, name: 'C-Reactive Protein (CRP)', category: 'LABORATORY', price: 450 },
        { code: `${prefix}:RAD-CXR`, name: 'Chest X-Ray (PA View)', category: 'RADIOLOGY', price: 600 },
      ];
      const tariff = await tx.tariff.create({
        data: {
          tenantId,
          hospitalId,
          name: 'Standard Hospital Tariff',
          code: `TRF-${prefix}-${crypto.randomInt(100, 999)}`,
          tariffType: 'GENERAL',
          validFrom: new Date(),
          isActive: true,
        },
      });
      for (const cs of chargeSeeds) {
        const cm = await tx.chargeMaster.upsert({
          where: { code: cs.code },
          update: {},
          create: {
            tenantId,
            code: cs.code,
            name: cs.name,
            category: cs.category,
            isActive: true,
            isBillable: true,
            taxRate: 0,
          },
        });
        await tx.tariffItem.create({
          data: {
            tariffId: tariff.id,
            chargeMasterId: cm.id,
            price: cs.price,
            discount: 0,
          },
        });
      }
    }
  }

  // 5. Starter Lab / Radiology Categories & Services
  if (enabledModules.has('laboratory')) {
    const existingLabCat = await tx.diagnosticCategory.findFirst({
      where: { tenantId, type: 'LABORATORY' },
      select: { id: true },
    });
    if (!existingLabCat) {
      const hemeCat = await tx.diagnosticCategory.create({
        data: {
          tenantId,
          name: 'Hematology',
          description: 'Blood count and coagulation tests',
          type: 'LABORATORY',
          status: 'ACTIVE',
        },
      });
      const biochemCat = await tx.diagnosticCategory.create({
        data: {
          tenantId,
          name: 'Biochemistry',
          description: 'Metabolic, renal, liver, and glucose panels',
          type: 'LABORATORY',
          status: 'ACTIVE',
        },
      });

      const starterLabTests: Array<{
        categoryId: string;
        name: string;
        code: string;
        price: number;
        turnaroundTime: number;
        resultType: string;
        parameters: Array<{
          code: string;
          name: string;
          unit: string;
          minRange: number;
          maxRange: number;
          criticalLow?: number;
          criticalHigh?: number;
          ranges?: Array<{
            gender: 'MALE' | 'FEMALE' | 'ALL';
            minRange: number;
            maxRange: number;
            criticalLow?: number;
            criticalHigh?: number;
          }>;
        }>;
      }> = [
        {
          categoryId: hemeCat.id,
          name: 'Complete Blood Count (CBC)',
          code: `LAB-CBC-${prefix}`,
          price: 350,
          turnaroundTime: 60,
          resultType: 'PANEL',
          parameters: [
            {
              code: `HB-${prefix}`,
              name: 'Hemoglobin',
              unit: 'g/dL',
              minRange: 12.0,
              maxRange: 17.5,
              criticalLow: 7.0,
              criticalHigh: 20.0,
              ranges: [
                { gender: 'MALE', minRange: 13.5, maxRange: 17.5, criticalLow: 7.0, criticalHigh: 20.0 },
                { gender: 'FEMALE', minRange: 12.0, maxRange: 15.5, criticalLow: 7.0, criticalHigh: 20.0 },
              ],
            },
            { code: `WBC-${prefix}`, name: 'WBC Count', unit: 'x10^3/uL', minRange: 4.0, maxRange: 11.0, criticalLow: 2.0, criticalHigh: 30.0 },
            { code: `PLT-${prefix}`, name: 'Platelet Count', unit: 'x10^3/uL', minRange: 150, maxRange: 450, criticalLow: 50, criticalHigh: 1000 },
            {
              code: `RBC-${prefix}`,
              name: 'RBC Count',
              unit: 'x10^6/uL',
              minRange: 4.1,
              maxRange: 5.9,
              criticalLow: 2.5,
              criticalHigh: 7.5,
              ranges: [
                { gender: 'MALE', minRange: 4.5, maxRange: 5.9, criticalLow: 2.5, criticalHigh: 7.5 },
                { gender: 'FEMALE', minRange: 4.1, maxRange: 5.1, criticalLow: 2.5, criticalHigh: 7.5 },
              ],
            },
            {
              code: `HCT-${prefix}`,
              name: 'Hematocrit (PCV)',
              unit: '%',
              minRange: 36,
              maxRange: 52,
              criticalLow: 20,
              criticalHigh: 65,
              ranges: [
                { gender: 'MALE', minRange: 40, maxRange: 52, criticalLow: 20, criticalHigh: 65 },
                { gender: 'FEMALE', minRange: 36, maxRange: 48, criticalLow: 20, criticalHigh: 65 },
              ],
            },
            { code: `MCV-${prefix}`, name: 'MCV', unit: 'fL', minRange: 80, maxRange: 100 },
            { code: `MCH-${prefix}`, name: 'MCH', unit: 'pg', minRange: 27, maxRange: 33 },
            { code: `MCHC-${prefix}`, name: 'MCHC', unit: 'g/dL', minRange: 32, maxRange: 36 },
            { code: `NEUT-${prefix}`, name: 'Neutrophils', unit: '%', minRange: 40, maxRange: 75 },
            { code: `LYMPH-${prefix}`, name: 'Lymphocytes', unit: '%', minRange: 20, maxRange: 45 },
            { code: `EOS-${prefix}`, name: 'Eosinophils', unit: '%', minRange: 1, maxRange: 6 },
            { code: `MONO-${prefix}`, name: 'Monocytes', unit: '%', minRange: 2, maxRange: 10 },
            { code: `BASO-${prefix}`, name: 'Basophils', unit: '%', minRange: 0, maxRange: 2 },
          ],
        },
        {
          categoryId: biochemCat.id,
          name: 'Fasting Blood Glucose',
          code: `LAB-FBS-${prefix}`,
          price: 150,
          turnaroundTime: 45,
          resultType: 'NUMERIC',
          parameters: [
            { code: `FBS-${prefix}`, name: 'Fasting Plasma Glucose', unit: 'mg/dL', minRange: 70, maxRange: 99, criticalLow: 45, criticalHigh: 400 },
          ],
        },
        {
          categoryId: biochemCat.id,
          name: 'Renal Function Test (RFT)',
          code: `LAB-RFT-${prefix}`,
          price: 450,
          turnaroundTime: 90,
          resultType: 'PANEL',
          parameters: [
            { code: `CREAT-${prefix}`, name: 'Serum Creatinine', unit: 'mg/dL', minRange: 0.6, maxRange: 1.3, criticalHigh: 5.0 },
            { code: `UREA-${prefix}`, name: 'Blood Urea', unit: 'mg/dL', minRange: 15, maxRange: 40, criticalHigh: 100 },
            { code: `NA-${prefix}`, name: 'Serum Sodium', unit: 'mEq/L', minRange: 135, maxRange: 145, criticalLow: 120, criticalHigh: 160 },
            { code: `K-${prefix}`, name: 'Serum Potassium', unit: 'mEq/L', minRange: 3.5, maxRange: 5.1, criticalLow: 2.5, criticalHigh: 6.5 },
          ],
        },
        {
          categoryId: biochemCat.id,
          name: 'Liver Function Test (LFT)',
          code: `LAB-LFT-${prefix}`,
          price: 550,
          turnaroundTime: 90,
          resultType: 'PANEL',
          parameters: [
            { code: `TBIL-${prefix}`, name: 'Total Bilirubin', unit: 'mg/dL', minRange: 0.2, maxRange: 1.2, criticalHigh: 15.0 },
            { code: `SGOT-${prefix}`, name: 'AST (SGOT)', unit: 'U/L', minRange: 10, maxRange: 40, criticalHigh: 500 },
            { code: `SGPT-${prefix}`, name: 'ALT (SGPT)', unit: 'U/L', minRange: 7, maxRange: 56, criticalHigh: 500 },
          ],
        },
      ];

      for (const t of starterLabTests) {
        const svc = await tx.diagnosticService.create({
          data: {
            tenantId,
            categoryId: t.categoryId,
            name: t.name,
            code: t.code,
            price: t.price,
            turnaroundTime: t.turnaroundTime,
            resultType: t.resultType,
            status: 'ACTIVE',
          },
        });
        let order = 0;
        for (const p of t.parameters) {
          const param = await tx.diagnosticParameter.create({
            data: {
              tenantId,
              name: p.name,
              code: p.code,
              unit: p.unit,
              resultType: 'NUMERIC',
            },
          });
          const paramRanges =
            'ranges' in p && Array.isArray(p.ranges) && p.ranges.length > 0
              ? p.ranges
              : [
                  {
                    gender: 'ALL',
                    minRange: p.minRange,
                    maxRange: p.maxRange,
                    criticalLow: p.criticalLow ?? null,
                    criticalHigh: p.criticalHigh ?? null,
                  },
                ];
          for (const r of paramRanges) {
            await tx.diagnosticParameterRange.create({
              data: {
                parameterId: param.id,
                gender: r.gender,
                minRange: r.minRange,
                maxRange: r.maxRange,
                criticalLow: r.criticalLow ?? null,
                criticalHigh: r.criticalHigh ?? null,
              },
            });
          }
          await tx.diagnosticPanel.create({
            data: {
              serviceId: svc.id,
              parameterId: param.id,
              displayOrder: order++,
            },
          });
        }
      }
    }
  }

  if (enabledModules.has('radiology')) {
    const existingRadCat = await tx.diagnosticCategory.findFirst({
      where: { tenantId, type: 'RADIOLOGY' },
      select: { id: true },
    });
    if (!existingRadCat) {
      const xrayCat = await tx.diagnosticCategory.create({
        data: {
          tenantId,
          name: 'Digital Radiography (X-Ray)',
          description: 'General X-Ray imaging procedures',
          type: 'RADIOLOGY',
          status: 'ACTIVE',
        },
      });
      await tx.diagnosticService.create({
        data: {
          tenantId,
          categoryId: xrayCat.id,
          name: 'Chest X-Ray (PA View)',
          code: `RAD-CXR-${prefix}`,
          sampleRequired: false,
          price: 600,
          turnaroundTime: 30,
          resultType: 'TEXT',
          status: 'ACTIVE',
        },
      });
    }
  }

  // 6. Standard Chart of Accounts so GL auto-posting works out of the box
  if (enabledModules.has('finance') || enabledModules.has('billing')) {
    const existingCoa = await tx.chartOfAccount.findFirst({
      where: { tenantId },
      select: { id: true },
    });
    if (!existingCoa) {
      await tx.chartOfAccount.createMany({
        data: [
          { tenantId, accountCode: '1000', accountName: 'Cash & Bank Collections', accountType: 'ASSET', isActive: true },
          { tenantId, accountCode: '1100', accountName: 'Patient Accounts Receivable', accountType: 'ASSET', isActive: true },
          { tenantId, accountCode: '1300', accountName: 'Pharmacy & Medical Inventory', accountType: 'ASSET', isActive: true },
          { tenantId, accountCode: '2000', accountName: 'Supplier Accounts Payable', accountType: 'LIABILITY', isActive: true },
          { tenantId, accountCode: '4000', accountName: 'Patient Services Revenue', accountType: 'REVENUE', isActive: true },
          { tenantId, accountCode: '5000', accountName: 'Operating & Staff Expenses', accountType: 'EXPENSE', isActive: true },
        ],
        skipDuplicates: true,
      });
    }
  }

  // 8. Ensure Standard Assignable Roles (including Radiologist & Radiographer)
  if (tx.role && tx.permission) {
    const existingRoles = await tx.role.findMany({
      where: { tenantId },
      select: { name: true },
    });
    const existingNames = new Set(existingRoles.map((r: any) => r.name));
    for (const roleName of STANDARD_ROLE_NAMES) {
      if (existingNames.has(roleName)) continue;
      const permIds = await standardRolePermissionIds(tx, roleName);
      await tx.role.create({
        data: {
          tenantId,
          name: roleName,
          description: `Standard ${roleName} role`,
          isSystem: true,
          permissions: {
            create: permIds.map((permissionId: string) => ({ permissionId })),
          },
        },
      });
    }
  }

  // 7. Standard Insurance Payers so Insurance Claims have payer options out of the box
  if (enabledModules.has('insurance') || enabledModules.has('billing')) {
    const existingPayer = await tx.insuranceProvider.findFirst({
      where: { tenantId },
      select: { id: true },
    });
    if (!existingPayer) {
      await tx.insuranceProvider.createMany({
        data: [
          { tenantId, name: 'Star Health & Allied Insurance', code: `${prefix}:STAR`, isActive: true },
          { tenantId, name: 'HDFC ERGO Health Insurance', code: `${prefix}:HDFC`, isActive: true },
          { tenantId, name: 'ICICI Lombard General Insurance', code: `${prefix}:ICICI`, isActive: true },
          { tenantId, name: 'New India Assurance', code: `${prefix}:NIA`, isActive: true },
          { tenantId, name: 'PM-JAY / AB-NHPM', code: `${prefix}:PMJAY`, isActive: true },
        ],
        skipDuplicates: true,
      });
    }
  }

  // 8. Default Clinical Departments are seeded in step 1 above on `branchId` (Department has no tenantId column).

  // 9. Ensure all Standard Assignable Roles exist (including Radiologist & Radiographer)
  if (tx.role && tx.permission) {
    await ensurePermissionCatalog(tx);
    const existingRoles = await tx.role.findMany({
      where: { tenantId },
      select: { name: true },
    });
    const existingRoleNames = new Set(existingRoles.map((r: any) => r.name));
    for (const roleName of STANDARD_ROLE_NAMES) {
      if (existingRoleNames.has(roleName)) continue;
      const permIds = await standardRolePermissionIds(tx, roleName);
      await tx.role.create({
        data: {
          tenantId,
          name: roleName,
          description: `Standard ${roleName} role`,
          isSystem: true,
          ...(permIds.length > 0
            ? {
                permissions: {
                  create: permIds.map((permissionId: string) => ({ permissionId })),
                },
              }
            : {}),
        },
      });
    }
  }
}
