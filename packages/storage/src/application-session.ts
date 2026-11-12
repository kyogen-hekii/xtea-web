import { randomUUID } from 'node:crypto';
import { hostOperation } from './host-access';
import { bindCredentialSqlPolicy } from './connection-sql-policy';
import { workspaceOperation } from './workspace-files';
import type { DatabaseSync } from 'node:sqlite';
import type { FunctionPreparation, ModelDocument, RecordValues } from '@xtea/model';
import { assertMainWrite, controlKeyEquals } from './application-store';
import { referenceTable } from './application-reference-table';
import { StorageError } from './errors';
import { getNextNumber, setNextNumber } from './application-numbering';
import { userVariantDescription } from './application-field-options';
import { formatCivilDate } from './application-date-format';
import { systemVariant, setSystemVariant, webProjectRoot } from './application-system-variants';
import { parseFiniteFloat32 } from './application-float32';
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
const sessions = new WeakMap<DatabaseSync, RuntimeSession>();
const documents = new WeakMap<DatabaseSync, ModelDocument>();
const preparations = new WeakMap<DatabaseSync, FunctionPreparation>();
export function bindSession(
  db: DatabaseSync,
  session: RuntimeSession,
  document: ModelDocument,
  preparation?: FunctionPreparation,
) {
  if (preparation && preparation.document !== document)
    throw new StorageError('実行定義と事前準備が一致しません。', 422);
  bindCredentialSqlPolicy(db, document, session.principalRole === 'runtime');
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
  const state = runtimeSession(db);
  return { document: documents.get(db)!, revision: state.revision };
}
export function runtimeSession(db: DatabaseSync): RuntimeSession {
  const session = sessions.get(db);
  if (!session) throw new StorageError('実行セッションが開始されていません。', 422);
  return session;
}

// The column names are the Driver control-table contract. Table IDs come only from metadata.
function controlTable(
  db: DatabaseSync,
  document: ModelDocument,
  attribute: string,
  fields: string[],
) {
  const id = document.attributes[attribute];
  if (!id) return undefined;
  const table = document.tables.find((item) => item.id === id);
  if (
    !table ||
    fields.some((id) => !table.fields.some((field) => field.id === id && !field.virtual))
  )
    throw new StorageError(attribute + ' のテーブル定義を確認してください: ' + id, 422);
  return { physical: referenceTable(db, document, table), definition: table };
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
  const calendar = controlTable(db, document, 'CalendarTable', ['KBCALENDAR', 'DTOFF']);
  const rows = calendar
    ? db.prepare('SELECT KBCALENDAR, DTOFF FROM ' + calendar.physical + ' LIMIT 100001').all()
    : [];
  if (rows.length > 100000) throw new StorageError('休日カレンダーが10万件を超えています。', 422);
  return {
    id: randomUUID(),
    document: document.id,
    revision,
    startedAt: new Date().toISOString(),
    attributes: Object.create(null) as RecordValues,
    offDates: rows.map((row) => String(row.KBCALENDAR).trimEnd() + ';' + String(row.DTOFF)),
    calendarConfigured: calendar !== undefined,
  };
}

const dayMs = 86400000;
const pad = (value: number, width = 2) => String(value).padStart(width, '0');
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
function whole(input: unknown, max = 366000) {
  const value = Number(input);
  if (!Number.isInteger(value) || Math.abs(value) > max)
    throw new Error('日付計算の整数・範囲を確認してください。');
  return value;
}
// Unlike the older date APIs, this entry must not coerce null (including
// non-finite guest numbers serialized as JSON null) or blanks into zero.
function offsetInteger(input: unknown, max: number) {
  if (
    !(
      (typeof input === 'number' && Number.isFinite(input)) ||
      (typeof input === 'string' && /^[+-]?\d+$/.test(input.trim()))
    )
  )
    throw new Error('日時の整数・範囲を確認してください。');
  return whole(input, max);
}
function yearMonth(input: unknown) {
  const text = String(input);
  if (!/^\d{6}$/.test(text)) throw new Error('年月は6桁で指定してください。');
  return dateParts(text + '01');
}

/** Enumerated bridge; external effects go only through the project host policy. */
export function sessionApi(
  db: DatabaseSync,
  document: ModelDocument,
  now: () => Date = () => new Date(),
  _onWrite: () => void = () => {},
) {
  const state = runtimeSession(db);
  const userAttribute = (name: keyof RuntimeUser) => {
    if (!state.user)
      throw new StorageError('この操作には利用者の選択・認証が必要です（S12未接続）。', 422);
    const value = state.user[name];
    if (value == null) throw new StorageError('利用者属性が初期化されていません: ' + name, 422);
    return value;
  };
  const holidays = new Set(state.offDates);
  const variant = (id: unknown) => systemVariant(db, document, id);
  const numericVariant = (id: unknown, integer: boolean) => {
    const row = variant(id);
    if (!row) return 0;
    const text = String(row.TXVALUE ?? '').trim();
    // Java Integer.parseInt accepts signed decimal digits only. Float.parseFloat
    // also accepts decimal/hex exponents and f/F/d/D suffixes; round exactly once.
    const value = integer
      ? /^[+-]?\d+$/.test(text)
        ? Number(text)
        : NaN
      : parseFiniteFloat32(text);
    if (
      String(row.TXTYPE).trim() !== 'NUMBER' ||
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
  const requireCalendar = () => {
    if (!state.calendarConfigured)
      throw new Error('CalendarTableが設定されていません。休日計算にはカレンダーが必要です。');
  };
  const isOffDate = (date: unknown, calendar: unknown = '00') => {
    requireCalendar();
    return holidays.has(String(calendar) + ';' + String(date));
  };
  const countMode = (input: unknown) => {
    const mode = whole(input, 1);
    if (mode < 0) throw new Error('日数計算の区分は0または1で指定してください。');
    return mode;
  };
  const offsetDate = (input: unknown, days: unknown, mode: unknown, calendar: unknown = '00') => {
    const date = dateParts(input),
      amount = whole(days),
      count = countMode(mode);
    if (!count) return iso(new Date(date.getTime() + amount * dayMs));
    requireCalendar();
    let remaining = Math.abs(amount),
      steps = 0;
    while (remaining) {
      if (++steps > 466000) throw new Error('休日計算の上限を超えました。');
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
  const rateNumber = (raw: unknown, label: string) => {
    const text = String(raw ?? '').trim();
    const value = Math.fround(Number(text));
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text) || !Number.isFinite(value))
      throw new Error(label + ' の数値を確認してください。');
    return value;
  };
  const rateKey = (currency: unknown, year: unknown, type: unknown) => {
    if (typeof currency !== 'string' || !currency || typeof type !== 'string')
      throw new Error('通貨コード・レート区分を確認してください。');
    if (typeof year !== 'number' || !Number.isInteger(year) || year < 1 || year > 9999)
      throw new Error('会計年度を確認してください。');
    return {
      currency,
      year,
      column: type === 'TTB' ? 'VLRATEB' : type === 'TTS' ? 'VLRATES' : 'VLRATEM',
    };
  };
  const systemCurrency = (currency: string) => {
    const configured = variant('SYSTEM_CURRENCY');
    return configured !== undefined && currency === String(configured.TXVALUE ?? '').trim();
  };
  const rateRows = (attribute: string, currency: string, year: number, sequence?: number) => {
    const table = controlTable(db, document, attribute, [
      'KBCURRENCY',
      'DTNEND',
      'VLRATEM',
      'VLRATEB',
      'VLRATES',
      ...(sequence === undefined ? [] : ['DTMSEQ']),
    ]);
    if (!table) throw new Error(attribute + 'が設定されていません。');
    const rows = db
      .prepare(
        'SELECT VLRATEM,VLRATEB,VLRATES FROM ' +
          table.physical +
          ' WHERE ' +
          controlKeyEquals(table.definition, 'KBCURRENCY') +
          ' AND DTNEND=?' +
          (sequence === undefined ? '' : ' AND DTMSEQ=?') +
          ' LIMIT 2',
      )
      .all(currency, year, ...(sequence === undefined ? [] : [sequence]));
    if (rows.length > 1)
      throw new Error(attribute + ' のレートが重複しています: ' + currency + '/' + year);
    return rows[0];
  };
  const annualRate = (currency: unknown, year: unknown, type: unknown) => {
    const key = rateKey(currency, year, type);
    if (systemCurrency(key.currency)) return 1;
    const row = rateRows('ExchangeRateAnnualTable', key.currency, key.year);
    if (!row) throw new Error('年為替レートが見つかりません: ' + key.currency + '/' + key.year);
    return rateNumber(row[key.column], '年為替レート');
  };
  const monthlyRate = (currency: unknown, year: unknown, sequence: unknown, type: unknown) => {
    const key = rateKey(currency, year, type);
    if (
      typeof sequence !== 'number' ||
      !Number.isInteger(sequence) ||
      sequence < 1 ||
      sequence > 12
    )
      throw new Error('会計月度を確認してください。');
    if (systemCurrency(key.currency)) return 1;
    const row = rateRows('ExchangeRateMonthlyTable', key.currency, key.year, sequence);
    const value = row ? rateNumber(row[key.column], '月為替レート') : 0;
    return value === 0 ? annualRate(key.currency, key.year, type) : value;
  };
  const taxAmount = (input: unknown, amount: unknown, category?: unknown) => {
    if (input == null || input === '') return 0;
    if (typeof input !== 'string' || !/^(?:\d{8}|\d{4}[-/]\d{2}[-/]\d{2})(?:[ T].*)?$/.test(input))
      throw new Error('税額の日付形式を確認してください。');
    const date = iso(dateParts(input));
    const integer = Number(amount);
    if (!Number.isInteger(integer) || integer < -2147483648 || integer > 2147483647)
      throw new Error('getTaxAmountの金額は32ビットの整数で指定してください。');
    const columns = ['DTSTART', 'VLTAXRATE', ...(category === undefined ? [] : ['KBKAZEI'])];
    const table = controlTable(db, document, 'TaxTable', columns);
    if (!table) throw new Error('TaxTableが設定されていません。');
    // Validate every row, not just the chosen row: an invalid start date must not
    // silently disappear from the effective-date ordering (DATE or CHAR in imports).
    const rows = db
      .prepare(
        'SELECT DTSTART,VLTAXRATE FROM ' +
          table.physical +
          (category === undefined
            ? ''
            : ' WHERE ' + controlKeyEquals(table.definition, 'KBKAZEI')) +
          ' LIMIT 100001',
      )
      .all(...(category === undefined ? [] : [String(category)]));
    if (rows.length > 100000) throw new Error('税率の件数が上限を超えています。');
    const eligible = rows
      .map((row) => {
        if (row.DTSTART == null) throw new Error('税率の開始日がNULLです。');
        // Source replaces hyphens only. Do not let the shared date parser's
        // permissive digit extraction turn corrupt CHAR values into valid dates.
        const start = String(row.DTSTART).trimEnd();
        if (!/^(?:\d{8}|\d{4}-\d{2}-\d{2})$/.test(start))
          throw new Error('税率の開始日形式を確認してください: ' + start);
        return { row, start: iso(dateParts(start)) };
      })
      .filter((entry) => entry.start <= date)
      .sort((a, b) => b.start.localeCompare(a.start));
    if (!eligible.length) return 0;
    if (eligible.length > 1 && eligible[0]!.start === eligible[1]!.start)
      throw new Error('同じ開始日の税率が複数あります。課税区分を指定してください。');
    const rate = rateNumber(eligible[0]!.row.VLTAXRATE, '税率');
    // Java branches on the amount sign (not on the sign of the product).
    const product = Math.fround(Math.fround(integer) * rate);
    const result = integer >= 0 ? Math.floor(product) : Math.ceil(product);
    return result === 0 ? 0 : Math.max(-2147483648, Math.min(2147483647, result));
  };
  const methods: Record<string, (...args: unknown[]) => unknown> = {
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
    getNextNumber: (id) => getNextNumber(db, document, id),
    setNextNumber: (id, value) => setNextNumber(db, document, id, value),
    getSessionID: () => state.id,
    getUserID: () => userAttribute('ID'),
    getUserName: () => userAttribute('Name'),
    getUserEmployeeNo: () => userAttribute('EmployeeNo'),
    getUserEmailAddress: () => userAttribute('EmailAddress'),
    getFileFolder: () => webProjectRoot,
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
      Object.hasOwn(state.attributes, String(id)) ? (state.attributes[String(id)] ?? null) : null,
    setAttribute: (id, value) => {
      if (id == null || value == null)
        throw new Error('セッション属性には文字列を指定してください。');
      const key = String(id).trim(),
        text = String(value).trim();
      if (
        !key ||
        key.length > 200 ||
        text.length > 16384 ||
        (!Object.hasOwn(state.attributes, key) && Object.keys(state.attributes).length >= 1000)
      )
        throw new Error('セッション属性の件数・長さが上限を超えています。');
      Object.defineProperty(state.attributes, key, {
        value: text,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      return null;
    },
    getFunctionName: (id) => document.functions.find((fn) => fn.id === String(id))?.name ?? '',
    getUserVariantDescription: (id, value) => userVariantDescription(db, document, id, value),
    getSystemVariantString: (id) => {
      const value = String(variant(id)?.TXVALUE ?? '').trim();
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
      if (input === '') return '';
      if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input))
        throw new Error('日付の形式を確認してください。');
      return formatCivilDate(
        dateParts(input),
        args.length ? args[0] : (document.attributes.DateFormat ?? ''),
      );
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
      const total = start + offsetInteger(minutes, 366000 * 1440);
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
      const amount = offsetInteger(minutes, 366000 * 1440);
      const total = start + amount;
      const days = Math.floor(total / 1440);
      const remainder = total - days * 1440;
      // Validate the count mode even if the offset does not cross a day.
      const count = offsetInteger(options.length ? options[0] : 0, 1);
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
      requireCalendar();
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
