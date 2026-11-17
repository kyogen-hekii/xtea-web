/** Synthetic policy regressions; not original help/sample usage evidence. */
/** Preserve wildcard families/row shape before EXISTS-only compaction. */
export const binaryWildcardRefusals = [
  { sql: 'EXISTS(SELECT DISTINCT * FROM F)', reason: 'binary' },
  { sql: 'EXISTS(SELECT DISTINCT f.* FROM F f)', reason: 'binary' },
  { sql: 'EXISTS((SELECT DISTINCT * FROM F))', reason: 'binary' },
  { sql: 'EXISTS(SELECT * FROM (SELECT DISTINCT * FROM F) d)', reason: 'binary' },
  { sql: 'EXISTS(SELECT DISTINCT * FROM (SELECT ID,B FROM F) d)', reason: 'binary' },
  {
    sql: 'EXISTS(SELECT DISTINCT * FROM (SELECT NULL AS V FROM F UNION ALL SELECT B AS V FROM F) d)',
    reason: 'binary',
  },
  {
    sql: 'EXISTS(SELECT * FROM (SELECT B FROM F) d UNION SELECT * FROM (SELECT B FROM F) e)',
    reason: 'binary',
  },
  {
    sql: 'EXISTS(SELECT * FROM (SELECT B FROM F) d INTERSECT SELECT * FROM (SELECT B FROM F) e)',
    reason: 'binary',
  },
  {
    sql: 'EXISTS(SELECT * FROM (SELECT B FROM F) d EXCEPT SELECT * FROM (SELECT B FROM F) e)',
    reason: 'binary',
  },
  {
    sql: 'EXISTS((SELECT * FROM (SELECT B FROM F) d EXCEPT SELECT * FROM (SELECT B FROM F) e))',
    reason: 'binary',
  },
  {
    sql: 'EXISTS(SELECT * FROM (SELECT B FROM F) d INTERSECT ALL SELECT * FROM (SELECT B FROM F) e)',
    reason: 'binary',
  },
  {
    sql: 'EXISTS(SELECT * FROM (SELECT B FROM F) d EXCEPT ALL SELECT * FROM (SELECT B FROM F) e)',
    reason: 'binary',
  },
  { sql: 'EXISTS(SELECT * FROM F ORDER BY 2)', reason: 'binary' },
  { sql: 'EXISTS(SELECT * FROM F WHERE ID=1 EXCEPT SELECT * FROM F WHERE ID=2)', reason: 'tuple' },
  {
    sql: 'EXISTS((SELECT * FROM F WHERE ID=1) EXCEPT (SELECT * FROM F WHERE ID=2))',
    reason: 'tuple',
  },
  {
    sql: 'EXISTS((SELECT * FROM F WHERE ID=1 EXCEPT SELECT * FROM F WHERE ID=2))',
    reason: 'tuple',
  },
  { sql: 'EXISTS(SELECT f.* FROM F f UNION ALL SELECT g.* FROM F g)', reason: 'tuple' },
  { sql: 'EXISTS(SELECT * FROM (SELECT ID,B FROM F) d EXCEPT SELECT * FROM F)', reason: 'tuple' },
] as const;
/** Route historical R11 byte-order fixtures to explicit final-policy refusals. */
export const orderedBinaryFixture = (sql: string) =>
  /(?:\bB\b|X'[0-9a-f]*')\s*(?:<=|>=|<(?!>)|>|(?:NOT\s+)?BETWEEN)/i.test(sql);
export const binaryOperandRefusals = [
  "B<X'01'",
  "B<=X'01'",
  "B>X'01'",
  "B>=X'01'",
  "B BETWEEN X'01' AND X'0120'",
  "B NOT BETWEEN X'01' AND X'0120'",
  "ID=0 AND B>X'01'",
  'ID=(SELECT ID FROM F ORDER BY B,ID FETCH FIRST ROW ONLY)',
  'EXISTS(SELECT B FROM F ORDER BY B)',
  'EXISTS(SELECT B FROM F ORDER BY 1)',
  'B=(SELECT MIN(B) FROM F)',
  'B=(SELECT MAX(B) FROM F)',
  'ID=(SELECT COUNT(DISTINCT B) FROM F)',
  'EXISTS(SELECT DISTINCT B FROM F)',
  'EXISTS(SELECT B FROM F GROUP BY B)',
  'EXISTS(SELECT B FROM F UNION SELECT B FROM F)',
  'EXISTS(SELECT B FROM F INTERSECT SELECT B FROM F)',
  'EXISTS(SELECT B FROM F EXCEPT SELECT B FROM F)',
  'EXISTS(SELECT B FROM F INTERSECT ALL SELECT B FROM F)',
  'EXISTS(SELECT B FROM F EXCEPT ALL SELECT B FROM F)',
  'EXISTS(SELECT DISTINCT d.V FROM (SELECT NULL AS V FROM F UNION ALL SELECT B AS V FROM F) d)',
  'EXISTS(SELECT d.V FROM (SELECT NULL AS V FROM F UNION ALL SELECT B AS V FROM F) d GROUP BY d.V)',
  'EXISTS(SELECT d.V FROM (SELECT NULL AS V FROM F UNION ALL SELECT B AS V FROM F) d ORDER BY d.V)',
] as const;
export const binaryResolvedComputedRefusals = [
  'LENGTH(B)=1',
  'EXISTS(SELECT LENGTH(d.V) FROM (SELECT NULL AS V FROM F UNION ALL SELECT B AS V FROM F) d)',
  'EXISTS(SELECT COALESCE(d.V,d.V) FROM (SELECT NULL AS V FROM F UNION ALL SELECT B AS V FROM F) d)',
  'EXISTS(SELECT COALESCE(d.V,d.V) FROM (SELECT B AS V FROM F UNION ALL SELECT NULL AS V FROM F) d)',
  'EXISTS(SELECT VALUE(d.V,d.V) FROM (SELECT NULL AS V FROM F UNION ALL SELECT B AS V FROM F) d)',
  'EXISTS(SELECT NULLIF(d.V,d.V) FROM (SELECT NULL AS V FROM F UNION ALL SELECT B AS V FROM F) d)',
  'EXISTS(SELECT CASE WHEN TRUE THEN d.V ELSE d.V END FROM (SELECT NULL AS V FROM F UNION ALL SELECT B AS V FROM F) d)',
  'EXISTS(SELECT COALESCE(d.V,d.V) FROM (SELECT q.V FROM (SELECT NULL AS V FROM F UNION ALL SELECT B AS V FROM F) q) d)',
  'EXISTS(SELECT COALESCE(d.V,d.V) FROM (SELECT NULL AS K,B AS V FROM F) d)',
  "EXISTS(SELECT COALESCE(d.V,d.V) FROM (VALUES(NULL),(X'01')) d(V))",
  "EXISTS(SELECT COALESCE(d.V,d.V) FROM (VALUES(X'01'),(NULL)) d(V))",
  "EXISTS(SELECT COALESCE(d.V,d.V) FROM (SELECT NULL AS V FROM F UNION ALL VALUES(X'01')) d)",
] as const;
