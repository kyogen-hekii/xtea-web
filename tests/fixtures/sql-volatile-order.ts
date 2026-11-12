/** Unit-only D16(a) category-1 policy vectors; source is
 * BinaryOperatorNode:536–583, not a random sequence observed in the Web. */
const char = (call: string) => 'CAST(CHAR(' + call + ') AS LONG VARCHAR)';
const bits = (call: string) => '(CASE WHEN ' + call + "<0.5 THEN X'01' ELSE X'02' END)";
export const multipleVolatilePredicates = [
  '(' + char('SYSFUN.RANDOM()') + '||' + char('SYSFUN.RANDOM()') + ") LIKE '0.7%'",
  '(' + char('RANDOM()') + '||' + char('RAND(1)') + ") LIKE '0.7%'",
  'LENGTH(' + bits('SYSFUN.RANDOM()') + '||' + bits('SYSFUN.RAND(1)') + ')=2',
  'SYSFUN.RANDOM()-SYSFUN.RAND(1)>0',
  'SYSFUN.RANDOM()<SYSFUN.RAND(1)',
  'SYSFUN.RANDOM()>=0 AND SYSFUN.RAND(1)<1',
  'CASE WHEN FALSE THEN SYSFUN.RANDOM() ELSE SYSFUN.RAND(1) END>=0',
  'SYSFUN.RAND(INTEGER(SYSFUN.RANDOM()*2))>=0',
  'SYSFUN.RAND(1)+SYSFUN.RAND(1)>=0',
  'LOCATE(CHAR(SYSFUN.RANDOM()),CHAR(SYSFUN.RAND(1)))>=0',
  'SYSFUN.RANDOM()+SYSFUN.RAND(1)+SYSFUN.RANDOM()>0',
  'CASE WHEN SYSFUN.RANDOM()<0.5 THEN INTEGER(SYSFUN.RAND(1)) ELSE 0 END=0',
] as const;
export const singleVolatilePredicates = [
  'LENGTH(' + char('SYSFUN.RANDOM()') + "||CAST('' AS LONG VARCHAR))>0",
  'LENGTH(' + bits('SYSFUN.RANDOM()') + "||X'03')=2",
  'SYSFUN.RANDOM()>=0',
  'SYSFUN.RAND(7)>=0',
  'CASE WHEN FALSE THEN SYSFUN.RANDOM() ELSE 0 END=0',
  "CASE WHEN SYSFUN.RANDOM()>=0 THEN LENGTH('SYSFUN.RANDOM() RAND(1)') ELSE 0 END>0",
  'YEAR(CURRENT_DATE)=YEAR(CURRENT_DATE)',
  'CASE WHEN YEAR(CURRENT_DATE)>0 THEN SYSFUN.RANDOM() ELSE 0 END>=0',
  'CASE 2 WHEN SYSFUN.RANDOM() THEN 1 WHEN 2 THEN 2 ELSE 3 END=2',
] as const;
export const volatileDefault = (predicate: string) =>
  'DATE(CASE WHEN ' + predicate + ' THEN 1 ELSE 2 END)';
