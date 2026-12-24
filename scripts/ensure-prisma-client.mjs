/**
 * Runs before `npm run dev`. The database client in node_modules is built from schema.prisma, and a
 * `git pull` does not rebuild it. With an old client, screens fail with "Unknown field ... for select
 * statement". This compares the two and rebuilds the client only when the schema has changed.
 */
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const schemaFile = path.join(root, 'packages/database/prisma/schema.prisma');
const clientSchemaFile = path.join(root, 'node_modules/.prisma/client/schema.prisma');

const read = (file) => {
  try {
    return readFileSync(file, 'utf8').replace(/\s+/g, '');
  } catch {
    return null;
  }
};
const isCurrent = () => read(clientSchemaFile) === read(schemaFile);

if (!isCurrent()) {
  console.log('[database client] schema.prisma has changed: rebuilding the client...');
  try {
    execSync('npm run db:generate --workspace=@enterprise-hms/database', { cwd: root, stdio: 'inherit' });
  } catch {
    // Reported below
  }
  if (!isCurrent()) {
    console.error(
      '\n[database client] Could not rebuild it. If HMS is already running in another window, stop it there and start again.\n'
    );
    process.exit(1);
  }
}
