/** Synthetic counterexamples, not evidence of original help/sample usage. */
/** Historical fixture routing only (never production): these suites declare B
 * as binary. Preserve former success cases as explicit new-policy refusals. */
export function computedBinaryFixture(sql: string): boolean {
  return (
    /\bLENGTH\s*\(\s*(?:B\b|X')/i.test(sql) ||
    /\bAS\s+(?:CHAR|VARCHAR|LONG\s+VARCHAR)[^)]*\)\s*FOR\s+BIT\s+DATA|\bAS\s+LONG\s+VARCHAR\s+FOR\s+BIT\s+DATA|\bAS\s+BLOB\b/i.test(
      sql,
    ) ||
    (/\bX'|\bB\b/.test(sql) &&
      (/\|\|/.test(sql) ||
        /\b(?:COALESCE|NULLIF|VALUE|CONCAT)\s*\(\s*(?:B\b|NULL\s*,\s*X'|X')/i.test(sql) ||
        /\bTHEN\s+(?:B\b|X')/i.test(sql)))
  );
}
export const computedBinaryExpressions = [
  "B||X'00'",
  'CAST(B AS CHAR(8) FOR BIT DATA)',
  'CAST(B AS VARCHAR(8) FOR BIT DATA)',
  'CAST(B AS LONG VARCHAR FOR BIT DATA)',
  'CAST(B AS BLOB(8))',
  "CAST(X'01' AS CHAR(1) FOR BIT DATA)",
  'CAST(NULL AS VARCHAR(8) FOR BIT DATA)',
  'CASE WHEN ID=1 THEN B ELSE B END',
  'COALESCE(B,B)',
  'VALUE(B,B)',
  'NULLIF(B,B)',
  "NULLIF(CAST(X'01' AS VARCHAR(3000) FOR BIT DATA)||CAST(X'02' AS VARCHAR(3000) FOR BIT DATA),X'0102')",
  "CASE WHEN ID=1 THEN CAST(X'01' AS CHAR(1) FOR BIT DATA) ELSE CAST(X'0120' AS CHAR(2) FOR BIT DATA) END",
  "CASE WHEN TRUE THEN X'01' ELSE X'02' END",
  "COALESCE(NULL,X'01')",
] as const;
