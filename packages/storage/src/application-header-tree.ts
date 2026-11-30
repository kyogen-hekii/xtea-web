import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  driverPromptTrim,
  functionFixedWhere,
  isLongTransfer,
  temporalFilterValue,
  primaryKey,
  screenStructureLayout,
  unpadChar,
  type HeaderTreeAction,
  type HeaderTreeDirection,
  type HeaderTreeNode,
  type HeaderTreeView,
  type ModelDocument,
  type ModelField,
  type ModelFunction,
  type ModelTable,
  type RecordValues,
  type ScriptParameters,
} from '@xtea/model';
import { StorageError } from './errors';
import { boundNativeValue, boundValue, fail, wire } from './application-record-values';
import { quoteIdentifier as quote } from './application-store';
import { assertRuntimeReadFields, referenceTable } from './application-reference-table';
import { headerKeyFields, headerKeySqlValue } from './application-header-key-input';
import { compileFixedWhere, FIXED_WHERE_ALIAS } from './application-fixed-where';
import { orderedExpression, registerQueryFunctions } from './application-sql';
import { withWorkspaceReadDependency } from './sqlite-workspace-view';

type Row = Record<string, SQLOutputValue>;
type Node = Omit<HeaderTreeNode, 'children'> & {
  key: RecordValues;
  ancestry: readonly string[];
  children?: Node[];
};
const MAX_BRANCH = 1000;
const MAX_NODES = 5000;
const MAX_DEPTH = 64;
class TreeBranchLimit extends StorageError {}
const textKey = (field: ModelField) => ['CHAR', 'VARCHAR', 'LONG VARCHAR'].includes(field.type);
const integerKey = (field: ModelField) => /^(SMALLINT|INTEGER|BIGINT)$/.test(field.type);
const decimalKey = (field: ModelField) => /^(DECIMAL|NUMERIC)$/.test(field.type);
const timestampKey = (field: ModelField) => /^(DATETIME|TIMESTAMP)$/.test(field.type);
const temporalKey = (field: ModelField) => /^(DATE|TIME)$/.test(field.type) || timestampKey(field);

/** Each occurrence belongs to its own path, not a global set of visited records. */
export class HeaderTree {
  private root?: Node;
  private selected?: Node;
  private direction: HeaderTreeDirection = 'forward';
  private size = 0;
  private readonly nodes = new Map<string, Node>();
  private readonly keys: ModelField[];
  private readonly layout: NonNullable<ReturnType<typeof screenStructureLayout>>;
  private readonly relation: ModelTable;
  private readonly order: { id: string; desc: boolean }[];
  private readonly rootLabel: (header: Row) => string;
  private readonly nodeLabel: (header: Row, edge: Row) => string;
  private readonly icon: (header: Row) => string | undefined;
  private readonly headerFields = new Set<string>();
  private readonly edgeFields = new Set<string>();

  constructor(
    private document: ModelDocument,
    private fn: ModelFunction,
    private header: ModelTable,
  ) {
    this.layout = screenStructureLayout(document, fn)!;
    if (this.layout.problems.length) fail(this.layout.problems[0]!.message);
    const a = fn.attributes;
    this.relation = document.tables.find(({ id }) => this.layout.table === id)!;
    this.keys = headerKeyFields(fn, header);
    this.keys.forEach(({ id }) => this.field(header, id, this.headerFields));
    for (const fields of [this.layout.upper, this.layout.child]) {
      if (new Set(fields).size !== fields.length) fail('構成キーに重複項目があります。');
      fields.forEach((id, index) => {
        const field = this.field(this.relation, id, this.edgeFields);
        const key = this.keys[index]!;
        if (
          !(
            (textKey(key) && textKey(field)) ||
            (integerKey(key) && integerKey(field)) ||
            (decimalKey(key) && decimalKey(field) && field.scale === key.scale) ||
            (timestampKey(key) && timestampKey(field)) ||
            (field.type === key.type && !decimalKey(key))
          )
        )
          fail('構成キーの型・小数桁を見出しキーに合わせてください: ' + id);
      });
    }
    this.order = tokens(this.layout.orderBy).map((entry) => {
      const [, id, mode] = /^(.*?)(?:\(([AD])\))?$/.exec(entry)!;
      this.field(this.relation, id!, this.edgeFields);
      return { id: id!, desc: mode === 'D' };
    });
    for (const id of primaryKey(this.relation)) {
      if (!this.order.some((entry) => entry.id === id)) {
        this.field(this.relation, id, this.edgeFields);
        this.order.push({ id, desc: false });
      }
    }
    this.rootLabel = this.template(a.StructureRootText, true);
    this.nodeLabel = this.template(a.StructureNodeText, false);
    this.icon = this.iconMapping();
  }

  private iconMapping() {
    const layout = this.layout;
    const fallback = layout.defaultIcon || undefined;
    // XF300 splits native icon values without trimming the configured keys,
    // then strips apostrophes. Only the looked-up row value is Java-trimmed.
    const values = layout.iconValues.split(';').filter(Boolean);
    const icons = tokens(layout.icons);
    if (!layout.iconField && !values.length && !icons.length) return () => fallback;
    if (!layout.iconField || !values.length || values.length !== icons.length || icons.length > 64)
      fail('構成ツリーのアイコン項目・値・ファイル名を対応させてください（最大64件）。');
    const field = this.field(this.header, layout.iconField, this.headerFields);
    const literal = textKey(field) || field.type === 'CLOB' || temporalKey(field);
    if (!literal && !integerKey(field))
      fail('構成ツリーのアイコン項目は文字型・日時型・整数型が必要です。');
    const key = (value: string) => {
      if (literal) return driverPromptTrim(value);
      if (
        !/^[+-]?\d{1,10}$/.test(value) ||
        Number(value) < -2147483648 ||
        Number(value) > 2147483647
      )
        return undefined;
      return String(Number(value));
    };
    const mapping = new Map<string, string>();
    for (const [i, value] of values.entries()) {
      const stripped = value.replaceAll("'", '');
      const normalized = literal ? stripped : key(stripped);
      if (normalized === undefined || mapping.has(normalized))
        fail('構成ツリーのアイコン値が不正または重複しています。');
      mapping.set(normalized, icons[i]!);
    }
    return (header: Row) => {
      const value = wire(header[field.id]);
      return (value === null ? undefined : mapping.get(key(value) ?? '\0')) ?? fallback;
    };
  }

  private keyPredicate(field: ModelField) {
    const sql = quote(field.id);
    if (textKey(field)) return `rtrim(${sql}) = ?`;
    if (temporalKey(field)) return `xtea_filter_time(${sql}, '${field.type}') = ?`;
    return `${orderedExpression(field, sql)} = ${orderedExpression(field, '?')}`;
  }

  private keyValue(table: ModelTable, field: ModelField, value: string) {
    if (textKey(field)) return unpadChar(value);
    if (temporalKey(field)) {
      try {
        return temporalFilterValue(field, value, 'EQ');
      } catch {
        return fail('構成キーの日時を確認してください: ' + field.id);
      }
    }
    if (integerKey(field)) {
      if (!/^[+-]?\d{1,20}$/.test(value)) fail('構成キーの整数を確認してください。');
      const integer = BigInt(value);
      if (integer < -(2n ** 63n) || integer >= 2n ** 63n)
        fail('構成キーの整数範囲を確認してください。');
      return integer;
    }
    return table === this.header
      ? boundValue(table, field.id, headerKeySqlValue(field, value))
      : boundNativeValue(table, field.id, value);
  }

  private field(table: ModelTable, id: string, projection: Set<string>) {
    const field = table.fields.find((item) => item.id === id && !item.virtual);
    if (!field) fail('構成ツリーの物理項目を確認してください: ' + table.id + '.' + id);
    projection.add(id);
    return field;
  }

  private template(value: string | undefined, root: boolean) {
    const parts = tokens(value).map((token): ((header: Row, edge?: Row) => string) => {
      // Native semicolon tokens containing quotation marks are literal text.
      if (token.includes("'")) return () => token.replaceAll("'", '');
      const label = (value: SQLOutputValue | undefined) => driverPromptTrim(wire(value) ?? '');
      const sections = token.split('.');
      if (root && sections.length === 1) {
        this.field(this.header, token, this.headerFields);
        return (header) => label(header[token]);
      }
      if (!root && sections.length === 2) {
        const [table, id] = sections as [string, string];
        if (table === this.header.id) {
          this.field(this.header, id, this.headerFields);
          return (header) => label(header[id]);
        }
        if (table === this.relation.id) {
          this.field(this.relation, id, this.edgeFields);
          return (_, edge) => label(edge?.[id]);
        }
      }
      return fail('構成ツリーのテキスト式を確認してください: ' + token);
    });
    return (header: Row, edge?: Row) => parts.map((part) => part(header, edge)).join('');
  }

  private lookup(db: DatabaseSync, key: RecordValues) {
    if (this.keys.some(({ id }) => key[id] == null)) return undefined;
    registerQueryFunctions(db);
    const fixed = compileFixedWhere(
      db,
      this.header,
      functionFixedWhere(this.fn),
      FIXED_WHERE_ALIAS,
      undefined,
      this.document,
    );
    const where =
      ' WHERE ' +
      this.keys.map((field) => this.keyPredicate(field)).join(' AND ') +
      (fixed.sql ? ' AND (' + fixed.sql + ')' : '');
    const params = this.keys
      .map((field) => this.keyValue(this.header, field, key[field.id]!))
      .concat(fixed.params);
    assertRuntimeReadFields(db, this.document, this.header, this.headerFields);
    const rows = withWorkspaceReadDependency(db, this.header, where, params, () => {
      const select = db.prepare(
        'SELECT ' +
          [...this.headerFields].map(quote).join(', ') +
          ' FROM ' +
          referenceTable(db, this.document, this.header) +
          ' AS ' +
          quote(FIXED_WHERE_ALIAS) +
          where +
          ' LIMIT 2',
      );
      select.setReadBigInts(true);
      return select.all(...params);
    });
    if (rows.length > 1) fail('構成ノードの見出しキーが一意ではありません。');
    return rows[0];
  }

  private node(
    key: RecordValues,
    ancestry: readonly string[],
    status: Node['status'],
    text?: string,
    icon?: string,
  ): Node {
    return {
      id: randomUUID(),
      key,
      ancestry,
      status,
      ...(icon ? { icon } : {}),
      label:
        text ||
        Object.values(key)
          .map((value) => value ?? 'NULL')
          .join(' / '),
    };
  }

  private keyFrom(row: Row, ids = this.keys.map(({ id }) => id)): RecordValues {
    return Object.fromEntries(
      this.keys.map((field, i) => [field.id, wire(row[ids[i]!], field.type === 'CHAR')]),
    );
  }

  private children(db: DatabaseSync, node: Node, direction: HeaderTreeDirection, existing: number) {
    const from = direction === 'forward' ? this.layout.upper : this.layout.child;
    const to = direction === 'forward' ? this.layout.child : this.layout.upper;
    const fields = from.map((id) => this.relation.fields.find((field) => field.id === id)!);
    const where = ' WHERE ' + fields.map((field) => this.keyPredicate(field)).join(' AND ');
    const params = fields.map((field, i) =>
      this.keyValue(this.relation, field, node.key[this.keys[i]!.id]!),
    );
    const order = this.order.map(
      ({ id, desc }) =>
        orderedExpression(
          this.relation.fields.find((field) => field.id === id)!,
          quote(id),
        ) + (desc ? ' DESC' : ' ASC'),
    );
    assertRuntimeReadFields(db, this.document, this.relation, this.edgeFields);
    const rows = withWorkspaceReadDependency(db, this.relation, where, params, () => {
      const select = db.prepare(
        'SELECT ' +
          [...this.edgeFields].map(quote).join(', ') +
          ' FROM ' +
          referenceTable(db, this.document, this.relation) +
          where +
          (order.length ? ' ORDER BY ' + order.join(', ') : '') +
          ' LIMIT ' +
          (MAX_BRANCH + 1),
      );
      select.setReadBigInts(true);
      return select.all(...params);
    });
    if (rows.length > MAX_BRANCH || existing + rows.length > MAX_NODES)
      throw new TreeBranchLimit('構成ツリーの表示上限です（枝1000件・全体5000件）。', 422);
    const ancestry = [...node.ancestry, JSON.stringify(node.key)];
    if (rows.length && ancestry.length >= MAX_DEPTH)
      throw new TreeBranchLimit('構成ツリーの深さは64段までです。', 422);
    return rows.map((row) => {
      const key = this.keyFrom(row, to);
      const header = this.lookup(db, key);
      if (!header) return this.node(key, ancestry, 'missing');
      const canonical = this.keyFrom(header);
      return this.node(
        canonical,
        ancestry,
        ancestry.includes(JSON.stringify(canonical)) ? 'cycle' : 'available',
        this.nodeLabel(header, row),
        this.icon(header),
      );
    });
  }

  reset(db: DatabaseSync, parameters: ScriptParameters, selectedKey?: RecordValues) {
    const key: RecordValues =
      selectedKey ??
      Object.fromEntries(
        this.keys.map(({ id }) => {
          // Native tree setup (XF300.java:7889–7896, 7948–7956) reads bare keys
          // first. A qualified NULL aborts header fetch before it is copied to
          // the bare slot, so the tree can still use that slot without loading a header.
          const source = this.header.id + '.' + id;
          const value = Object.hasOwn(parameters, id) ? parameters[id] : parameters[source];
          return [
            id,
            value == null ? null : isLongTransfer(value) ? value.$xteaLong : String(value),
          ];
        }),
      );
    this.rebuild(db, key, this.direction, selectedKey !== undefined);
  }

  private rebuild(
    db: DatabaseSync,
    key: RecordValues,
    direction: HeaderTreeDirection,
    selected: boolean,
  ) {
    const header = this.lookup(db, key);
    const root =
      header &&
      this.node(this.keyFrom(header), [], 'available', this.rootLabel(header), this.icon(header));
    if (root) root.children = this.children(db, root, direction, 1);
    // No partial update if a query or a limit refused this branch.
    this.root = root;
    this.selected = selected ? root : undefined;
    this.direction = direction;
    this.nodes.clear();
    if (root) this.nodes.set(root.id, root);
    for (const child of root?.children ?? []) this.nodes.set(child.id, child);
    this.size = this.nodes.size;
  }

  validate(action: HeaderTreeAction, source: string | undefined) {
    if (action === 'headerTreeDirection') {
      if (!this.root || (source !== 'forward' && source !== 'reverse'))
        throw new StorageError('構成ツリーの展開方向を確認してください。', 422);
      return;
    }
    const node = this.nodes.get(source ?? '');
    if (!node || node.status !== 'available' || (action === 'headerTreeExpand' && node.children))
      throw new StorageError('表示された構成ノードを選び直してください。', 409);
  }

  change(db: DatabaseSync, action: Exclude<HeaderTreeAction, 'headerTreeSelect'>, source: string) {
    this.validate(action, source);
    try {
      if (action === 'headerTreeDirection') {
        if (source === this.direction) return '';
        const key = this.selected?.key ?? this.root!.key;
        if (!this.lookup(db, key)) return '構成ノードの見出しが見つかりません。';
        this.rebuild(db, key, source as HeaderTreeDirection, !!this.selected);
      } else {
        const node = this.nodes.get(source)!;
        if (!this.lookup(db, node.key)) {
          node.status = 'missing';
          return '構成ノードの見出しが見つかりません。';
        }
        const children = this.children(db, node, this.direction, this.size);
        for (const child of children) this.nodes.set(child.id, child);
        this.size += children.length;
        node.children = children;
      }
      return '';
    } catch (error) {
      if (error instanceof TreeBranchLimit) return error.message;
      throw error;
    }
  }

  selection(db: DatabaseSync, id: string) {
    this.validate('headerTreeSelect', id);
    const node = this.nodes.get(id)!;
    if (node === this.selected) return { message: '' };
    if (!this.lookup(db, node.key)) {
      node.status = 'missing';
      return { message: '構成ノードの見出しが見つかりません。' };
    }
    return { key: { ...node.key }, message: '' };
  }

  markSelected(id: string) {
    this.selected = this.nodes.get(id);
  }

  /** Historical private presenter exposes just the first-level selectable offers. */
  firstLevel() {
    return (this.root?.children ?? [])
      .filter(({ status }) => status === 'available')
      .map(({ id, label }) => ({ id, label }));
  }

  view(): HeaderTreeView {
    const project = ({ id, label, status, children, icon }: Node): HeaderTreeNode => ({
      id,
      label,
      status,
      ...(icon ? { icon } : {}),
      ...(children ? { children: children.map(project) } : {}),
    });
    return {
      direction: this.direction,
      root: this.root && project(this.root),
      selected: this.selected?.id,
    };
  }
}

function tokens(value = '') {
  return value
    .split(';')
    .map((token) => token.trim())
    .filter(Boolean);
}
