/** Synthetic join/output-order cases, never original sample-usage evidence. */
export const wildcardOrderFields = {
  F: [
    ['B', 'BINARY'],
    ['ID', 'INTEGER'],
    ['K', 'INTEGER'],
    ['A', 'VARCHAR'],
  ],
  G: [
    ['K', 'INTEGER'],
    ['ID', 'INTEGER'],
    ['Z', 'VARCHAR'],
  ],
  H: [
    ['K', 'INTEGER'],
    ['W', 'VARCHAR'],
  ],
} as const;
export const wildcardOrderRefusals = [
  { sql: 'EXISTS(SELECT * FROM F JOIN G USING(ID) ORDER BY 2)', reason: 'binary' },
  { sql: 'EXISTS(SELECT * FROM F LEFT JOIN G USING(ID) ORDER BY 2)', reason: 'binary' },
  { sql: 'EXISTS(SELECT * FROM F RIGHT JOIN G USING(ID) ORDER BY 2)', reason: 'binary' },
  { sql: 'EXISTS(SELECT * FROM F NATURAL JOIN (SELECT ID FROM G) d ORDER BY 2)', reason: 'binary' },
  { sql: 'EXISTS(SELECT * FROM F NATURAL JOIN G ORDER BY 3)', reason: 'binary' },
  { sql: 'EXISTS(SELECT * FROM F JOIN G USING(K,ID) ORDER BY 3)', reason: 'binary' },
  {
    sql: 'EXISTS(SELECT * FROM F JOIN G USING(ID,K) JOIN H USING(K) ORDER BY 3)',
    reason: 'binary',
  },
  { sql: 'EXISTS(SELECT * FROM F f JOIN G g USING(ID,K),H h ORDER BY 3)', reason: 'binary' },
  { sql: 'EXISTS((SELECT * FROM F JOIN G USING(ID) ORDER BY 2))', reason: 'binary' },
  { sql: 'EXISTS(SELECT F.* FROM F JOIN G USING(ID) ORDER BY 1)', reason: 'binary' },
  { sql: 'EXISTS(SELECT 0 AS ZERO,* FROM F JOIN G USING(ID) ORDER BY 3)', reason: 'binary' },
  {
    sql: 'EXISTS(SELECT * FROM F a CROSS JOIN F b ORDER BY ID OFFSET 1 ROW FETCH FIRST ROW ONLY)',
    reason: 'ambiguous',
  },
  { sql: 'EXISTS(SELECT a.*,b.* FROM F a CROSS JOIN F b ORDER BY ID)', reason: 'ambiguous' },
  {
    sql: 'EXISTS(SELECT a.ID AS SORT,b.ID AS SORT FROM F a CROSS JOIN F b ORDER BY SORT)',
    reason: 'ambiguous',
  },
  {
    sql: 'EXISTS(SELECT a.ID+1 AS SORT,b.ID+1 AS SORT FROM F a CROSS JOIN F b ORDER BY SORT)',
    reason: 'ambiguous',
  },
  { sql: 'EXISTS(SELECT * FROM F JOIN G USING(ID) ORDER BY K)', reason: 'ambiguous' },
] as const;
export const wildcardOrderControls = [
  'EXISTS(SELECT * FROM F a CROSS JOIN F b ORDER BY a.ID OFFSET 1 ROW FETCH FIRST ROW ONLY)',
  'EXISTS(SELECT * FROM F a CROSS JOIN F b ORDER BY b.ID OFFSET 1 ROW FETCH FIRST ROW ONLY)',
  'EXISTS(SELECT a.ID AS ID,a.ID AS ID FROM F a ORDER BY ID)',
  'EXISTS(SELECT a.*,a.ID FROM F a ORDER BY ID)',
  'EXISTS(SELECT a.ID+1 AS SORT,a.ID+1 AS SORT FROM F a ORDER BY SORT)',
  'EXISTS(SELECT 1 AS SORT,1 AS SORT FROM F ORDER BY SORT)',
  'EXISTS(SELECT * FROM F JOIN G USING(ID) ORDER BY 1)',
  'EXISTS(SELECT * FROM F NATURAL JOIN G ORDER BY 1)',
  'EXISTS(SELECT * FROM F NATURAL JOIN G ORDER BY 2)',
  'EXISTS(SELECT * FROM F JOIN G USING(K,ID) ORDER BY 1)',
  'EXISTS(SELECT F.* FROM F JOIN G USING(ID) ORDER BY F.ID)',
  'EXISTS(SELECT F.* FROM F JOIN G USING(ID,K) ORDER BY 2)',
  'EXISTS(SELECT * FROM F f,G g JOIN H h USING(K) ORDER BY 2)',
  'EXISTS((SELECT * FROM F JOIN G USING(ID) ORDER BY 1))',
] as const;
