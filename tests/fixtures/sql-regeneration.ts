/** Unit-only query-graph matrix. Not browser support or application content. */
export function regenerableQueryCases(table: string, payload: string) {
  const row = '(VALUES(' + payload + '))';
  return [
    ['VALUES bound', 'K>=0 AND ID=' + row, [1]],
    ['nested scalar VALUES', 'ID=(VALUES(' + row + '))', [1]],
    ['scalar SELECT', 'ID=(SELECT ' + payload + ' FROM ' + table + ' s WHERE s.ID=1)', [1]],
    [
      'correlated scalar SELECT',
      'ID=(SELECT ' + payload + ' FROM (VALUES(1)) s(N) WHERE s.N=ID)',
      [1],
    ],
    ['searched wrapper', 'ID=(VALUES(CASE WHEN 1=1 THEN ' + payload + ' ELSE 2 END))', [1]],
    ['IN subquery', 'ID IN ' + row, [1]],
    ['multi-row VALUES', 'ID IN (VALUES(' + payload + '),(1))', [1]],
    ['DISTINCT output', 'ID IN (SELECT DISTINCT ' + payload + ' FROM ' + table + ' s)', [1]],
    ['right set operand', 'ID IN (VALUES(1) UNION VALUES(' + payload + '))', [1]],
    ['NOT IN subquery', 'ID NOT IN ' + row, [2]],
    ['ANY subquery', 'ID=ANY' + row, [1]],
    ['SOME subquery', 'ID=SOME' + row, [1]],
    ['ALL subquery', 'ID=ALL' + row, [1]],
    ['EXISTS projection', 'EXISTS ' + row, [1, 2]],
    ['NOT EXISTS projection', 'NOT EXISTS ' + row, []],
    ['derived VALUES column', 'ID=(SELECT d.N FROM ' + row + ' d(N))', [1]],
    [
      'derived SELECT column',
      'ID=(SELECT d.N FROM (SELECT ' + payload + ' AS N FROM ' + table + ' s WHERE s.ID=1) d)',
      [1],
    ],
    ['nested derived column', 'ID=(SELECT e.N FROM (SELECT d.N FROM ' + row + ' d(N)) e)', [1]],
    ['computed input slot', 'ID=(SELECT ABS(d.N) FROM ' + row + ' d(N))', [1]],
    ['aggregate input slot', 'ID=(SELECT ABS(MIN(' + payload + ')) FROM ' + table + ' s)', [1]],
    [
      'joined derived column',
      'ID IN (SELECT d.N FROM ' + row + ' d(N) CROSS JOIN ' + table + ' s)',
      [1],
    ],
    [
      'grouped FROM derived column',
      'ID IN (SELECT d.N FROM (' + table + ' s CROSS JOIN ' + row + ' d(N)))',
      [1],
    ],
    [
      'unused derived output',
      'ID IN (SELECT d.N FROM (SELECT 1 AS N,' + payload + ' AS UNUSED FROM ' + table + ' s) d)',
      [1],
    ],
    ['query WHERE', 'ID IN (SELECT s.ID FROM ' + table + ' s WHERE (' + payload + ')=1)', [1, 2]],
    [
      'query JOIN ON',
      'ID IN (SELECT s.ID FROM ' +
        table +
        ' s JOIN ' +
        table +
        ' t ON s.ID=t.ID AND (' +
        payload +
        ')=1)',
      [1, 2],
    ],
    [
      'query GROUP BY',
      'ID=(SELECT MIN(s.ID) FROM ' + table + ' s GROUP BY (' + payload + '))',
      [1],
    ],
    [
      'query HAVING',
      'ID IN (SELECT s.ID FROM ' + table + ' s GROUP BY s.ID HAVING (' + payload + ')=1)',
      [1, 2],
    ],
    [
      'query ORDER BY/paging',
      'ID=(SELECT s.ID FROM ' +
        table +
        ' s ORDER BY (' +
        payload +
        '),s.ID FETCH FIRST 1 ROW ONLY)',
      [1],
    ],
    ['wrapped query/paging', 'ID IN (' + row + ' ORDER BY 1 FETCH FIRST 1 ROW ONLY)', [1]],
    ...['UNION', 'UNION ALL', 'INTERSECT', 'INTERSECT ALL', 'EXCEPT', 'EXCEPT ALL'].map(
      (operator) =>
        [
          'set ' + operator,
          'ID IN (VALUES(' + payload + ') ' + operator + ' VALUES(1))',
          operator.startsWith('EXCEPT') ? [] : [1],
        ] as const,
    ),
  ] as const;
}
export const regenerationPayloads = {
  cleared: 'CASE 2 WHEN 2 THEN 1 ELSE 2 END',
  volatile: 'SYSFUN.RANDOM()',
  shielded: 'NULLIF(CASE 2 WHEN 2 THEN 1 ELSE 2 END,0)',
  ordinary: 'CASE WHEN 2=2 THEN 1 ELSE 2 END',
} as const;
