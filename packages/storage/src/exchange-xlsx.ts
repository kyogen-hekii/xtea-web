import { inflateRawSync } from 'node:zlib';
import { parseXml } from '@xtea/legacy-import';
import type { XmlNode } from '@xtea/model';
import { StorageError } from './errors';
import {
  excelColumn,
  excelXml,
  spreadsheetXml,
  workbookCrc32,
  workbookZip,
} from './excel-workbook';
import {
  exchangeCellLimit,
  exchangeColumnLimit,
  exchangeLimit,
  exchangeRowLimit,
} from './exchange-text';

const bad = (detail: string) => new StorageError('Excel: ' + detail, 422);
const text = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
function unzip(input: Uint8Array) {
  const zip = Buffer.from(input);
  const out: Record<string, Buffer> = Object.create(null);
  if (zip.length > exchangeLimit || zip.length < 22) throw bad('8MiB以内のXLSXが必要です。');
  let end = zip.length - 22;
  while (end >= Math.max(0, zip.length - 65557)) {
    if (
      zip.readUInt32LE(end) === 0x06054b50 &&
      end + 22 + zip.readUInt16LE(end + 20) === zip.length
    )
      break;
    end--;
  }
  if (end < Math.max(0, zip.length - 65557) || zip.readUInt32LE(end + 4) !== 0)
    throw bad('未対応のZIP構造です。');
  const count = zip.readUInt16LE(end + 10),
    central = zip.readUInt32LE(end + 16);
  if (
    !count ||
    count > 128 ||
    count !== zip.readUInt16LE(end + 8) ||
    central + zip.readUInt32LE(end + 12) !== end
  )
    throw bad('ZIPの項目数または目録が不正です。');
  let offset = central,
    total = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || zip.readUInt32LE(offset) !== 0x02014b50)
      throw bad('ZIP目録が不正です。');
    const flags = zip.readUInt16LE(offset + 8),
      method = zip.readUInt16LE(offset + 10),
      crc = zip.readUInt32LE(offset + 16),
      packed = zip.readUInt32LE(offset + 20),
      size = zip.readUInt32LE(offset + 24),
      nameSize = zip.readUInt16LE(offset + 28),
      local = zip.readUInt32LE(offset + 42);
    const next =
      offset + 46 + nameSize + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
    if (
      flags & ~0x80e ||
      (method !== 0 && method !== 8) ||
      next > end ||
      local + 30 > central ||
      (total += size) > 16 * 1024 * 1024
    )
      throw bad('暗号化・巨大または未対応のZIP項目です。');
    const name = text(zip.subarray(offset + 46, offset + 46 + nameSize));
    if (
      out[name] ||
      !/^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:app|core)\.xml|xl\/(?:workbook\.xml|styles\.xml|sharedStrings\.xml|_rels\/workbook\.xml\.rels|theme\/theme\d+\.xml|worksheets\/sheet\d+\.xml))$/.test(
        name,
      )
    )
      throw bad('マクロ・図形・外部参照などを含む未対応の構成です。');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (
      start + packed > central ||
      zip.readUInt32LE(local) !== 0x04034b50 ||
      zip.readUInt16LE(local + 8) !== method ||
      zip.readUInt16LE(local + 26) !== nameSize ||
      !zip.subarray(local + 30, local + 30 + nameSize).equals(Buffer.from(name))
    )
      throw bad('ZIP項目が不正です。');
    const data = zip.subarray(start, start + packed);
    const bytes =
      method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(size, 1) });
    if (bytes.length !== size || workbookCrc32(bytes) !== crc)
      throw bad('ZIPの検証に失敗しました。');
    out[name] = bytes;
    offset = next;
  }
  if (offset !== end) throw bad('ZIP目録が不正です。');
  return out;
}

const child = (n: XmlNode | undefined, name: string) =>
  n?.children.find((item) => item.name === name);
const node = (
  name: string,
  attributes: Record<string, string>,
  children: XmlNode[] = [],
  value = '',
): XmlNode => ({ id: '', path: '', name, attributes, children, text: value });
// This subset uses element-only containers and leaf text, not mixed content.
const serialize = (n: XmlNode): string =>
  `<${n.name}${Object.entries(n.attributes)
    .map(([key, value]) => ` ${key}="${excelXml(value)}"`)
    .join(
      '',
    )}>${n.children.length ? n.children.map(serialize).join('') : excelXml(n.text)}</${n.name}>`;
const sheetText = (value: string) =>
  value.replace(/_x([\da-f]{4})_/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
const escaped = (value: string) => value.replace(/_(?=x[\da-f]{4}_)/gi, '_x005F_');
const base = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const dateBuiltin = new Set([
  14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 57, 58,
]);
const timeBuiltin = new Set([18, 19, 20, 21, 32, 33, 45, 46, 47, 55, 56]);
const cellError = new Set([
  '#NULL!',
  '#DIV/0!',
  '#VALUE!',
  '#REF!',
  '#NAME?',
  '#NUM!',
  '#N/A',
  '#GETTING_DATA',
]);
export function numberFormat(id: number, format: string) {
  const code = format.replace(/"[^"]*"|\\.|[_*].|\[(?![hms]+\])[^\]]*\]/gi, '');
  if (dateBuiltin.has(id) || /[yd]/i.test(code) || /^m+$/i.test(code)) return 'date';
  if (timeBuiltin.has(id) || /[hs]/i.test(code)) return 'time';
  return 'number';
}
export function calendarDate(value: string) {
  const match = /^(\d{4})([/-]?)(\d{2})\2(\d{2})$/.exec(value);
  if (!match) throw bad('日付はYYYY-MM-DD、YYYY/MM/DDまたはYYYYMMDDで指定してください。');
  const iso = `${match[1]}-${match[3]}-${match[4]}`;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || !new Date(ms).toISOString().startsWith(iso + 'T'))
    throw bad('無効な日付です。');
  return iso;
}
const dayMs = 86400000;
export function excelDateSerial(iso: string, date1904 = false) {
  const day =
    (Date.parse(calendarDate(iso)) - Date.parse(date1904 ? '1904-01-01' : '1899-12-31')) / dayMs;
  if (day < 0 || (!date1904 && day === 0)) throw bad('Excelで表現できない日付です。');
  return !date1904 && day >= 60 ? day + 1 : day;
}
export function serialDate(value: number, date1904: boolean) {
  const day = Math.floor(value);
  if (!Number.isFinite(day) || (date1904 ? day < 0 : day <= 0 || day === 60) || day > 2958465)
    throw bad('無効または未対応のExcel日付です。');
  return calendarDate(
    new Date(
      Date.parse(date1904 ? '1904-01-01' : '1899-12-31') +
        (day - Number(!date1904 && day > 60)) * dayMs,
    )
      .toISOString()
      .slice(0, 10),
  );
}
const coord = (n: number, limit: number) => Number.isInteger(n) && n >= 0 && n < limit;
const richText = (n: XmlNode) =>
  n.children
    .map((part) =>
      part.name === 't' ? part.text : part.name === 'r' ? (child(part, 't')?.text ?? '') : '',
    )
    .join('');
const numeric = (value: string) =>
  /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value));
type FormulaRange = { top: number; left: number; bottom: number; right: number };
const covers = (range: FormulaRange, row: number, column: number) =>
  row >= range.top && row <= range.bottom && column >= range.left && column <= range.right;
function formulaRange(value: string | undefined) {
  const match = /^([A-Z]{1,3})([1-9]\d*)(?::([A-Z]{1,3})([1-9]\d*))?$/.exec(value ?? '');
  const column = (letters: string) =>
    [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
  if (!match) throw bad('数式の範囲が不正です。');
  const left = column(match[1]!),
    top = Number(match[2]) - 1;
  const right = match[3] ? column(match[3]) : left,
    bottom = match[4] ? Number(match[4]) - 1 : top;
  if (
    !coord(bottom, exchangeRowLimit) ||
    !coord(right, exchangeColumnLimit) ||
    top > bottom ||
    left > right
  )
    throw bad('数式の範囲が不正です。');
  return { top, left, bottom, right };
}
function rewriteRichString(source: XmlNode, value: string) {
  const runs = structuredClone(source.children);
  const leaves = runs.map((run) => {
    if (run.name !== 'r' || run.children.some((part) => part.name !== 'rPr' && part.name !== 't'))
      throw bad('ふりがな・未対応要素を含むリッチテキストは変更できません。');
    const leaf = child(run, 't');
    if (!leaf || leaf.children.length) throw bad('不正なリッチテキストです。');
    return leaf;
  });
  const lengths = leaves.map((leaf) => sheetText(leaf.text).length);
  if (leaves.length > 1 && lengths.reduce((a, b) => a + b, 0) !== value.length)
    throw bad('複数の書式を持つセルは元の文字数を維持してください。');
  let offset = 0;
  for (const [i, leaf] of leaves.entries()) {
    const piece = leaves.length === 1 ? value : value.slice(offset, offset + lengths[i]!);
    spreadsheetXml(piece); // Refuse a split surrogate pair before changing the cell.
    leaf.text = escaped(piece);
    leaf.attributes['xml:space'] = 'preserve';
    offset += lengths[i]!;
  }
  return node('is', {}, runs);
}
export type ExchangeCell =
  | { kind: 'number' | 'text' | 'boolean'; value: string }
  | { kind: 'date'; value: string; hasTime?: boolean };
export function openExchangeWorkbook(
  bytes: Uint8Array,
  profile: 'exchange' | 'operator' = 'exchange',
) {
  let files: Record<string, Buffer>;
  const parse = (path: string, root: string) => {
    const tree = parseXml(text(files[path]!), null);
    if (tree.name !== root) throw bad('XML構造が不正です。');
    return tree;
  };
  try {
    files = unzip(bytes);
    const workbook = parse('xl/workbook.xml', 'workbook');
    const relations = parse('xl/_rels/workbook.xml.rels', 'Relationships');
    const rootRelations = parse('_rels/.rels', 'Relationships');
    const types = parse('[Content_Types].xml', 'Types');
    if (
      workbook.attributes.xmlns !== base ||
      !rootRelations.children.some(
        (n) =>
          n.attributes.Type === rel + '/officeDocument' &&
          ['xl/workbook.xml', '/xl/workbook.xml'].includes(n.attributes.Target ?? ''),
      ) ||
      [...rootRelations.children, ...relations.children].some(
        (n) => n.attributes.TargetMode === 'External',
      ) ||
      workbook.children.some(
        (n) => !['fileVersion', 'workbookPr', 'bookViews', 'sheets', 'calcPr'].includes(n.name),
      ) ||
      relations.children.some(
        (n) =>
          !['worksheet', 'styles', 'sharedStrings', 'theme'].some(
            (kind) => n.attributes.Type === rel + '/' + kind,
          ),
      )
    )
      throw bad('未対応のワークブック構成です。');
    const sheets = child(workbook, 'sheets');
    if (!sheets || !sheets.children.length || sheets.children.length > 32)
      throw bad('シート数は1–32です。');
    const date1904 = ['1', 'true'].includes(
      child(workbook, 'workbookPr')?.attributes.date1904 ?? '',
    );
    const shared = files['xl/sharedStrings.xml'] ? parse('xl/sharedStrings.xml', 'sst') : undefined;
    const strings = shared?.children.map((n) => sheetText(richText(n))) ?? [];
    const richString = (cell: XmlNode) => {
      const contents =
        cell.attributes.t === 's'
          ? shared?.children[Number(child(cell, 'v')?.text)]
          : child(cell, 'is');
      return contents?.children.some((part) => part.name !== 't') ? contents : undefined;
    };
    if (new Set(relations.children.map((n) => n.attributes.Id)).size !== relations.children.length)
      throw bad('ワークブックの参照IDが重複しています。');
    const styles = files['xl/styles.xml'] ? parse('xl/styles.xml', 'styleSheet') : undefined;
    for (const [kind, file] of [
      ['styles', 'xl/styles.xml'],
      ['sharedStrings', 'xl/sharedStrings.xml'],
    ] as const) {
      const matches = relations.children.filter((n) => n.attributes.Type === rel + '/' + kind);
      if (
        matches.length !== Number(!!files[file]) ||
        (matches.length &&
          !['/' + file, file.slice(3)].includes(matches[0]!.attributes.Target ?? ''))
      )
        throw bad('スタイルまたは共有文字列への参照が不正です。');
    }
    const formats = new Map(
      child(styles, 'numFmts')?.children.map((n) => [
        Number(n.attributes.numFmtId),
        n.attributes.formatCode ?? '',
      ]),
    );
    const styleFormats = (child(styles, 'cellXfs')?.children ?? []).map((n) => {
      const id = Number(n.attributes.numFmtId ?? 0),
        code = formats.get(id) ?? '';
      return profile === 'operator'
        ? numberFormat(id, code)
        : dateBuiltin.has(id) || /[yd]/i.test(code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, ''))
          ? 'date'
          : 'number';
    });
    const cellFormat = (cell: XmlNode) => styleFormats[Number(cell.attributes.s ?? 0)] ?? 'number';
    let formulas = false;
    function assertStructuralEdit() {
      if (formulas)
        throw bad('数式を含むブックではシートの複写・名前変更・行削除に対応していません。');
    }
    function recalculateOnOpen() {
      if (!formulas) return;
      let calc = child(workbook, 'calcPr');
      if (!calc) {
        calc = node('calcPr', {});
        workbook.children.push(calc);
      }
      calc.attributes.fullCalcOnLoad = '1';
      structureChanged = true;
    }
    const paths = new Set<string>();
    const sheetsByIndex = sheets.children.map((sheet) => {
      const relation = relations.children.find((n) => n.attributes.Id === sheet.attributes['r:id']);
      const target = relation?.attributes.Target ?? '';
      const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
      if (
        sheet.name !== 'sheet' ||
        relation?.attributes.Type !== rel + '/worksheet' ||
        paths.has(path) ||
        !/^xl\/worksheets\/sheet\d+\.xml$/.test(path)
      )
        throw bad('シート参照が不正です。');
      paths.add(path);
      return { sheet, path, tree: parse(path, 'worksheet') };
    });
    if (Object.keys(files).some((path) => path.startsWith('xl/worksheets/') && !paths.has(path)))
      throw bad('参照されていないシートがあります。');
    const dirty = new Set<XmlNode>();
    const protectedFormulas = new Map<XmlNode, FormulaRange[]>();
    let structureChanged = false;
    let stagedBytes = Object.values(files).reduce((sum, file) => sum + file.length, 0);
    function data(tree: XmlNode) {
      const d = child(tree, 'sheetData');
      if (!d) throw bad('シートデータがありません。');
      return d;
    }
    function value(cell: XmlNode): ExchangeCell | null {
      const t = cell.attributes.t ?? 'n',
        v = child(cell, 'v')?.text;
      const formula = child(cell, 'f');
      if (profile === 'operator' && formula) {
        if (formula.children.length || child(cell, 'is') || !['n', 'b', 'str', 'e'].includes(t))
          throw bad('共有・配列または未対応の数式です。');
        if (
          v &&
          ((t === 'b' && !/^[01]$/.test(v)) ||
            (t === 'e' && !cellError.has(v)) ||
            (t === 'n' && !numeric(v)))
        )
          throw bad('数式のキャッシュが不正です。');
        return null; // Native getValueAt checks the cell type, not the cached value.
      }
      if (profile === 'operator' && t === 'e' && v && cellError.has(v)) return null;
      if (t === 'inlineStr') {
        const inline = child(cell, 'is');
        if (!inline || v !== undefined) throw bad('インライン文字列が不正です。');
        return { kind: 'text', value: sheetText(richText(inline)) };
      }
      if (v === undefined && t === 'n') return null;
      if (v === undefined) throw bad('セル値がありません。');
      if (t === 's' && /^\d+$/.test(v) && strings[Number(v)] !== undefined)
        return { kind: 'text', value: strings[Number(v)]! };
      if (t === 'b' && /^[01]$/.test(v)) return { kind: 'boolean', value: v };
      if (t === 'd') return { kind: 'date', value: calendarDate(v) };
      if (
        t === 'n' &&
        /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v) &&
        Number.isFinite(Number(v))
      )
        return cellFormat(cell) === 'date'
          ? {
              kind: 'date',
              value: serialDate(Number(v), date1904),
              hasTime: !Number.isInteger(Number(v)),
            }
          : { kind: 'number', value: v };
      throw bad('数式・エラーまたは未対応のセル形式です。');
    }
    const rowNum = (r: XmlNode) => Number(r.attributes.r) - 1;
    const colNum = (c: XmlNode) =>
      /^([A-Z]{1,3})[1-9]\d*$/
        .exec(c.attributes.r ?? '')?.[1]
        ?.split('')
        .reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) ?? 0;
    for (const { tree } of sheetsByIndex) {
      if (
        tree.attributes.xmlns !== base ||
        tree.children.some(
          (n) =>
            ![
              'dimension',
              'sheetPr',
              'sheetViews',
              'sheetFormatPr',
              'cols',
              'sheetData',
              'mergeCells',
              'printOptions',
              'pageMargins',
              'pageSetup',
              'headerFooter',
            ].includes(n.name),
        )
      )
        throw bad('シートに未対応の機能があります。');
      const ranges: FormulaRange[] = [];
      const shared = new Map<string, FormulaRange>();
      const followers: { id: string; row: number; column: number }[] = [];
      let prev = -1;
      for (const row of data(tree).children) {
        const r = rowNum(row);
        if (row.name !== 'row' || !coord(r, exchangeRowLimit) || r <= prev)
          throw bad('行構造または行数が不正です。');
        prev = r;
        let column = -1;
        for (const c of row.children) {
          const index = colNum(c) - 1;
          if (
            c.name !== 'c' ||
            !coord(index, exchangeColumnLimit) ||
            index <= column ||
            c.attributes.r !== excelColumn(index) + (r + 1) ||
            c.children.some(
              (n) =>
                n.name !== 'v' && n.name !== 'is' && !(profile === 'operator' && n.name === 'f'),
            ) ||
            new Set(c.children.map((n) => n.name)).size !== c.children.length ||
            (c.attributes.s !== undefined &&
              (!/^\d+$/.test(c.attributes.s) || styleFormats[Number(c.attributes.s)] === undefined))
          )
            throw bad('数式・未対応の書式またはセル構造です。');
          column = index;
          value(c);
          const formula = child(c, 'f');
          if (!formula) continue;
          formulas = true;
          const { t, ref, si } = formula.attributes;
          const keys = Object.keys(formula.attributes);
          if (t === undefined || t === 'normal') {
            if (keys.some((key) => key !== 't') || !formula.text.trim())
              throw bad('通常の数式の属性が不正です。');
            continue;
          }
          if (
            (t !== 'shared' && t !== 'array') ||
            keys.some((key) => key !== 't' && key !== 'ref' && !(key === 'si' && t === 'shared')) ||
            (t === 'shared' && (!si || !/^(?:0|[1-9]\d{0,9})$/.test(si) || Number(si) > 0xffffffff))
          )
            throw bad('未対応の数式です。');
          if (t === 'shared' && ref === undefined && !formula.text.trim()) {
            followers.push({ id: si!, row: r, column: index });
            continue;
          }
          const range = formulaRange(ref);
          if (
            !formula.text.trim() ||
            range.top !== r ||
            range.left !== index ||
            (t === 'shared' && shared.has(si!)) ||
            ranges.length >= 256 ||
            ranges.some(
              (old) =>
                range.top <= old.bottom &&
                old.top <= range.bottom &&
                range.left <= old.right &&
                old.left <= range.right,
            )
          )
            throw bad('共有・配列数式の範囲が重複しているか不正です。');
          if (t === 'shared') shared.set(si!, range);
          ranges.push(range);
        }
      }
      for (const { id, row, column } of followers) {
        const master = shared.get(id);
        if (!master || !covers(master, row, column)) throw bad('共有数式の親がありません。');
      }
      if (ranges.length) protectedFormulas.set(tree, ranges);
    }
    const locate = (i: number, r: number, c: number) =>
      sheetsByIndex[i] &&
      data(sheetsByIndex[i].tree)
        .children.find((n) => rowNum(n) === r)
        ?.children.find((n) => c === colNum(n) - 1);
    function rename(i: number, name: string) {
      assertStructuralEdit();
      if (
        !sheetsByIndex[i] ||
        typeof name !== 'string' ||
        !name.trim() ||
        name.length > 31 ||
        /[\\/?*[\]:\r\n\t]|^'|'$/.test(name) ||
        sheetsByIndex.some(
          ({ sheet }, index) =>
            index !== i &&
            sheetText(sheet.attributes.name ?? '').toLowerCase() === name.toLowerCase(),
        )
      )
        throw bad('無効または重複したシート名です。');
      spreadsheetXml(name); // validate XML representation before changing the model
      sheetsByIndex[i].sheet.attributes.name = escaped(name);
      structureChanged = true;
    }
    return {
      rows(i: number) {
        const rows: (ExchangeCell | null)[][] = [];
        let cells = 0;
        for (const r of data(sheetsByIndex[i]?.tree ?? node('', {})).children) {
          if ((cells += colNum(r.children.at(-1) ?? node('', {}))) > exchangeCellLimit)
            throw bad('展開後のセルは5万個以内です。');
          while (rows.length <= rowNum(r)) rows.push([]);
          const values = rows.at(-1)!;
          for (const c of r.children) {
            while (values.length < colNum(c)) values.push(null);
            values[values.length - 1] = value(c);
          }
        }
        return rows;
      },
      clone(i: number) {
        assertStructuralEdit();
        const source = sheetsByIndex[i];
        if (!source || sheetsByIndex.length >= 32) throw bad('複写できないシートです。');
        let suffix = 1;
        while (paths.has(`xl/worksheets/sheet${suffix}.xml`)) suffix++;
        const path = `xl/worksheets/sheet${suffix}.xml`;
        let id = 1;
        while (relations.children.some((n) => n.attributes.Id === 'rId' + id)) id++;
        const sheetId = Math.max(...sheets.children.map((n) => Number(n.attributes.sheetId))) + 1;
        if (!Number.isInteger(sheetId) || sheetId > 0xffffffff) throw bad('シートIDが不正です。');
        const cloneBytes = Buffer.byteLength(serialize(source.tree));
        if (stagedBytes + cloneBytes > 16 * 1024 * 1024)
          throw bad('複写したシートが容量上限を超えます。');
        const sheet = node('sheet', {
          ...source.sheet.attributes,
          'xmlns:r': rel,
          name: '',
          sheetId: String(sheetId),
          'r:id': 'rId' + id,
        });
        const tree = structuredClone(source.tree);
        for (const view of child(tree, 'sheetViews')?.children ?? [])
          delete view.attributes.tabSelected;
        const baseName = sheetText(source.sheet.attributes.name ?? 'Sheet');
        let copy = 2,
          name: string;
        do {
          const tail = ` (${copy++})`;
          name = baseName.slice(0, 31 - tail.length).replace(/[\ud800-\udbff]$/, '') + tail;
        } while (
          sheetsByIndex.some(
            (s) => sheetText(s.sheet.attributes.name ?? '').toLowerCase() === name.toLowerCase(),
          )
        );
        const index = sheetsByIndex.length;
        sheet.attributes.name = escaped(name);
        spreadsheetXml(name);
        stagedBytes += cloneBytes;
        sheetsByIndex.push({ sheet, path, tree });
        paths.add(path);
        sheets.children.push(sheet);
        relations.children.push(
          node('Relationship', { Id: 'rId' + id, Type: rel + '/worksheet', Target: path.slice(3) }),
        );
        types.children.push(
          node('Override', {
            PartName: '/' + path,
            ContentType:
              'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml',
          }),
        );
        dirty.add(tree);
        structureChanged = true;
        return index;
      },
      rename,
      lastRow(i: number) {
        return sheetsByIndex[i]
          ? Math.max(
              0,
              rowNum(data(sheetsByIndex[i].tree).children.at(-1) ?? node('row', { r: '1' })),
            )
          : -1;
      },
      get(i: number, r: number, c: number) {
        const cell = locate(i, r, c),
          v = cell && value(cell);
        if (cell && v?.kind === 'number' && cellFormat(cell) === 'time')
          throw bad('時刻・経過時間のみのセル値には対応していません。');
        return !v
          ? ''
          : v.kind === 'number'
            ? Number(v.value)
            : v.kind === 'boolean'
              ? v.value === '1'
              : v.kind === 'date'
                ? v.value.replaceAll('-', '/')
                : v.value;
      },
      set(i: number, r: number, c: number, input: unknown) {
        const cell = locate(i, r, c);
        if (!cell || !['string', 'number', 'boolean'].includes(typeof input)) return false;
        if (
          child(cell, 'f') ||
          cell.attributes.t === 'e' ||
          protectedFormulas.get(sheetsByIndex[i]!.tree)?.some((range) => covers(range, r, c))
        )
          throw bad('数式・エラーセルの値は変更できません。');
        const rich = richString(cell);
        if (rich && profile !== 'operator') throw bad('リッチテキストのセル値は編集できません。');
        if (typeof input === 'number' && !Number.isFinite(input)) return false;
        const prior = value(cell);
        const format = cellFormat(cell);
        if (format === 'time' && (!prior || prior.kind === 'number'))
          throw bad('時刻・経過時間のみのセル値には対応していません。');
        let next = String(input),
          type = 'inlineStr';
        if (
          prior?.kind === 'number' ||
          (!prior && typeof input === 'number' && format !== 'date')
        ) {
          if (
            !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(next) ||
            !Number.isFinite(Number(next))
          )
            return false;
          // Retain the supplied decimal spelling on disk. The script-facing read
          // is a Double as in the original; never round a caller's text on save.
          type = 'n';
        } else if (prior?.kind === 'date' || (!prior && format === 'date')) {
          try {
            type = cell.attributes.t === 'd' ? 'd' : 'n';
            if (type === 'd') next = calendarDate(next);
            else {
              const serial = Number(child(cell, 'v')?.text ?? 0);
              next = String(excelDateSerial(next, date1904) + (serial - Math.floor(serial)));
            }
          } catch {
            return false;
          }
        } else if (prior?.kind === 'boolean' || (!prior && typeof input === 'boolean')) {
          if (input !== true && input !== false) return false;
          next = input ? '1' : '0';
          type = 'b';
        } else if (next.length > 32767) return false;
        else spreadsheetXml(next);
        const contents = rich
          ? rewriteRichString(rich, next)
          : type === 'inlineStr'
            ? node('is', {}, [node('t', { 'xml:space': 'preserve' }, [], escaped(next))])
            : node('v', {}, [], next);
        const size = Buffer.byteLength(serialize(contents));
        if (stagedBytes + size > 16 * 1024 * 1024) throw bad('セル変更が容量上限を超えます。');
        stagedBytes += size;
        cell.attributes.t = type;
        cell.children = [contents];
        dirty.add(sheetsByIndex[i]!.tree);
        recalculateOnOpen();
        return true;
      },
      remove(i: number, from: number, thru: number) {
        assertStructuralEdit();
        const sheet = sheetsByIndex[i];
        if (
          !sheet ||
          !coord(from, exchangeRowLimit) ||
          !coord(thru, exchangeRowLimit) ||
          from > thru
        )
          throw bad('行範囲が不正です。');
        const merges = child(sheet.tree, 'mergeCells');
        if (merges) {
          // Validate every intersection before modifying either the merge list or cells.
          const kept = merges.children.filter((merge) => {
            const parts = /^([A-Z]{1,3})([1-9]\d*):([A-Z]{1,3})([1-9]\d*)$/.exec(
              merge.attributes.ref ?? '',
            );
            const first = Number(parts?.[2]) - 1;
            const last = Number(parts?.[4]) - 1;
            if (
              merge.name !== 'mergeCell' ||
              !coord(first, 1_048_576) ||
              !coord(last, 1_048_576) ||
              first > last
            )
              throw bad('結合セルの範囲が不正です。');
            if (first > thru || last < from) return true;
            if (first < from || last > thru) throw bad('結合セルの一部だけは削除できません。');
            return false;
          });
          if (!kept.length)
            sheet.tree.children = sheet.tree.children.filter((item) => item !== merges);
          else if (kept.length !== merges.children.length) {
            merges.children = kept;
            merges.attributes.count = String(kept.length);
          }
        }
        const rows = data(sheet.tree);
        rows.children = rows.children.filter((r) => rowNum(r) < from || rowNum(r) > thru);
        sheet.tree.children = sheet.tree.children.filter((n) => n.name !== 'dimension');
        dirty.add(sheet.tree);
      },
      save() {
        if (!structureChanged && !dirty.size) return Buffer.from(bytes);
        const result: Record<string, string | Buffer> = { ...files };
        if (structureChanged) {
          result['xl/workbook.xml'] = serialize(workbook);
          result['xl/_rels/workbook.xml.rels'] = serialize(relations);
          result['[Content_Types].xml'] = serialize(types);
        }
        for (const s of sheetsByIndex) if (dirty.has(s.tree)) result[s.path] = serialize(s.tree);
        // A shared string may be newly referenced (clone) or no longer used
        // (edit/removal). Count is optional per OOXML; unique entries are unchanged.
        if (dirty.size && shared && shared.attributes.count !== undefined) {
          const attributes = { ...shared.attributes };
          delete attributes.count;
          delete attributes.uniqueCount;
          result['xl/sharedStrings.xml'] = serialize({ ...shared, attributes });
        }
        const output = workbookZip(result);
        if (output.length > exchangeLimit) throw bad('作業領域への保存は8MiB以内です。');
        return output;
      },
      get count() {
        return sheetsByIndex.length;
      },
    };
  } catch (error) {
    if (error instanceof StorageError) throw error;
    throw bad('未対応または破損したXLSXファイルです。');
  }
}
