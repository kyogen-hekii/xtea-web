/** Unit-only, ConditionalNode:251–277 / TypeId:910–924. BLOB is
 * java.sql.Blob, bit is byte[]; values/branch choice do not change compatibility. */
export const incompatibleBlobCases = [
  "CASE WHEN TRUE THEN CAST(X'ff' AS BLOB(1)) ELSE X'00' END",
  "CASE WHEN FALSE THEN CAST(X'ff' AS BLOB(1)) ELSE X'00' END",
  "CASE WHEN TRUE THEN X'ff' ELSE CAST(NULL AS BLOB(1)) END",
  'CASE WHEN TRUE THEN CAST(NULL AS BLOB(1)) ELSE CAST(NULL AS VARCHAR(1) FOR BIT DATA) END',
  "CASE 1 WHEN 1 THEN CAST(X'ff' AS BLOB(1)) ELSE X'00' END",
  "CASE WHEN TRUE THEN NULLIF(X'ff',X'00') ELSE CAST(NULL AS BLOB(1)) END",
  "CASE WHEN TRUE THEN COALESCE(X'ff',X'00') ELSE CAST(NULL AS BLOB(1)) END",
] as const;
