import { z } from 'zod';

export type ImportDomain = 'patients' | 'items' | 'tariffs' | 'staff';

export interface ValidationErrorItem {
  row: number;
  field: string;
  value: string;
  message: string;
}

export interface ValidationReport {
  domain: ImportDomain;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  errors: ValidationErrorItem[];
  validRecords: any[];
}

export interface ImportResult {
  report: ValidationReport;
  importedCount: number;
  dryRun: boolean;
  message: string;
}

export const CANONICAL_BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;

const BLOOD_GROUP_ALIASES: Record<string, (typeof CANONICAL_BLOOD_GROUPS)[number]> = {
  'A+': 'A+',
  'A_POSITIVE': 'A+',
  'A-': 'A-',
  'A_NEGATIVE': 'A-',
  'B+': 'B+',
  'B_POSITIVE': 'B+',
  'B-': 'B-',
  'B_NEGATIVE': 'B-',
  'AB+': 'AB+',
  'AB_POSITIVE': 'AB+',
  'AB-': 'AB-',
  'AB_NEGATIVE': 'AB-',
  'O+': 'O+',
  'O_POSITIVE': 'O+',
  'O-': 'O-',
  'O_NEGATIVE': 'O-',
};

export function normalizeBloodGroup(raw: string): string {
  const key = raw.trim().toUpperCase();
  return BLOOD_GROUP_ALIASES[key] ?? key;
}

// Domain Zod Schemas
export const PatientImportRowSchema = z.object({
  mrn: z.string().optional().or(z.literal('')),
  firstName: z.string().min(1, 'First name is required'),
  lastName: z.string().min(1, 'Last name is required'),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']),
  dateOfBirth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be YYYY-MM-DD')
    .refine((v) => {
      const d = new Date(`${v}T00:00:00Z`);
      if (Number.isNaN(d.getTime())) return false;
      const now = new Date();
      return d <= now && d.getUTCFullYear() >= 1900;
    }, 'Date of birth cannot be in the future or before 1900'),
  mobile: z.string().min(7, 'Mobile must be at least 7 digits'),
  email: z.string().email('Invalid email address').optional().or(z.literal('')),
  bloodGroup: z.enum(CANONICAL_BLOOD_GROUPS).optional().or(z.literal('')),
});

export const ItemImportRowSchema = z.object({
  itemCode: z.string().min(2, 'Item code required'),
  name: z.string().min(2, 'Item name required'),
  category: z.string().min(1, 'Category is required'),
  unit: z.string().min(1, 'Unit is required'),
  unitPrice: z.coerce.number().positive('Unit price must be positive'),
  reorderLevel: z.coerce.number().int().nonnegative('Reorder level must be >= 0').optional().default(10),
});

export const TariffImportRowSchema = z.object({
  code: z.string().min(2, 'Tariff code required'),
  name: z.string().min(2, 'Tariff service name required'),
  department: z.string().min(2, 'Department name required'),
  standardRate: z.coerce.number().positive('Standard rate must be positive'),
  taxPercent: z.coerce.number().min(0).max(100).optional().default(0),
});

export const StaffImportRowSchema = z.object({
  employeeCode: z.string().min(2, 'Employee code required'),
  firstName: z.string().min(1, 'First name required'),
  lastName: z.string().min(1, 'Last name required'),
  email: z.string().email('Valid corporate email required'),
  role: z.string().min(2, 'Role name required'),
  department: z.string().min(2, 'Department required'),
  designation: z.string().optional().default('Staff Member'),
});

/**
 * Robust zero-dependency RFC 4180 CSV Parser
 */
const CSV_HEADER_ALIASES: Record<string, string> = {
  mrn: 'mrn',
  firstname: 'firstName',
  first_name: 'firstName',
  lastname: 'lastName',
  last_name: 'lastName',
  gender: 'gender',
  dateofbirth: 'dateOfBirth',
  date_of_birth: 'dateOfBirth',
  dob: 'dateOfBirth',
  mobile: 'mobile',
  phone: 'mobile',
  email: 'email',
  bloodgroup: 'bloodGroup',
  blood_group: 'bloodGroup',
  itemcode: 'itemCode',
  item_code: 'itemCode',
  name: 'name',
  category: 'category',
  unit: 'unit',
  unitprice: 'unitPrice',
  unit_price: 'unitPrice',
  reorderlevel: 'reorderLevel',
  reorder_level: 'reorderLevel',
  code: 'code',
  department: 'department',
  standardrate: 'standardRate',
  standard_rate: 'standardRate',
  taxpercent: 'taxPercent',
  tax_percent: 'taxPercent',
  employeecode: 'employeeCode',
  employee_code: 'employeeCode',
  role: 'role',
  designation: 'designation',
};

function canonicalCsvHeader(raw: string): string {
  const cleaned = raw.replace(/^["']|["']$/g, '').trim();
  const compact = cleaned.toLowerCase().replace(/\s+/g, '_');
  return CSV_HEADER_ALIASES[compact] || cleaned;
}

export function parseCsv(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const lines: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
    } else if ((char === '\n' || char === '\r') && !inQuotes) {
      if (char === '\r' && text[i + 1] === '\n') {
        i++;
      }
      if (current.trim().length > 0) {
        lines.push(current);
      }
      current = '';
    } else {
      current += char;
    }
  }
  if (current.trim().length > 0) {
    lines.push(current);
  }

  if (lines.length === 0) {
    return { headers: [], rows: [] };
  }

  const parseLine = (line: string): string[] => {
    const fields: string[] = [];
    let field = '';
    let insideQuote = false;

    for (let j = 0; j < line.length; j++) {
      const c = line[j];
      if (c === '"') {
        if (insideQuote && line[j + 1] === '"') {
          field += '"';
          j++;
        } else {
          insideQuote = !insideQuote;
        }
      } else if (c === ',' && !insideQuote) {
        fields.push(field.trim());
        field = '';
      } else {
        field += c;
      }
    }
    fields.push(field.trim());
    return fields;
  };

  const headers = parseLine(lines[0]).map(canonicalCsvHeader);
  const rows: Record<string, string>[] = [];

  for (let i = 1; i < lines.length; i++) {
    const values = parseLine(lines[i]).map((v) => v.replace(/^["']|["']$/g, '').trim());
    const rowObj: Record<string, string> = {};
    headers.forEach((hdr, idx) => {
      let val = values[idx] ?? '';
      if (hdr === 'gender' && val) {
        val = val.toUpperCase();
      } else if (hdr === 'bloodGroup' && val) {
        val = normalizeBloodGroup(val);
      }
      rowObj[hdr] = val;
    });
    rows.push(rowObj);
  }

  return { headers, rows };
}

export class CsvImportService {
  validateCsv(domain: ImportDomain, csvContent: string): ValidationReport {
    const { rows } = parseCsv(csvContent);
    const errors: ValidationErrorItem[] = [];
    const validRecords: any[] = [];
    const seenPrimaryKeys = new Set<string>();
    const seenSecondaryKeys = new Set<string>();

    const schema = this.getSchemaForDomain(domain);

    const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    rows.forEach((row, idx) => {
      const rowNumber = idx + 2; // 1-indexed, header is row 1
      if (domain === 'patients' && (!row.mrn || !String(row.mrn).trim())) {
        row.mrn = `MRN-IMP-${dateTag}-${String(idx + 1).padStart(4, '0')}`;
      }
      const result = schema.safeParse(row);

      if (!result.success) {
        for (const issue of result.error.issues) {
          const field = issue.path.join('.') || 'row';
          errors.push({
            row: rowNumber,
            field,
            value: String(row[field] ?? ''),
            message: issue.message,
          });
        }
      } else {
        const rec = result.data as any;
        const primaryField =
          domain === 'patients'
            ? 'mrn'
            : domain === 'items'
            ? 'itemCode'
            : domain === 'tariffs'
            ? 'code'
            : 'employeeCode';
        const primaryVal = String(rec[primaryField] || '').trim().toUpperCase();
        let isDup = false;
        if (primaryVal && seenPrimaryKeys.has(primaryVal)) {
          errors.push({
            row: rowNumber,
            field: primaryField,
            value: String(rec[primaryField] ?? ''),
            message: `Duplicate ${primaryField} "${rec[primaryField]}" in CSV`,
          });
          isDup = true;
        } else if (primaryVal) {
          seenPrimaryKeys.add(primaryVal);
        }

        if (domain === 'staff' && rec.email) {
          const emailKey = String(rec.email).trim().toLowerCase();
          if (seenSecondaryKeys.has(emailKey)) {
            errors.push({
              row: rowNumber,
              field: 'email',
              value: String(rec.email),
              message: `Duplicate email "${rec.email}" in CSV`,
            });
            isDup = true;
          } else {
            seenSecondaryKeys.add(emailKey);
          }
        }

        if (!isDup) {
          validRecords.push(rec);
        }
      }
    });

    return {
      domain,
      totalRows: rows.length,
      validRows: validRecords.length,
      invalidRows: rows.length - validRecords.length,
      errors,
      validRecords,
    };
  }

  async commitImport(
    prismaClient: any,
    tenantId: string,
    hospitalId: string,
    domain: ImportDomain,
    records: any[]
  ): Promise<number> {
    return prismaClient.$transaction(async (prisma: any) => {
    let count = 0;

    switch (domain) {
      case 'patients':
        for (const r of records) {
          const existingPatient = await prisma.patient.findFirst({
            where: { tenantId, mrn: r.mrn },
            select: { id: true },
          });
          if (existingPatient) {
            await prisma.patient.update({
              where: { id: existingPatient.id },
              data: {
                firstName: r.firstName,
                lastName: r.lastName,
                gender: r.gender,
                dateOfBirth: new Date(r.dateOfBirth),
                mobile: r.mobile,
                email: r.email || null,
                bloodGroup: r.bloodGroup || null,
              },
            });
          } else {
            await prisma.patient.create({
              data: {
                tenantId,
                hospitalId,
                mrn: r.mrn,
                firstName: r.firstName,
                lastName: r.lastName,
                gender: r.gender,
                dateOfBirth: new Date(r.dateOfBirth),
                mobile: r.mobile,
                email: r.email || null,
                bloodGroup: r.bloodGroup || null,
              },
            });
          }
          count++;
        }
        break;

      case 'items':
        // Ensure default category and unit exist
        let category = await prisma.productCategory.findFirst({ where: { tenantId } });
        if (!category) {
          category = await prisma.productCategory.create({
            data: { tenantId, name: 'General Supplies', code: 'GEN-SUP' },
          });
        }
        let unit = await prisma.unit.findFirst({ where: { tenantId } });
        if (!unit) {
          unit = await prisma.unit.create({
            data: { tenantId, name: 'Unit / Piece', code: 'PCS' },
          });
        }

        for (const r of records) {
          await prisma.product.upsert({
            where: {
              tenantId_code: {
                tenantId,
                code: r.itemCode,
              },
            },
            update: {
              name: r.name,
              purchasePrice: r.unitPrice,
              sellingPrice: r.unitPrice * 1.25,
            },
            create: {
              tenantId,
              code: r.itemCode,
              name: r.name,
              categoryId: category.id,
              unitId: unit.id,
              purchasePrice: r.unitPrice,
              sellingPrice: r.unitPrice * 1.25,
              reorderLevel: r.reorderLevel || 10,
            },
          });
          count++;
        }
        break;

      case 'tariffs':
        // Find or create default tariff
        let defaultTariff = await prisma.tariff.findFirst({ where: { tenantId } });
        if (!defaultTariff) {
          defaultTariff = await prisma.tariff.create({
            data: {
              tenantId,
              hospitalId,
              code: 'STD-TARIFF',
              name: 'Standard Hospital Tariff',
            },
          });
        }

        for (const r of records) {
          await prisma.tariffRate.upsert({
            where: {
              tariffId_serviceCode: {
                tariffId: defaultTariff.id,
                serviceCode: r.code,
              },
            },
            update: {
              rate: r.standardRate,
            },
            create: {
              tariffId: defaultTariff.id,
              serviceCode: r.code,
              serviceName: r.name,
              rate: r.standardRate,
            },
          });
          count++;
        }
        break;

      case 'staff':
        for (const r of records) {
          // Find or create user
          let user = await prisma.user.findFirst({ where: { tenantId, email: r.email } });
          if (!user) {
            user = await prisma.user.create({
              data: {
                tenantId,
                email: r.email,
                firstName: r.firstName,
                lastName: r.lastName,
                passwordHash: '$argon2id$v=19$m=65536,t=3,p=4$simulatedHash$mock',
              },
            });
          }

          // Upsert employee
          await prisma.employee.upsert({
            where: { employeeCode: r.employeeCode },
            update: {
              designation: r.designation,
            },
            create: {
              tenantId,
              userId: user.id,
              employeeCode: r.employeeCode,
              employmentType: 'FULL_TIME',
              designation: r.designation,
              joiningDate: new Date(),
            },
          });
          count++;
        }
        break;
    }

    return count;
    });
  }

  private getSchemaForDomain(domain: ImportDomain): z.ZodObject<any> {
    switch (domain) {
      case 'patients':
        return PatientImportRowSchema;
      case 'items':
        return ItemImportRowSchema;
      case 'tariffs':
        return TariffImportRowSchema;
      case 'staff':
        return StaffImportRowSchema;
      default:
        throw new Error(`Unsupported import domain: ${domain}`);
    }
  }
}

export const csvImportService = new CsvImportService();
