import { numberKey } from './application-sql';
import { javaDoubleString } from '@xtea/model';
import { registerDerbyPredicateFunctions } from './application-derby-compare';
import { sqlNativeFunctionSource } from './sql-native-functions';
import { registerDerbyQueryAggregates } from './sql-query-aggregates';
import {
  parseExactDecimal,
  formatExactDecimal,
  exactDecimalOperation,
  exactDecimalIs,
  exactDecimalScalarExtreme,
  exactDecimalCanonical,
  exactDecimalRound,
  exactDecimalKey,
  registerExactDecimalFunctions,
  exactRangeEvaluate,
  registerExactRangeFunctions,
  divideExactDecimalAtScale,
  evaluateDerbyNumeric,
  normalizeDerbyDecimal,
  registerDerbyNumericFunctions,
} from './application-decimal';

// Function definitions shared by both child programs. The one-shot body below
// is retained unchanged as the fallback; only the persistent path closes each DB.
const definitions = `
// tsx/esbuild may emit this name-preserving helper inside function.toString().
const __name = (fn, name) => Object.defineProperty(fn, 'name', { value: name, configurable: true });
const { DatabaseSync, constants } = require('node:sqlite');
${numberKey.toString()}
${javaDoubleString.toString()}
${sqlNativeFunctionSource()}
${registerDerbyPredicateFunctions.toString()}
const MAX_DIGITS = 2048;
const MAX_SCALE = 256;
${parseExactDecimal.toString()}
${formatExactDecimal.toString()}
${divideExactDecimalAtScale.toString()}
${normalizeDerbyDecimal.toString()}
${evaluateDerbyNumeric.toString()}
${registerDerbyNumericFunctions.toString()}
${exactDecimalOperation.toString()}
${exactDecimalIs.toString()}
${exactDecimalScalarExtreme.toString()}
${exactDecimalCanonical.toString()}
${exactDecimalRound.toString()}
${exactDecimalKey.toString()}
${exactRangeEvaluate.toString()}
${registerExactDecimalFunctions.toString()}
${registerExactRangeFunctions.toString()}
const queryAggregateConnections = new WeakSet();
${registerDerbyQueryAggregates.toString()}
const bindQueryAggregates = db => registerDerbyQueryAggregates(db, { compare:sqlNativeCompare,cast:sqlNativeNumberCast,text:sqlNativeText,exact:exactDecimalOperation,divide:divideExactDecimalAtScale,normalize:normalizeDerbyDecimal,numeric:evaluateDerbyNumeric,double:javaDoubleString,key:exactDecimalKey,timestamp:sqlTimestampComparisonKey });
`;

export const operatorReadSource =
  definitions +
  `
function operatorRead(input, ready = () => {}) {
  const db = new DatabaseSync(':memory:');
  try {
    db.deserialize(Buffer.from(input.snapshot, 'base64'));
    for (const item of input.attachments) {
      if (!/^xtea_sub_[a-f0-9]{24}$/.test(item.schema)) throw new Error('Invalid sub-DB schema');
      db.prepare('ATTACH DATABASE ? AS "' + item.schema + '"').run(':memory:');
      db.deserialize(Buffer.from(item.snapshot, 'base64'), { dbName: item.schema });
    }
    db.function('xtea_number_key', { deterministic: true, useBigIntArguments: true },  (value, scale) =>
      value === null ? null : numberKey(String(value), Number(scale)));
    db.function('xtea_upper', { deterministic: true }, (value) =>
      value === null ? null : String(value).toUpperCase());
    bindSqlNativeFunctions(db);
    bindQueryAggregates(db);
    registerDerbyPredicateFunctions(db, undefined, sqlTimestampComparisonKey);
    registerDerbyNumericFunctions(db, undefined, javaDoubleString);
    registerExactDecimalFunctions(db);
    registerExactRangeFunctions(db);
    const schemas = new Set(['main', ...input.attachments.map(item => item.schema)]);
    db.setAuthorizer((code, arg1, arg2, schema) => {
      if (code === constants.SQLITE_READ && (input.credentialRules || []).some(rule =>
        rule.schema === (schema || '').toLowerCase() && rule.table === (arg1 || '').toLowerCase() && rule.column === (arg2 || '').toLowerCase()))
        return constants.SQLITE_DENY;
      if (code === constants.SQLITE_SELECT || code === constants.SQLITE_RECURSIVE || code === constants.SQLITE_FUNCTION)
        return constants.SQLITE_OK;
      if (code === constants.SQLITE_READ && (schema === null || schemas.has(schema))) return constants.SQLITE_OK;
      return constants.SQLITE_DENY;
    });
    // Snapshot decoding, attachments and per-request registration are complete.
    // Only the prepare/execute/result work below is charged to the SQL deadline.
    ready();
    const stmt = db.prepare(input.sql);
    stmt.setReadBigInts(true);
    const params = input.params.map(item => item.kind === 'bigint' ? BigInt(item.value)
      : item.kind === 'bytes' ? Buffer.from(item.value, 'base64') : item.value);
    const columns = stmt.columns();
    if (new Set(columns.map(c => c.name.toLowerCase())).size !== columns.length)
      throw new Error('TableOperator SQL: 同名の取得列には別名を指定してください。');
    const rows = [];
    let bytes = 0;
    for (const row of stmt.iterate(...params)) {
      const wire = Object.fromEntries(Object.entries(row).map(([key, value]) => [key,
        value === null ? null : value instanceof Uint8Array
          ? Buffer.from(value).toString('base64') : String(value)]));
      bytes += Object.values(wire).reduce((size, value) => size + (value == null ? 0 : value.length), 0);
      if (rows.length >= 100000 || bytes > 16000000)
        throw new Error('TableOperatorの結果がVM転送のリソース制限を超えました。');
      rows.push(wire);
    }
    return { rows };
  } finally {
    db.close();
  }
}
`;

/** Fixed argv loader. Code and data travel through stdin, never through the
 * OS command line (the generated program can exceed Windows' 32K limit). */
export const oneShotOperatorBootstrap =
  'const payload=JSON.parse(require("node:fs").readFileSync(0,"utf8"));new Function("operatorInput",payload.source)(payload.input);';

export const oneShotOperatorSource =
  definitions +
  `
try {
  const input = operatorInput;
  const db = new DatabaseSync(':memory:');
  db.deserialize(Buffer.from(input.snapshot, 'base64'));
  for (const item of input.attachments) {
    if (!/^xtea_sub_[a-f0-9]{24}$/.test(item.schema)) throw new Error('Invalid sub-DB schema');
    db.prepare('ATTACH DATABASE ? AS "' + item.schema + '"').run(':memory:');
    db.deserialize(Buffer.from(item.snapshot, 'base64'), { dbName: item.schema });
  }
  db.function('xtea_number_key', { deterministic: true, useBigIntArguments: true },  (value, scale) =>
    value === null ? null : numberKey(String(value), Number(scale)));
  db.function('xtea_upper', { deterministic: true }, (value) =>
    value === null ? null : String(value).toUpperCase());
  bindSqlNativeFunctions(db);
  bindQueryAggregates(db);
  registerDerbyPredicateFunctions(db, undefined, sqlTimestampComparisonKey);
  registerDerbyNumericFunctions(db, undefined, javaDoubleString);
  registerExactDecimalFunctions(db);
  registerExactRangeFunctions(db);
  const schemas = new Set(['main', ...input.attachments.map(item => item.schema)]);
  db.setAuthorizer((code, arg1, arg2, schema) => {
    if (code === constants.SQLITE_READ && (input.credentialRules || []).some(rule =>
      rule.schema === (schema || '').toLowerCase() && rule.table === (arg1 || '').toLowerCase() && rule.column === (arg2 || '').toLowerCase()))
      return constants.SQLITE_DENY;
    if (code === constants.SQLITE_SELECT || code === constants.SQLITE_RECURSIVE || code === constants.SQLITE_FUNCTION)
      return constants.SQLITE_OK;
    if (code === constants.SQLITE_READ && (schema === null || schemas.has(schema))) return constants.SQLITE_OK;
    return constants.SQLITE_DENY;
  });
  const stmt = db.prepare(input.sql);
  stmt.setReadBigInts(true);
  const params = input.params.map(item => item.kind === 'bigint' ? BigInt(item.value)
    : item.kind === 'bytes' ? Buffer.from(item.value, 'base64') : item.value);
  const columns = stmt.columns();
  if (new Set(columns.map(c => c.name.toLowerCase())).size !== columns.length)
    throw new Error('TableOperator SQL: 同名の取得列には別名を指定してください。');
  const rows = [];
  let bytes = 0;
  for (const row of stmt.iterate(...params)) {
    const wire = Object.fromEntries(Object.entries(row).map(([key, value]) => [key,
      value === null ? null : value instanceof Uint8Array
        ? Buffer.from(value).toString('base64') : String(value)]));
    bytes += Object.values(wire).reduce((size, value) => size + (value == null ? 0 : value.length), 0);
    if (rows.length >= 100000 || bytes > 16000000)
      throw new Error('TableOperatorの結果がVM転送のリソース制限を超えました。');
    rows.push(wire);
  }
  process.stdout.write(JSON.stringify({ rows }));
} catch (error) {
  process.stdout.write(JSON.stringify({ error: String(error) }));
  process.exitCode = 1;
}
`;
