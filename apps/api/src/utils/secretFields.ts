/** Fields that must never leave the server, whatever a route happens to load from the database. */
const SECRET_FIELDS = new Set(['passwordHash', 'tokenHash', 'secretEncrypted', 'recoveryCodeHashes']);

/**
 * Express "json replacer": drops secret fields from every JSON reply, at any depth.
 * The audit log's own '[REDACTED]' marker stays, so a reviewer still sees that a password changed.
 */
export function stripSecretFields(key: string, value: unknown): unknown {
  return SECRET_FIELDS.has(key) && value !== '[REDACTED]' ? undefined : value;
}
