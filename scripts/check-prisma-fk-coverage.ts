import fs from 'fs';
import path from 'path';
import {
  MODEL_FK_POLICIES,
  MODEL_RELATION_TARGETS,
  PARENT_OWNERSHIP_PATH,
  GLOBAL_OR_PLATFORM_MODELS,
} from '../packages/database/src/tenancy';

const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_SCHEMA_PATH = path.join(ROOT_DIR, 'packages', 'database', 'prisma', 'schema.prisma');
const DEFAULT_DOC_PATH = path.join(ROOT_DIR, 'docs', 'compliance', 'MODEL_TENANT_CLASSIFICATION.md');

export interface ParsedModel {
  name: string;
  hasDirectTenantId: boolean;
  fkRelations: Array<{ fkField: string; targetModel: string }>;
  relationFields: Array<{ fieldName: string; targetModel: string }>;
}

/**
 * Parses Prisma schema text supporting both single-line and multiline field/@relation declarations.
 */
export function parsePrismaSchema(schemaText: string): ParsedModel[] {
  const models: ParsedModel[] = [];
  const rawModels: Array<{ name: string; body: string }> = [];
  const modelNames = new Set<string>();

  const modelRegex = /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm;
  let match: RegExpExecArray | null;
  while ((match = modelRegex.exec(schemaText)) !== null) {
    modelNames.add(match[1]);
    rawModels.push({ name: match[1], body: match[2] });
  }

  for (const raw of rawModels) {
    // Strip // line comments before joining multiline attributes
    const cleanedLines = raw.body
      .split(/\r?\n/)
      .map((line) => line.replace(/\/\/.*$/, '').trim())
      .filter((line) => line.length > 0 && !line.startsWith('@@'));

    // Reconstruct logical field declarations: a new field starts with `identifier Type`
    const logicalFields: string[] = [];
    for (const line of cleanedLines) {
      if (/^\w+\s+\w+/.test(line) && !line.startsWith('fields:') && !line.startsWith('references:')) {
        logicalFields.push(line);
      } else if (logicalFields.length > 0) {
        logicalFields[logicalFields.length - 1] += ' ' + line;
      }
    }

    let hasDirectTenantId = false;
    const fkRelations: Array<{ fkField: string; targetModel: string }> = [];
    const relationFields: Array<{ fieldName: string; targetModel: string }> = [];

    for (const fieldDecl of logicalFields) {
      if (/^tenantId\s+String\b/.test(fieldDecl)) {
        hasDirectTenantId = true;
      }

      const typeMatch = fieldDecl.match(/^(\w+)\s+(\w+)(\[\]|\?)?/);
      if (!typeMatch) continue;
      const fieldName = typeMatch[1];
      const targetModel = typeMatch[2];

      if (modelNames.has(targetModel)) {
        relationFields.push({ fieldName, targetModel });
      }

      const relMatch = fieldDecl.match(/@relation\s*\(([\s\S]*?)\)/);
      if (relMatch) {
        const relBody = relMatch[1];
        const fieldsMatch = relBody.match(/fields:\s*\[([^\]]+)\]/s);
        if (fieldsMatch) {
          const fkFields = fieldsMatch[1]
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          for (const fkField of fkFields) {
            fkRelations.push({ fkField, targetModel });
          }
        }
      }
    }

    models.push({ name: raw.name, hasDirectTenantId, fkRelations, relationFields });
  }

  return models;
}

export interface CoverageValidationInput {
  models: ParsedModel[];
  fkPolicies: Record<string, Record<string, string>>;
  relationTargets: Record<string, Record<string, string>>;
  parentOwnershipPath: Record<string, any>;
  globalModels: Set<string>;
  docText?: string;
}

export interface CoverageValidationResult {
  passed: boolean;
  totalModels: number;
  totalFkRelations: number;
  totalRelationFields: number;
  errors: string[];
}

export function validateSchemaCoverage(input: CoverageValidationInput): CoverageValidationResult {
  const errors: string[] = [];
  const modelMap = new Map(input.models.map((m) => [m.name, m]));

  for (const model of input.models) {
    const isGlobal = input.globalModels.has(model.name);
    const hasParent = Boolean(input.parentOwnershipPath[model.name]);
    const isDirect = model.hasDirectTenantId && !isGlobal && !hasParent;

    const classificationCount =
      (isGlobal ? 1 : 0) + (hasParent ? 1 : 0) + (isDirect ? 1 : 0);

    if (classificationCount === 0) {
      errors.push(`Unclassified model "${model.name}": must be global, parent-owned, or direct tenant-owned.`);
    } else if (classificationCount > 1) {
      errors.push(
        `Ambiguous classification for "${model.name}": matched multiple ownership categories.`
      );
    }

    // 1. Validate scalar FK policies
    const policy = input.fkPolicies[model.name] || {};
    const expectedFks = new Map<string, string>();
    for (const rel of model.fkRelations) {
      if (expectedFks.has(rel.fkField) && expectedFks.get(rel.fkField) !== rel.targetModel) {
        errors.push(`Conflicting FK declaration on ${model.name}.${rel.fkField}`);
      }
      expectedFks.set(rel.fkField, rel.targetModel);
    }

    for (const [fkField, targetModel] of expectedFks.entries()) {
      const configured = policy[fkField];
      if (!configured) {
        errors.push(`Missing MODEL_FK_POLICIES entry: ${model.name}.${fkField} -> ${targetModel}`);
      } else if (configured !== targetModel) {
        errors.push(
          `Mismatched MODEL_FK_POLICIES target for ${model.name}.${fkField}: expected ${targetModel}, got ${configured}`
        );
      }
    }

    for (const configuredFk of Object.keys(policy)) {
      if (!expectedFks.has(configuredFk)) {
        errors.push(
          `Stale MODEL_FK_POLICIES entry: ${model.name}.${configuredFk} does not exist in Prisma schema`
        );
      }
    }

    // 2. Validate nested relation target mappings
    const relMap = input.relationTargets[model.name] || {};
    const expectedRels = new Map<string, string>();
    for (const rf of model.relationFields) {
      expectedRels.set(rf.fieldName, rf.targetModel);
    }

    for (const [fieldName, targetModel] of expectedRels.entries()) {
      const configured = relMap[fieldName];
      if (!configured) {
        errors.push(
          `Missing MODEL_RELATION_TARGETS entry: ${model.name}.${fieldName} -> ${targetModel}`
        );
      } else if (configured !== targetModel) {
        errors.push(
          `Mismatched MODEL_RELATION_TARGETS target for ${model.name}.${fieldName}: expected ${targetModel}, got ${configured}`
        );
      }
    }

    for (const configuredField of Object.keys(relMap)) {
      if (!expectedRels.has(configuredField)) {
        errors.push(
          `Stale MODEL_RELATION_TARGETS entry: ${model.name}.${configuredField} does not exist in Prisma schema`
        );
      }
    }
  }

  // Detect stale models in policies or relationTargets
  for (const m of Object.keys(input.fkPolicies)) {
    if (!modelMap.has(m)) errors.push(`Stale model in MODEL_FK_POLICIES: ${m}`);
  }
  for (const m of Object.keys(input.relationTargets)) {
    if (!modelMap.has(m)) errors.push(`Stale model in MODEL_RELATION_TARGETS: ${m}`);
  }

  // 3. Validate structured documentation sections
  if (input.docText !== undefined) {
    const globalSection = input.docText.split('## 2.')[0] || '';
    for (const g of input.globalModels) {
      const rowRegex = new RegExp(`\\|\\s*\`${g}\`\\s*\\|[^|]+\\|[^|]{15,}\\|`);
      if (!rowRegex.test(globalSection)) {
        errors.push(
          `Global model "${g}" lacks a documented reason row in section 1 of MODEL_TENANT_CLASSIFICATION.md`
        );
      }
    }
    for (const model of input.models) {
      if (!input.docText.includes(`\`${model.name}\``)) {
        errors.push(`Model "${model.name}" missing from MODEL_TENANT_CLASSIFICATION.md`);
      }
    }
  }

  return {
    passed: errors.length === 0,
    totalModels: input.models.length,
    totalFkRelations: input.models.reduce((acc, m) => acc + m.fkRelations.length, 0),
    totalRelationFields: input.models.reduce((acc, m) => acc + m.relationFields.length, 0),
    errors,
  };
}

function main() {
  const schemaText = fs.readFileSync(DEFAULT_SCHEMA_PATH, 'utf8');
  const docText = fs.existsSync(DEFAULT_DOC_PATH)
    ? fs.readFileSync(DEFAULT_DOC_PATH, 'utf8')
    : '';
  const models = parsePrismaSchema(schemaText);

  const result = validateSchemaCoverage({
    models,
    fkPolicies: MODEL_FK_POLICIES,
    relationTargets: MODEL_RELATION_TARGETS,
    parentOwnershipPath: PARENT_OWNERSHIP_PATH,
    globalModels: GLOBAL_OR_PLATFORM_MODELS,
    docText,
  });

  console.log(`Total Prisma models parsed: ${result.totalModels}`);
  console.log(`Total @relation FK entries: ${result.totalFkRelations}`);
  console.log(`Total nested relation fields: ${result.totalRelationFields}`);

  if (!result.passed) {
    console.error('Prisma FK & Relation Coverage Errors:');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log('ALL Prisma models, FK policies, nested relation targets, and docs are 100% covered.');
}

if (require.main === module) {
  main();
}
