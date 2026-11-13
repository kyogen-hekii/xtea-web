import reference from '../../docs/inventory/driver-batch-dispatch-1113b-reference.json';
import { o09NativeBatch } from './o09-native-batch';
export { reference as batchDispatchReference };
export type BatchDispatchCase = (typeof reference.binary.batchDispatchOutcomes)[number];
export function o09BatchDispatch(imported: boolean, item: BatchDispatchCase) {
  const f = o09NativeBatch(imported, item);
  f.caller.scripts[0]!.text =
    (item.checkpoint
      ? "var keep=instance.createTableOperator('Insert','BATCH_PENDING');keep.setValueOf('ID',1);keep.execute();instance.commit();var pending=instance.createTableOperator('Insert','BATCH_PENDING');pending.setValueOf('ID',2);pending.execute();"
      : '') +
    `instance.callFunction('${f.batch.id}');instance.returnMap.put('CALLER_AFTER','yes');instance.rollback();`;
  return f;
}
/** Exact declared decimal/integer lexemes, never Number-rounding a decimal string. */
export function dispatchLogical(rows: Record<string, unknown>[]) {
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => {
        if (value === null || !['ID', 'AMOUNT', 'TOTAL'].includes(key)) return [key, value];
        const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(String(value));
        if (!match) throw Error('Invalid logical numeric');
        const integral = BigInt(match[2]!).toString(),
          fraction = (match[3] ?? '').replace(/0+$/, '');
        const text = integral + (fraction ? '.' + fraction : '');
        return [key, (match[1] === '-' && text !== '0' ? '-' : '') + text];
      }),
    ),
  );
}
