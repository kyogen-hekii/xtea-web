import { z } from 'zod';
import type { SqlDefault } from './sql-ddl';
import { SQL_LOCALE_PROFILES, sqlLocaleProfileTerritory } from './sql-locale-profile';

// SQL identifiers are values here, not fragments of executable SQL. Preserve case
// and embedded quotes; Derby's external authorization identifier has already
// been normalized by the owner. Never normalize it using the Web principal.
const identifier = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => {
    try {
      encodeURIComponent(value);
    } catch {
      return false;
    }
    return ![...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
  }, 'SQL識別子には有効なUnicodeを指定し、制御文字は使わないでください。');
export const sqlCompatibilityContextSchema = z
  .object({
    version: z.literal(1),
    connectionUser: identifier,
    currentSchema: identifier.optional(),
    sqlAuthorization: z.boolean(),
    currentRole: identifier.nullable(),
    // A missing profile preserves the original identity-only v1 contract.
    // Profiles name the Java-version patterns, calendar and fixed UTC zone;
    // the territory cannot be selected independently of its implementation.
    territory: z.enum(['en_US', 'ja_JP']).nullable(),
    formatProfile: z.enum(SQL_LOCALE_PROFILES).nullable(),
  })
  .strict()
  .transform((value) => ({ ...value, currentSchema: value.currentSchema ?? value.connectionUser }))
  .superRefine((value, ctx) => {
    const expected =
      value.formatProfile === null ? null : sqlLocaleProfileTerritory(value.formatProfile);
    if (value.territory !== expected)
      ctx.addIssue({
        code: 'custom',
        path: ['formatProfile'],
        message: 'territoryとformat/calendar profileの組合せが不正です。',
      });
    if (!value.sqlAuthorization && value.currentRole !== null)
      ctx.addIssue({
        code: 'custom',
        path: ['currentRole'],
        message: 'SQL authorization無効時にはroleを設定できません。',
      });
  });
export type SqlCompatibilityContext = z.infer<typeof sqlCompatibilityContextSchema>;
export const sqlContextWriteSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    context: sqlCompatibilityContextSchema.nullable(),
    confirmed: z.literal(true),
  })
  .strict();
export type SqlConnectionRegister =
  | 'USER'
  | 'CURRENT_USER'
  | 'SESSION_USER'
  | 'CURRENT SCHEMA'
  | 'CURRENT SQLID'
  | 'CURRENT_ROLE';
/** SpecialFunctionNode:153–185; GenericLanguageConnectionContext:2177–2179,
 * 2201–2218,3561–3570. CURRENT_ROLE returns a delimited SQL identifier, not
 * its raw role name. No role is SQL NULL. Roles-off is an error even if NULL. */
export function sqlConnectionRegister(
  name: string,
  context?: SqlCompatibilityContext | null,
): string | null {
  if (!context)
    throw new Error(
      'D15: SQL接続identity/schema/roleの明示的なcontextが未設定です。Web利用者やSQLiteのmainを代用しません。',
    );
  switch (name.toUpperCase()) {
    case 'USER':
    case 'CURRENT_USER':
    case 'SESSION_USER':
      return context.connectionUser;
    case 'CURRENT SCHEMA':
    case 'CURRENT SQLID':
      return context.currentSchema;
    case 'CURRENT_ROLE':
      if (!context.sqlAuthorization)
        throw new Error('CURRENT_ROLE: SQL authorizationが無効なのでrolesは使用できません。');
      return context.currentRole === null
        ? null
        : '"' + context.currentRole.replaceAll('"', '""') + '"';
    default:
      throw new Error('未対応のSQL接続registerです: ' + name);
  }
}
/** Local compiler annotation only, never persisted in authored definitions. */
export function bindSqlCompatibilityContext(
  node: SqlDefault,
  context?: SqlCompatibilityContext | null,
): SqlDefault {
  return {
    ...node,
    ...(context ? { sqlContext: context } : {}),
    ...(context?.formatProfile && !node.nativeContext
      ? {
          nativeContext: {
            calendarProfile: { kind: 'fixed-offset' as const, offsetMilliseconds: 0 },
            currentDateSQL: 'CURRENT_DATE',
          },
        }
      : {}),
    ...('args' in node
      ? { args: node.args.map((arg) => bindSqlCompatibilityContext(arg, context)) }
      : {}),
  };
}

/** Imported connection metadata is only a candidate. Deliberately return no
 * password, URL credentials or inferred identity/territory. Session:619–622,
 * 697–702; System.HTML:72. URLs can carry passwords, so expose the JDBC
 * subprotocol and named nonsecret settings only, never the original string. */
export function sqlContextCandidates(
  documents: readonly { id: string; attributes: Record<string, string> }[],
) {
  return documents.flatMap((document) => {
    const user = document.attributes.DatabaseUser;
    const url = document.attributes.DatabaseName;
    if (!user && !url) return [];
    const territory = /(?:^|;)territory=([^;]*)/i.exec(url ?? '')?.[1];
    const urlUser = /(?:^|;)user=([^;]*)/i.exec(url ?? '')?.[1];
    const authorization = /(?:^|;)sqlAuthorization=(true|false)(?:;|$)/i.exec(url ?? '')?.[1];
    const protocol = /^jdbc:([a-z0-9]+):/i.exec(url ?? '')?.[1];
    return [
      {
        document: document.id,
        ...(user ? { connectionUser: user } : {}),
        ...(urlUser ? { urlUser } : {}),
        ...(protocol ? { protocol } : {}),
        ...(territory ? { territory } : {}),
        ...(authorization ? { sqlAuthorization: authorization.toLowerCase() === 'true' } : {}),
        requiresConfirmation: true as const,
      },
    ];
  });
}
