import crypto from 'crypto';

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
          otType: 'MAJOR',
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
      await tx.diagnosticService.createMany({
        data: [
          {
            tenantId,
            categoryId: hemeCat.id,
            name: 'Complete Blood Count (CBC)',
            code: `LAB-CBC-${prefix}`,
            price: 350,
            turnaroundTime: 60,
            resultType: 'PANEL',
            status: 'ACTIVE',
          },
          {
            tenantId,
            categoryId: biochemCat.id,
            name: 'Fasting Blood Glucose',
            code: `LAB-FBS-${prefix}`,
            price: 150,
            turnaroundTime: 45,
            resultType: 'NUMERIC',
            status: 'ACTIVE',
          },
        ],
      });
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
}
