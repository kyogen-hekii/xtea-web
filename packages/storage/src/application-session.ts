import { randomUUID } from 'node:crypto';
import { hostOperation } from './host-access';
import { bindCredentialSqlPolicy } from './connection-sql-policy';
import { workspaceOperation } from './workspace-files';
import { assertExternalPublicationSettled } from './external-publication';
import { fileOperatorMethods, scriptFileOperators } from './application-file-operators';
import { sessionMetadata, sessionTableApi } from './application-session-metadata';
import type { DatabaseSync } from 'node:sqlite';
import {
  isDateEditCode,
  driverPromptTrim,
  sqlTemporalDigits,
  type FunctionPreparation,
  type ModelDocument,
  type RecordValues,
} from '@xtea/model';
import { assertMainWrite, controlKeyEquals, physicalTable } from './application-store';
import {
  externalReferenceRows,
  referenceTable,
  runtimeReadProjection,
} from './application-reference-table';
import {
  OwnerTurnInvariantError,
  StorageError,
  terminalHostError,
  webLimitRefusal,
} from './errors';
import { getNextNumber, setNextNumber } from './application-numbering';
import { hasNumberingPreview } from './numbering-journal';
import { userVariantDescription } from './application-field-options';
import { formatCivilDate } from './application-date-format';
import { systemVariant, setSystemVariant, webProjectRoot } from './application-system-variants';
import { parseFiniteFloat32 } from './application-float32';
import { sessionSystemApi } from './application-session-system';
import { parseSessionXml } from './application-session-xml';
import { getFilterValueMap, setFilterValue, type RuntimeUser } from './application-filter-history';

export type RuntimeSession = {
  id: string;
  document: string;
  revision: number;
  startedAt: string;
  attributes: RecordValues;
  /** Never populated from a runtime cookie or invocation parameters. */
  user?: RuntimeUser;
  /** Host-authenticated role; separates owner preferences from equal runtime IDs. */
  principalRole?: 'owner' | 'runtime';
  offDates: string[];
  calendarConfigured: boolean;
};
export type SessionNumberOperations = Readonly<{
  getNextNumber: (numberId: unknown) => string;
  setNextNumber: (numberId: unknown, value: unknown) => null;
}>;
const sessions = new WeakMap<DatabaseSync, RuntimeSession>();
const documents = new WeakMap<DatabaseSync, ModelDocument>();
const preparations = new WeakMap<DatabaseSync, FunctionPreparation>();
const independentSessionNumbers = new WeakMap<DatabaseSync, SessionNumberOperations>();
const workspaceVariantWrites = new WeakMap<DatabaseSync, (id: unknown, value: unknown) => null>();
export function bindWorkspaceVariantWrite(
  facade: DatabaseSync,
  write: (id: unknown, value: unknown) => null,
) {
  workspaceVariantWrites.set(facade, write);
}

/** A borrowed caller must not fall through to the legacy transaction. */
export function writeBorrowedSystemVariant(
  db: DatabaseSync,
  document: ModelDocument,
  id: unknown,
  value: unknown,
): null {
  const write = workspaceVariantWrites.get(db);
  if (write) return write(id, value);
  const table = document.tables.find(({ id }) => id === document.attributes.VariantsTable);
  if (table?.attributes.DB) assertMainWrite(db, document.id, table, 'VariantsTable');
  throw terminalHostError(new Error('System variant write requires an independent Session lane.'));
}

export function bindSession(
  db: DatabaseSync,
  session: RuntimeSession,
  document: ModelDocument,
  preparation?: FunctionPreparation,
  numberOperations?: SessionNumberOperations,
) {
  assertSessionPreparation(document, preparation);
  bindCredentialSqlPolicy(db, document, session.principalRole === 'runtime');
  setSessionMetadata(db, session, document, preparation);
  if (numberOperations) independentSessionNumbers.set(db, numberOperations);
  else independentSessionNumbers.delete(db);
}

/** Bind a revocable view's metadata without replacing the real port's SQL policy. */
export function bindWorkspaceSession(
  db: DatabaseSync,
  session: RuntimeSession,
  document: ModelDocument,
  preparation?: FunctionPreparation,
) {
  assertSessionPreparation(document, preparation);
  setSessionMetadata(db, session, document, preparation);
}
function assertSessionPreparation(document: ModelDocument, preparation?: FunctionPreparation) {
  if (preparation && preparation.document !== document)
    throw new StorageError('実行定義と事前準備が一致しません。', 422);
}
function setSessionMetadata(
  db: DatabaseSync,
  session: RuntimeSession,
  document: ModelDocument,
  preparation?: FunctionPreparation,
) {
  sessions.set(db, session);
  documents.set(db, document);
  if (preparation) preparations.set(db, preparation);
  else preparations.delete(db);
}
/** Host-only plan for this connection, never authentication or execution authority. */
export function boundRuntimePreparation(db: DatabaseSync) {
  return preparations.get(db);
}
export function runtimeApplication(db: DatabaseSync) {
  assertExternalPublicationSettled(db);
  const state = runtimeSession(db);
  return { document: documents.get(db)!, revision: state.revision };
}
export function runtimeSession(db: DatabaseSync): RuntimeSession {
  const session = sessions.get(db);
  if (!session) throw new StorageError('実行セッションが開始されていません。', 422);
  return session;
}

/** JDBC rollback does not rewind Session.attributeMap (Session.java:3297–3328,
 * 4289–4298). Restore host frame metadata without replacing live attributes. */
export function restoreRuntimeSession(state: RuntimeSession, snapshot: RuntimeSession) {
  Object.assign(state, structuredClone(snapshot), { attributes: state.attributes });
}

// The column names are the Driver control-table contract. Table IDs come only from metadata.
function controlTable(document: ModelDocument, attribute: string, fields: string[]) {
  const id = document.attributes[attribute];
  if (!id) return undefined;
  const table = document.tables.find((item) => item.id === id);
  if (
    !table ||
    fields.some((id) => !table.fields.some((field) => field.id === id && !field.virtual))
  )
    throw new StorageError(attribute + ' のテーブル定義を確認してください: ' + id, 422);
  return table;
}
export function newRuntimeSession(
  db: DatabaseSync,
  document: ModelDocument,
  revision: number,
): RuntimeSession {
  // Original SessionTable/SessionDetailTable are implicit write targets (help
  // Table.HTML:56; Session.java:771,2545,2668,2734), never read-only controls.
  // Keep imported assignments visible but reject before starting runtime work.
  for (const attribute of ['SessionTable', 'SessionDetailTable']) {
    const table = document.tables.find((table) => table.id === document.attributes[attribute]);
    if (table) assertMainWrite(db, document.id, table, attribute);
  }
  const calendar = controlTable(document, 'CalendarTable', ['KBCALENDAR', 'DTOFF']);
  const rows = calendar
    ? (externalReferenceRows(db, document, calendar, {
        fields: ['KBCALENDAR', 'DTOFF'],
        limit: 100001,
      }) ??
      db
        .prepare(
          'SELECT KBCALENDAR, DTOFF FROM ' +
            referenceTable(db, document, calendar) +
            ' LIMIT 100001',
        )
        .all())
    : [];
  if (rows.length > 100000) throw webLimitRefusal('休日カレンダーが10万件を超えています。', 422);
  return {
    id: randomUUID(),
    document: document.id,
    revision,
    startedAt: new Date().toISOString(),
    attributes: Object.create(null) as RecordValues,
    offDates: rows.map(
      (row) =>
        driverPromptTrim(String(row.KBCALENDAR ?? '')) +
        ';' +
        driverPromptTrim(String(row.DTOFF ?? '')),
    ),
    calendarConfigured: calendar !== undefined,
  };
}

const dayMs = 86400000;
const pad = (value: number, width = 2) => String(value).padStart(width, '0');
// Integer.parseInt uses signed decimal Java-8 Character digits, not a JS
// permissive prefix parse or an unbounded Number conversion. No whitespace trim.
function parsedJavaInt(input: string): number | undefined {
  const text = sqlTemporalDigits(input);
  if (!/^[+-]?\d+$/.test(text)) return undefined;
  const value = Number(text);
  return Number.isInteger(value) && value >= -2147483648 && value <= 2147483647 ? value : undefined;
}

// XFUtility.java:2483–2529. Preserve branch/assignment order, including slash
// Calendar.set before the final positive-component check. A missing parse is
// the original today path, mapped to empty by ADR 0009 (never invented/refused).
function projectionDate(input: string): Date | undefined {
  let year: number | undefined, month: number | undefined, day: number | undefined;
  let first = input.indexOf('-'),
    slash = false;
  if (first <= 0) {
    first = input.indexOf('/');
    slash = first > 0;
  }
  if (first > 0) {
    year = parsedJavaInt(input.slice(0, first));
    if (year === undefined) return undefined;
    const second = input.indexOf(slash ? '/' : '-', first + 1);
    if (second < 0) return undefined;
    month = parsedJavaInt(input.slice(first + 1, second));
    if (month === undefined) return undefined;
    // substring(pos2+1,pos2+3) throws before Integer.parseInt on a short day.
    if (second + 3 > input.length) throw new Error('日付の日の桁数を確認してください。');
    day = parsedJavaInt(input.slice(second + 1, second + 3));
  } else if (input.length === 8) {
    year = parsedJavaInt(input.slice(0, 4));
    month = parsedJavaInt(input.slice(4, 6));
    day = parsedJavaInt(input.slice(6, 8));
  }
  if (year === undefined || month === undefined || day === undefined) return undefined;
  // The measured year-zero fabrication is an explicit D18(a) difference.
  if (year === 0 || (!slash && (year < 1 || month < 1 || day < 1))) return undefined;
  const date = new Date(0);
  date.setUTCFullYear(year, (month - 1) | 0, day);
  return date;
}

function dateParts(input: unknown): Date {
  const digits = String(input)
    .trim()
    .split(/[ T]/)[0]!
    .replace(/[^0-9]/g, '');
  if (!/^\d{8}$/.test(digits)) throw new Error('日付を確認してください: ' + String(input));
  const year = Number(digits.slice(0, 4)),
    month = Number(digits.slice(4, 6)),
    day = Number(digits.slice(6, 8));
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  if (
    year < 1 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    throw new Error('存在しない日付です: ' + String(input));
  return date;
}
function iso(date: Date) {
  if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999)
    throw new Error('日付の範囲を超えています。');
  return date.toISOString().slice(0, 10);
}
const integerDiagnostic = '日付計算の整数・範囲を確認してください。';
function whole(input: unknown, max = 366000) {
  const value = Number(input);
  if (!Number.isInteger(value)) throw new Error(integerDiagnostic);
  if (Math.abs(value) > max) throw webLimitRefusal(integerDiagnostic);
  return value;
}
// Unlike the older date APIs, this entry must not coerce null (including
// non-finite guest numbers serialized as JSON null) or blanks into zero.
function offsetArgument(input: unknown) {
  if (
    !(
      (typeof input === 'number' && Number.isFinite(input)) ||
      (typeof input === 'string' && /^[+-]?\d+$/.test(input.trim()))
    )
  )
    throw new Error('日時の整数・範囲を確認してください。');
  return input;
}
function yearMonth(input: unknown) {
  const text = String(input);
  if (!/^\d{6}$/.test(text)) throw new Error('年月は6桁で指定してください。');
  return dateParts(text + '01');
}

/** Only the registered host operations share this wire. Dialog/control/transfer
 * wrappers do not land here. Reject before acquiring the borrowed SQL view. */
export function admittedSessionRequest(packet: unknown, methods: readonly string[]) {
  const request = packet as { name?: unknown; args?: unknown } | null;
  if (!request || typeof request !== 'object' || !Array.isArray(request.args))
    throw new OwnerTurnInvariantError('protocol', 'Owner close: malformed Session request.');
  if (typeof request.name !== 'string' || !methods.includes(request.name))
    throw new OwnerTurnInvariantError('protocol', 'Owner close: unregistered Session method.');
  return { name: request.name, args: request.args as unknown[] };
}

/** Enumerated bridge; external effects go only through the project host policy. */
export function sessionApi(
  db: DatabaseSync,
  document: ModelDocument,
  now: () => Date = () => new Date(),
  _onWrite: () => void = () => {},
  numberOperations?: Partial<SessionNumberOperations>,
) {
  const state = runtimeSession(db);
  // Even an admitted independent-number callback must use the preview on the
  // currently borrowed view. Check on every call: a rule VM can straddle CHECK.
  const independentNumber = <K extends keyof SessionNumberOperations>(method: K) =>
    hasNumberingPreview(db)
      ? undefined
      : (numberOperations?.[method] ?? independentSessionNumbers.get(db)?.[method]);
  const userAttribute = (name: keyof RuntimeUser) => {
    if (!state.user) throw new StorageError('この操作には利用者の選択・認証が必要です。', 422);
    const value = state.user[name];
    if (value == null) throw new StorageError('利用者属性が初期化されていません: ' + name, 422);
    return value;
  };
  const holidays = new Set(state.offDates);
  const variant = (id: unknown) => systemVariant(db, document, id);
  const numericVariant = (id: unknown, integer: boolean) => {
    const row = variant(id);
    if (!row) return 0;
    const text = driverPromptTrim(String(row.TXVALUE ?? ''));
    // Java Integer.parseInt accepts signed decimal digits only. Float.parseFloat
    // also accepts decimal/hex exponents and f/F/d/D suffixes; round exactly once.
    const value = integer ? (parsedJavaInt(text) ?? NaN) : parseFiniteFloat32(text);
    if (
      driverPromptTrim(String(row.TXTYPE ?? '')) !== 'NUMBER' ||
      !Number.isFinite(value) ||
      (!integer && !Number.isFinite(value)) ||
      (integer && (value < -2147483648 || value > 2147483647))
    )
      throw new Error('システム変数の数値を確認してください: ' + String(id));
    return value;
  };
  // Fiscal calculations have documented defaults even in projects without a
  // variants control table; direct variant calls still require valid metadata.
  const fiscalVariant = (id: string) =>
    document.attributes.VariantsTable ? numericVariant(id, true) : 0;
  const fiscalSettings = () => {
    const first = fiscalVariant('FIRST_MONTH') || 1;
    const last = fiscalVariant('LAST_DAY') || 31;
    if (first < 1 || first > 12 || last < 1 || last > 31)
      throw new Error('年度開始月・月度最終日の設定を確認してください。');
    return { first, last };
  };
  const fiscal = (input: unknown) => {
    if (input === '' || input === null) return { year: 0, sequence: 0 };
    const date = dateParts(input);
    const { first, last } = fiscalSettings();
    // Use the closing month's calendar date, including a closing day before month end.
    if (date.getUTCDate() > last) date.setUTCMonth(date.getUTCMonth() + 1, 1);
    const month = date.getUTCMonth() + 1;
    return {
      year: date.getUTCFullYear() - (month < first ? 1 : 0),
      sequence: ((month - first + 12) % 12) + 1,
    };
  };
  // Session offDateList starts empty even without CalendarTable (1675–1715).
  const isOffDate = (date: unknown, calendar: unknown = '00') =>
    holidays.has(String(calendar) + ';' + String(date));
  const countMode = (input: unknown) => {
    const mode = Number(input);
    // Count mode selects the algorithm; it is not a work limit.
    if (!Number.isInteger(mode) || Math.abs(mode) > 1) throw new Error(integerDiagnostic);
    if (mode < 0) throw new Error('日数計算の区分は0または1で指定してください。');
    return mode;
  };
  const offsetDate = (input: unknown, days: unknown, mode: unknown, calendar: unknown = '00') => {
    const date = dateParts(input),
      amount = whole(days),
      count = countMode(mode);
    if (!count) return iso(new Date(date.getTime() + amount * dayMs));
    let remaining = Math.abs(amount),
      steps = 0;
    while (remaining) {
      if (++steps > 466000) throw webLimitRefusal('休日計算の上限を超えました。');
      date.setUTCDate(date.getUTCDate() + Math.sign(amount));
      if (!isOffDate(iso(date), calendar)) remaining--;
    }
    return iso(date);
  };
  const localDateOf = (date: Date) =>
    pad(date.getFullYear(), 4) + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  const localDate = () => localDateOf(now());
  // The public numeric overloads interpret an int as HHmm, not elapsed minutes.
  // String overloads for minutes-between require HH:mm; date-time offsets also
  // accept short digit strings, exactly as the pinned Session.java overloads do.
  const clockMinutes = (input: unknown, shortDigits = false): number | null => {
    let hour: number, minute: number;
    if (typeof input === 'number' && Number.isInteger(input) && input >= 0 && input <= 2359) {
      hour = Math.floor(input / 100);
      minute = input % 100;
    } else if (typeof input === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(input)) {
      hour = Number(input.slice(0, 2));
      minute = Number(input.slice(3));
    } else if (shortDigits && typeof input === 'string' && /^\d{1,4}$/.test(input)) {
      const number = Number(input);
      hour = Math.floor(number / 100);
      minute = number % 100;
    } else return null;
    return hour < 24 && minute < 60 ? hour * 60 + minute : null;
  };
  const validTime = (input: unknown, format: unknown) => {
    const text = String(input);
    return format === 'HH:MM'
      ? /^([01]\d|2[0-3]):[0-5]\d$/.test(text)
      : format === 'HH:MM:SS' && /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?$/.test(text);
  };
  // Native lookups catch parse failures after assignment, retaining the last
  // assigned Float. Keep nonfinite results visibly unsupported at the boundary.
  const rateNumber = (raw: unknown) => {
    const text = driverPromptTrim(String(raw ?? ''));
    const value = parseFiniteFloat32(text);
    const numericSyntax =
      /^[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[fFdD]?|0[xX][0-9a-fA-F.]+[pP][+-]?\d+[fFdD]?|Infinity|NaN)$/.test(
        text,
      );
    if (!Number.isFinite(value) && numericSyntax)
      throw terminalHostError(new Error('レートの非有限数値は未対応です。'));
    return Number.isNaN(value) ? undefined : value;
  };
  const javaInt = (input: unknown) => {
    const value = Number(input);
    if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)
      throw new Error('32ビットの整数で指定してください。');
    return value;
  };
  const rateKey = (currency: unknown, year: unknown, type: unknown) => {
    if (typeof currency !== 'string' || typeof type !== 'string')
      throw new Error('通貨コード・レート区分を確認してください。');
    return {
      currency,
      year: javaInt(year),
      column: type === 'TTB' ? 'VLRATEB' : type === 'TTS' ? 'VLRATES' : 'VLRATEM',
    };
  };
  // Invalid lookup metadata behaves like an unsuccessful original SELECT. This
  // is deliberately separate from constructor/calendar and write validation.
  const lookupTable = (attribute: string, fields: string[]) => {
    const table = document.tables.find((item) => item.id === document.attributes[attribute]);
    if (
      !table ||
      fields.some((id) => !table.fields.some((field) => field.id === id && !field.virtual))
    )
      return undefined;
    const physical = referenceTable(db, document, table);
    if (
      !table.attributes.DB &&
      !db
        .prepare('SELECT 1 FROM sqlite_schema WHERE name=?')
        .get(physicalTable(db, document.id, table.id))
    )
      return undefined;
    return { physical, definition: table };
  };
  const assignedRate = (row: Record<string, unknown> | undefined, column: string) => {
    if (!row) return { value: 0, parsed: true };
    let value = rateNumber(row.VLRATEM);
    if (value === undefined) return { value: 0, parsed: false };
    if (column !== 'VLRATEM') {
      const selected = rateNumber(row[column]);
      if (selected === undefined) return { value, parsed: false };
      value = selected;
    }
    return { value, parsed: true };
  };
  const systemCurrency = (currency: string) => {
    const configured = variant('SYSTEM_CURRENCY');
    return (
      configured !== undefined && currency === driverPromptTrim(String(configured.TXVALUE ?? ''))
    );
  };
  const rateRows = (
    attribute: string,
    currency: string,
    year: number,
    column: string,
    sequence?: number,
  ) => {
    const table = lookupTable(attribute, [
      'KBCURRENCY',
      'DTNEND',
      ...(sequence === undefined ? [] : ['DTMSEQ']),
    ]);
    if (!table) return undefined;
    const rows = db
      .prepare(
        'SELECT ' +
          // Implicit rows omit credentials/generated secrets. Explicitly needed
          // rate/key columns must still be authorized, never silently omitted.
          runtimeReadProjection(db, document, table.definition, [
            'KBCURRENCY',
            'DTNEND',
            ...(sequence === undefined ? [] : ['DTMSEQ']),
            'VLRATEM',
            column,
          ]) +
          ' FROM ' +
          table.physical +
          ' WHERE ' +
          controlKeyEquals(table.definition, 'KBCURRENCY') +
          ' AND DTNEND=?' +
          (sequence === undefined ? '' : ' AND DTMSEQ=?') +
          ' LIMIT 2',
      )
      .all(currency, year, ...(sequence === undefined ? [] : [sequence]));
    if (rows.length > 1)
      throw terminalHostError(
        new Error(
          'Webでは順序未指定の重複レート選択は未対応です: ' +
            attribute +
            '/' +
            currency +
            '/' +
            year,
        ),
      );
    return rows[0];
  };
  const annualRate = (currency: unknown, year: unknown, type: unknown) => {
    const key = rateKey(currency, year, type);
    if (systemCurrency(key.currency)) return 1;
    const row = rateRows('ExchangeRateAnnualTable', key.currency, key.year, key.column);
    return assignedRate(row, key.column).value;
  };
  const monthlyRate = (currency: unknown, year: unknown, sequence: unknown, type: unknown) => {
    const key = rateKey(currency, year, type);
    const period = javaInt(sequence);
    if (systemCurrency(key.currency)) return 1;
    // Empty native table ID throws before the fallback branch; a configured
    // wrong-column SELECT yields no row and does enter the annual fallback.
    if (!document.attributes.ExchangeRateMonthlyTable) return 0;
    const row = rateRows('ExchangeRateMonthlyTable', key.currency, key.year, key.column, period);
    const result = assignedRate(row, key.column);
    return result.parsed && result.value === 0
      ? annualRate(key.currency, key.year, type)
      : result.value;
  };
  const taxAmount = (input: unknown, amount: unknown, category?: unknown) => {
    if (input == null || input === '') return 0;
    if (typeof input !== 'string') throw new Error('税額の日付形式を確認してください。');
    // Session.java:2315–2370 parses an int before the SELECT, not a calendar
    // date or a fixed-width regex. Overflow here escapes; visited row failure is caught.
    const date = parsedJavaInt(input.replaceAll('-', '').replaceAll('/', ''));
    if (date === undefined) throw new Error('税額の日付形式を確認してください。');
    const integer = Number(amount);
    if (!Number.isInteger(integer) || integer < -2147483648 || integer > 2147483647)
      throw terminalHostError(
        new Error('WebではgetTaxAmountの32ビットの整数範囲外・非整数への変換は未対応です。'),
      );
    const columns = ['DTSTART', 'VLTAXRATE', ...(category === undefined ? [] : ['KBKAZEI'])];
    const table = lookupTable('TaxTable', columns);
    if (!table) return 0;
    // Retain original SQL ordering and parse only visited rows. An invalid
    // calendar day is still an integer comparison, not a write-admission rule.
    const rows = db
      .prepare(
        'SELECT DTSTART,VLTAXRATE FROM ' +
          table.physical +
          (category === undefined
            ? ''
            : ' WHERE ' + controlKeyEquals(table.definition, 'KBKAZEI')) +
          ' ORDER BY DTSTART DESC LIMIT 100001',
      )
      .all(...(category === undefined ? [] : [String(category)]));
    if (rows.length > 100000) throw webLimitRefusal('税率の件数が上限を超えています。');
    let selected: (typeof rows)[number] | undefined;
    for (const row of rows) {
      // XFTableOperator.getValueOf trims DB Strings before Session parses them.
      // Do not apply this conversion to the caller's date or inside parsedJavaInt.
      const fromDate = parsedJavaInt(
        driverPromptTrim(String(row.DTSTART ?? '')).replaceAll('-', ''),
      );
      if (fromDate === undefined) return 0; // caught original parse failure, including int overflow
      if (date < fromDate) continue;
      selected = row;
      break;
    }
    if (!selected) return 0;
    // D16(a): never pretend an engine-dependent tie has a portable first row.
    const selectedStart = selected.DTSTART;
    if (rows.filter((row) => row.DTSTART === selectedStart).length > 1)
      throw terminalHostError(
        new Error(
          'Webでは同じ開始日の複数税率の順序未指定選択は未対応です。課税区分を指定してください。',
        ),
      );
    const rate = rateNumber(selected.VLTAXRATE);
    if (rate === undefined) return 0;
    // Java branches on the amount sign (not on the sign of the product).
    const product = Math.fround(Math.fround(integer) * rate);
    const result = integer >= 0 ? Math.floor(product) : Math.ceil(product);
    return result === 0 ? 0 : Math.max(-2147483648, Math.min(2147483647, result));
  };
  const files = scriptFileOperators();
  const identityKey = (name: unknown): name is keyof RuntimeUser =>
    name === 'ID' || name === 'Name' || name === 'EmployeeNo' || name === 'EmailAddress';
  const setAttribute = (id: unknown, value: unknown) => {
    if (id == null || value == null)
      throw terminalHostError(new Error('セッション属性には文字列を指定してください。'));
    const key = driverPromptTrim(String(id)),
      text = driverPromptTrim(String(value));
    if (
      key.length > 200 ||
      text.length > 16384 ||
      (!Object.hasOwn(state.attributes, key) && Object.keys(state.attributes).length >= 1000)
    )
      throw webLimitRefusal('セッション属性の件数・長さが上限を超えています。');
    Object.defineProperty(state.attributes, key, {
      value: text,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    return null;
  };
  const methods: Record<string, (...args: unknown[]) => unknown> = {
    ...sessionMetadata(document),
    ...sessionSystemApi(document, state.user?.ID ?? ''),
    ...sessionTableApi(document),
    parseStringToGetXmlDocument: parseSessionXml,
    decodeBase64StringToByteArray: (value) => {
      if (typeof value !== 'string') return null;
      if (value.length > 1024 * 1024) throw webLimitRefusal('Base64文字列が上限を超えています。');
      // Commons Codec accepts both alphabets, ignores non-alphabet characters
      // and stops at the first padding character. Send only canonical wire bytes.
      return Buffer.from(value.replace(/[^A-Za-z0-9+/_=-]/g, ''), 'base64').toString('base64');
    },
    ...Object.fromEntries(
      fileOperatorMethods.map((name) => [name, (...args: unknown[]) => files(db, name, args)]),
    ),
    ...Object.fromEntries(
      [
        'executeProgram',
        'browseFile',
        'editFile',
        'sendMail',
        'requestWebService',
        'createWebServiceRequest',
        'getAddressFromZipNo',
      ].map((name) => [
        name,
        (...args: unknown[]) =>
          hostOperation(
            db,
            document,
            `${state.principalRole ?? 'local'}:${state.user?.ID ?? state.id}`,
            name,
            args,
          ),
      ]),
    ),
    getNextNumber: (id) =>
      (independentNumber('getNextNumber') ?? ((id) => getNextNumber(db, document, id)))(id),
    setNextNumber: (id, value) =>
      (
        independentNumber('setNextNumber') ??
        ((id, value) => setNextNumber(db, document, id, value))
      )(id, value),
    getSessionID: () => state.id,
    getUserID: () => userAttribute('ID'),
    getUserName: () => userAttribute('Name'),
    getUserAttribute: (name) => {
      if (identityKey(name)) return userAttribute(name);
      if (typeof name === 'string' && Object.hasOwn(state.attributes, name))
        return state.attributes[name];
      else throw terminalHostError(new Error('この利用者属性はWebの公開対象ではありません。'));
    },
    getUserEmployeeNo: () => userAttribute('EmployeeNo'),
    getUserEmailAddress: () => userAttribute('EmailAddress'),
    existsFile: (path) => workspaceOperation(db, 'exists', path),
    copyFile: (from, to) => workspaceOperation(db, 'copy', from, to),
    renameFile: (from, to) => workspaceOperation(db, 'rename', from, to),
    deleteFile: (path) => workspaceOperation(db, 'delete', path),
    getFilterValueMap: (functionId) => getFilterValueMap(db, document, functionId),
    getFilterValue: (functionId, source) =>
      getFilterValueMap(db, document, functionId)[String(source)] ?? '',
    setFilterValue: (functionId, source, value) => {
      setFilterValue(db, document, functionId, source, value);
      return null;
    },
    getAttribute: (id) =>
      id != null && Object.hasOwn(state.attributes, String(id))
        ? (state.attributes[String(id)] ?? null)
        : null,
    setAttribute,
    // System.HTML:97 calls the startup attribute setter setUserAttribute;
    // the distribution exposes only the ordinary Session attribute store.
    setUserAttribute: (id, value) => {
      if (typeof id !== 'string' || typeof value !== 'string' || identityKey(driverPromptTrim(id)))
        throw terminalHostError(
          new Error('認証済みの利用者属性は設定できません。追加属性には文字列を指定してください。'),
        );
      return setAttribute(id, value);
    },
    getFunctionName: (id) => document.functions.find((fn) => fn.id === String(id))?.name ?? '',
    getUserVariantDescription: (id, value) => userVariantDescription(db, document, id, value),
    getSystemVariantString: (id) => {
      const value = driverPromptTrim(String(variant(id)?.TXVALUE ?? ''));
      return value.replaceAll('<CURRENT>', webProjectRoot);
    },
    getSystemVariantInteger: (id) => numericVariant(id, true),
    getSystemVariantFloat: (id) => numericVariant(id, false),
    // Autonomous control writes are already durable; do not mark ordinary
    // caller work dirty (the same distinction as independent numbering).
    setSystemVariant: (id, value) => setSystemVariant(db, document, id, value),
    getTaxAmount: taxAmount,
    getAnnualExchangeRate: annualRate,
    getMonthlyExchangeRate: (currency, yearOrDate, sequenceOrType, type) => {
      if (type !== undefined) return monthlyRate(currency, yearOrDate, sequenceOrType, type);
      const period = fiscal(yearOrDate);
      return monthlyRate(currency, period.year, period.sequence, sequenceOrType);
    },
    getToday: (...args) =>
      args.length ? formatCivilDate(dateParts(localDate()), args[0]) : localDate(),
    getTodayTime: (format) => {
      const clock = now();
      const date = dateParts(localDateOf(clock));
      return formatCivilDate(date, format, clock);
    },
    formatDate: (input, ...args) => {
      // Distribution 1.3.36 adds formatDate(String) and formatDate(String,String).
      // An empty date returns an empty string; omitted format uses the document's DateFormat.
      // ADR 0009 / D18(a): never fabricate today's date for an absent date.
      if (input === '' || input === undefined) return '';
      if (typeof input !== 'string') throw new Error('日付の形式を確認してください。');
      // Lenient projection only; stored DATE admission remains unchanged.
      const date = projectionDate(input);
      if (!date) return '';
      const format = args.length ? args[0] : (document.attributes.DateFormat ?? '');
      // Unmatched XFUtility format branches leave its StringBuffer empty.
      if (!isDateEditCode(format)) return '';
      return formatCivilDate(date, format, undefined, 'projection');
    },
    getThisMonth: () => localDate().replaceAll('-', '').slice(0, 6),
    getTimeStamp: () => {
      const clock = now();
      // Session.java:1436 uses the same XFUtility empty timed format as getTodayTime('').
      return formatCivilDate(dateParts(localDateOf(clock)), '', clock);
    },
    getOffsetDate: offsetDate,
    getOffsetTime: (time, minutes) => {
      if (typeof time !== 'number') throw new Error('時刻はHHmmの整数で指定してください。');
      const start = clockMinutes(time);
      if (start === null) throw new Error('時刻の範囲を確認してください。');
      const total = start + whole(offsetArgument(minutes), 366000 * 1440);
      const days = Math.floor(total / 1440);
      const remainder = total - days * 1440;
      return days + ':' + pad(Math.floor(remainder / 60)) + ':' + pad(remainder % 60);
    },
    getOffsetDateTime: (from, time, minutes, ...options) => {
      // Session.java 1634-1664 computes the time rollover first, then calls the
      // three-argument getOffsetDate: its kbCalendar argument is NOT forwarded.
      // Keep that source behavior until a distribution-runtime probe says otherwise.
      const raw = String(from);
      if (!/^(?:\d{8}|\d{4}-\d{2}-\d{2}|\d{4}\/\d{2}\/\d{2})$/.test(raw))
        throw new Error('日時の日付形式を確認してください。');
      const date = dateParts(raw);
      const start = clockMinutes(time, true);
      if (start === null) throw new Error('日時の時刻形式を確認してください。');
      const amount = whole(offsetArgument(minutes), 366000 * 1440);
      const total = start + amount;
      const days = Math.floor(total / 1440);
      const remainder = total - days * 1440;
      // Validate the count mode even if the offset does not cross a day.
      const count = countMode(offsetArgument(options.length ? options[0] : 0));
      const day = offsetDate(iso(date), days, count);
      return day + ' ' + pad(Math.floor(remainder / 60)) + ':' + pad(remainder % 60);
    },
    isOffDate,
    getDaysBetweenDates: (from, thru, mode, calendar = '00') => {
      const start = dateParts(from),
        end = dateParts(thru),
        count = countMode(mode);
      const days = whole((end.getTime() - start.getTime()) / dayMs);
      if (!count) return days;
      const date = new Date(Math.min(start.getTime(), end.getTime()));
      let total = 0;
      for (let i = 0; i < Math.abs(days); i++) {
        date.setUTCDate(date.getUTCDate() + 1);
        if (!isOffDate(iso(date), calendar)) total++;
      }
      return total * Math.sign(days);
    },
    getOffsetYearMonth: (input, months) => {
      const date = yearMonth(input);
      date.setUTCMonth(date.getUTCMonth() + whole(months, 120000));
      return iso(date).replaceAll('-', '').slice(0, 6);
    },
    getMonthsBetweenYearMonths: (from, thru) => {
      try {
        const start = yearMonth(from),
          end = yearMonth(thru);
        return (
          (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
          end.getUTCMonth() -
          start.getUTCMonth()
        );
      } catch {
        return 0;
      }
    },
    getLastDateOfTheYearMonth: (input) => {
      const text = String(input).replaceAll('-', '').replaceAll('/', '').trim();
      const date = yearMonth(text.slice(0, 6));
      date.setUTCMonth(date.getUTCMonth() + 1, 0);
      return iso(date);
    },
    isValidDate: (input) => {
      try {
        dateParts(input);
        return true;
      } catch {
        return false;
      }
    },
    isValidDateFormat: (input, separator) => {
      const text = String(input);
      if (text.length !== 10 || text[4] !== separator || text[7] !== separator) return false;
      try {
        dateParts(text);
        return true;
      } catch {
        return false;
      }
    },
    isValidTime: validTime,
    formatTime: (input) => {
      const text = String(input);
      if (text.includes(':')) return text;
      if (text.length > 4) return null;
      const padded = text.padStart(4, '0');
      return padded.slice(0, 2) + ':' + padded.slice(2);
    },
    getMinutesBetweenTimes: (from, thru) => {
      if (typeof from !== typeof thru || !['string', 'number'].includes(typeof from)) return null;
      const start = clockMinutes(from);
      const end = clockMinutes(thru);
      return start === null || end === null ? null : end - start;
    },
    getFYearOfDate: (date) => fiscal(date).year,
    getMSeqOfDate: (date) => fiscal(date).sequence,
    getYearMonthOfFYearMSeq: (input) => {
      const date = yearMonth(input);
      date.setUTCMonth(fiscalSettings().first + date.getUTCMonth() - 1);
      return iso(date).replaceAll('-', '').slice(0, 6);
    },
    getErrorOfAccountDate: (input) => {
      const allowed = fiscalVariant('ALLOWED_FISCAL_MONTH');
      if (!allowed || !input) return '';
      const period = fiscal(input);
      return period.year * 100 + period.sequence < allowed ? '締め済みの会計年月度です。' : '';
    },
  };
  return methods;
}

/** A USER_ATTRIBUTE value the current principal cannot supply; an editable filter can recover it. */
export class UnresolvedUserAttribute extends StorageError {
  constructor(message: string) {
    super(message, 422);
  }
}

export function resolveSessionValue(db: DatabaseSync, value: string): string {
  if (value.startsWith('VALUE:')) return value.slice('VALUE:'.length).trim();
  if (value.startsWith('USER_ATTRIBUTE:')) {
    const name = value.slice('USER_ATTRIBUTE:'.length).trim();
    if (!['ID', 'Name', 'EmployeeNo'].includes(name))
      throw new StorageError('利用者属性の定義を確認してください: ' + name, 422);
    const user = runtimeSession(db).user;
    if (!user)
      throw new UnresolvedUserAttribute(
        'この検索条件には利用者の選択・認証が必要です（S12未接続）: ' + value,
      );
    const resolved = user[name as keyof RuntimeUser];
    // An authenticated owner has an ID but no Name/EmployeeNo; that is unresolved, not invented.
    if (resolved == null)
      throw new UnresolvedUserAttribute('利用者属性が初期化されていません: ' + name);
    return resolved;
  }
  if (!value.startsWith('SESSION_ATTRIBUTE:')) return value;
  const name = value.slice('SESSION_ATTRIBUTE:'.length).trim();
  const attributes = runtimeSession(db).attributes;
  if (!Object.hasOwn(attributes, name) || attributes[name] === null)
    throw new StorageError('セッション属性が初期化されていません: ' + name, 422);
  return attributes[name]!;
}
