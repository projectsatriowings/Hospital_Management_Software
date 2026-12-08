import fs from 'fs';
import path from 'path';
import {
  MODEL_FK_POLICIES,
  PARENT_OWNERSHIP_PATH,
  GLOBAL_OR_PLATFORM_MODELS,
} from '../packages/database/src/tenancy';

const ROOT_DIR = path.resolve(__dirname, '..');
const SCHEMA_PATH = path.join(ROOT_DIR, 'packages', 'database', 'prisma', 'schema.prisma');
const DOC_PATH = path.join(ROOT_DIR, 'docs', 'compliance', 'MODEL_TENANT_CLASSIFICATION.md');

interface ParsedModel {
  name: string;
  hasDirectTenantId: boolean;
  relations: Array<{ fkField: string; targetModel: string }>;
}

function parsePrismaSchema(schemaText: string): ParsedModel[] {
  const models: ParsedModel[] = [];
  const modelRegex = /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm;
  let match: RegExpExecArray | null;

  while ((match = modelRegex.exec(schemaText)) !== null) {
    const modelName = match[1];
    const body = match[2];
    const lines = body.split(/\r?\n/);

    let hasDirectTenantId = false;
    const relations: Array<{ fkField: string; targetModel: string }> = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('//') || line.startsWith('@@')) continue;

      if (/^tenantId\s+String\b/.test(line)) {
        hasDirectTenantId = true;
      }

      if (line.includes('@relation(') && line.includes('fields:')) {
        const typeMatch = line.match(/^\w+\s+(\w+)[\?\[]?/);
        const fieldsMatch = line.match(/fields:\s*\[([^\]]+)\]/);
        if (typeMatch && fieldsMatch) {
          const targetModel = typeMatch[1];
          const fkFields = fieldsMatch[1]
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          for (const fkField of fkFields) {
            relations.push({ fkField, targetModel });
          }
        }
      }
    }

    models.push({ name: modelName, hasDirectTenantId, relations });
  }

  return models;
}

function main() {
  const schemaText = fs.readFileSync(SCHEMA_PATH, 'utf8');
  const models = parsePrismaSchema(schemaText);

  const missingFkEntries: string[] = [];
  const mismatchedFkEntries: string[] = [];
  const unclassifiedModels: string[] = [];

  for (const model of models) {
    const isGlobal = GLOBAL_OR_PLATFORM_MODELS.has(model.name);
    const hasParentPath = Boolean(PARENT_OWNERSHIP_PATH[model.name]);
    if (!isGlobal && !hasParentPath && !model.hasDirectTenantId) {
      unclassifiedModels.push(model.name);
    }

    const policy = MODEL_FK_POLICIES[model.name] || {};
    for (const rel of model.relations) {
      const configuredTarget = policy[rel.fkField];
      if (!configuredTarget) {
        missingFkEntries.push(`${model.name}.${rel.fkField} -> ${rel.targetModel}`);
      } else if (configuredTarget !== rel.targetModel) {
        mismatchedFkEntries.push(
          `${model.name}.${rel.fkField}: expected ${rel.targetModel}, got ${configuredTarget}`
        );
      }
    }
  }

  const missingFromDocs: string[] = [];
  if (fs.existsSync(DOC_PATH)) {
    const docText = fs.readFileSync(DOC_PATH, 'utf8');
    for (const model of models) {
      if (!docText.includes(`\`${model.name}\``)) {
        missingFromDocs.push(model.name);
      }
    }
  } else {
    missingFromDocs.push('MODEL_TENANT_CLASSIFICATION.md not found');
  }

  console.log(`Total Prisma models parsed: ${models.length}`);
  console.log(
    `Total @relation FK entries: ${models.reduce((acc, m) => acc + m.relations.length, 0)}`
  );

  let failed = false;
  if (unclassifiedModels.length > 0) {
    failed = true;
    console.error('Unclassified models (not global, no parent path, no tenantId):', unclassifiedModels);
  }
  if (missingFkEntries.length > 0) {
    failed = true;
    console.error('Missing MODEL_FK_POLICIES entries:', missingFkEntries);
  }
  if (mismatchedFkEntries.length > 0) {
    failed = true;
    console.error('Mismatched MODEL_FK_POLICIES entries:', mismatchedFkEntries);
  }
  if (missingFromDocs.length > 0) {
    failed = true;
    console.error('Models missing from MODEL_TENANT_CLASSIFICATION.md:', missingFromDocs);
  }

  if (failed) {
    process.exit(1);
  }
  console.log('ALL Prisma models, FK policies, and classification docs are 100% covered.');
}

main();
