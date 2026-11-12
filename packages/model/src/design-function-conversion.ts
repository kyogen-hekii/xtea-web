import {
  newFunction,
  newTable,
  primaryKey,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type ModelButton,
  type ScreenField,
} from './application';
import { nativeDefinitionsOf } from './native-definitions';
import { functionTableIO } from './modeler-table-io';
import { functionCalls } from './modeler-function-links';
import { editorSystemOf } from './editor-system';
import { modelerImportCamel, type DesignConversionPlan } from './design-runtime-conversion';

/** Pinned Editor ee19a276 DialogImportModel.java (DIM): function conversion is a separate
 * explicit selection from table conversion. No inferred I/O, business rules or source ownership. */
export function designFunctionRuntimeId(design: ModelDocument, fn: ModelFunction): string {
  const name =
    design.attributes.UseTableNameToCreateTable === 'true'
      ? fn.name
      : fn.attributes.Alias || fn.attributes.SortKey || '';
  return modelerImportCamel(name, design.attributes.DDLConvertCamel !== 'false').toUpperCase();
}
const order = (index: number) => String(index * 10).padStart(4, '0');
const buttons = (specs: [number, string, string, string][]): ModelButton[] =>
  specs.map(([position, number, caption, action]) => ({ position, number, caption, action }));
const exit: [number, string, string, string] = [0, '3', '閉じる', 'EXIT'];
const output: [number, string, string, string] = [6, '12', '出力', 'OUTPUT'];
const screen = (table: ModelTable, limit: number, excluded: string[] = []): ScreenField[] =>
  table.fields
    .filter((field) => !excluded.includes(field.id))
    .slice(0, limit)
    .map((field) => ({
      source: table.id + '.' + field.id,
      caption: '',
      options: '',
      visible: true,
    }));

/** DIM:1223–1287. Key internal identity and field external aliases remain separate. */
function fieldsOfDesignKey(
  design: ModelDocument,
  tableId: string,
  keyId: string,
  detail: boolean,
): string[] {
  const table = design.tables.find((table) => table.id === tableId);
  if (!table) return [];
  const mapped = (members: string[]) =>
    members.map((id) =>
      modelerImportCamel(
        table.fields.find((field) => field.id === id)?.attributes.Alias ?? '',
        design.attributes.DDLConvertCamel !== 'false',
      ),
    );
  const members = mapped(table.keys.find((key) => key.id === keyId)?.fields ?? []);
  if (members.includes('')) return [];
  return detail
    ? [...members, ...mapped(primaryKey(table)).filter((field) => !members.includes(field))]
    : members;
}
/** DIM:1075–1203. Preserve its actual key-ID lookup, including the common empty header-key
 * result (Driver falls back to PK). Do not replace this with a positional/domain guess. */
function nativeDetailKeys(
  design: ModelDocument,
  header: ModelTable,
  child: ModelTable,
  headerId: string,
  childId: string,
): { header: string[]; detail: string[] } | undefined {
  const headerPK = primaryKey(header),
    detailPK = primaryKey(child);
  if (!headerPK.length || !detailPK.length) return undefined;
  const types = (table: ModelTable, fields: string[]) =>
    fields.map((id) => table.fields.find((field) => field.id === id)?.type ?? '');
  const a = types(header, headerPK),
    b = types(child, detailPK);
  if (a.length < b.length && a.every((type) => b.includes(type))) {
    return {
      header: fieldsOfDesignKey(design, headerId, a.join(';'), false),
      detail: fieldsOfDesignKey(
        design,
        childId,
        [...a, ...b.filter((type) => !a.includes(type))].join(';'),
        true,
      ),
    };
  }
  const relation = design.relationships.find(
    (relation) =>
      relation.from === headerId && relation.to === childId && relation.type === 'REFFER',
  );
  if (!relation) return undefined;
  const from = fieldsOfDesignKey(design, headerId, relation.attributes.TableKey1ID ?? '', false);
  return from.length
    ? {
        header: from,
        detail: fieldsOfDesignKey(design, childId, relation.attributes.TableKey2ID ?? '', true),
      }
    : undefined;
}
/** DIM:2385–2458 prefers equal field IDs, then first equal Type; remaining keys retain order. */
function adjustedKeys(
  header: ModelTable,
  child: ModelTable,
  headerFields: string[],
  detailFields: string[],
): string[] {
  const rest = [...detailFields],
    result: string[] = [];
  for (const id of headerFields) {
    let index = rest.indexOf(id);
    if (index < 0)
      index = rest.findIndex(
        (member) =>
          child.fields.find((field) => field.id === member)?.type ===
          header.fields.find((field) => field.id === id)?.type,
      );
    if (index < 0) return detailFields;
    result.push(...rest.splice(index, 1));
  }
  return [...result, ...rest];
}

export function convertDesignFunctions(
  plan: DesignConversionPlan,
  design: ModelDocument,
  runtime: ModelDocument,
): void {
  const selected = plan.request.functions ?? [];
  const fail = (path: string, message: string) =>
    plan.issues.push({ document: design.id, target: path, severity: 'error', message });
  const definitions = nativeDefinitionsOf(design).entries;
  const types = definitions.filter((entry) => entry.kind === 'FunctionType');
  // DIM:1770–1796 consumes getElementsByTagName in XML order, not Modeler's
  // SortKey display order. Canonical entries retain that source/serialization order.
  const ioOrder = new Map(definitions.map((entry, index) => [entry.id, index]));
  for (const id of selected) {
    const path = 'functions[' + id + ']';
    const matches = design.functions.flatMap((fn, index) => (fn.id === id ? [{ fn, index }] : []));
    if (matches.length !== 1) {
      fail(path, '設計機能が欠落または重複しています。');
      continue;
    }
    const { fn, index } = matches[0]!;
    const targetId = (
      plan.request.functionIds?.[id] ?? designFunctionRuntimeId(design, fn)
    ).toUpperCase();
    if (
      plan.definition.designConversions?.some(
        (record) =>
          record.designDocument === design.id &&
          record.runtimeDocument === runtime.id &&
          record.entries.some(
            (entry) =>
              entry.kind === 'function' && entry.designId === id && entry.runtimeId !== targetId,
          ),
      )
    ) {
      fail(path + '/id', '変換済み機能の実行ID変更は拒否します。');
      continue;
    }
    if (!targetId || targetId.length > 128) {
      fail(
        path + '/id',
        '機能の実行ID（原典のSortKeyまたは明示ID）を入力してください。内部IDからは推測しません。',
      );
      continue;
    }
    if (
      plan.request.functionIds?.[id] !== undefined &&
      targetId !== designFunctionRuntimeId(design, fn)
    )
      plan.notes.push({
        path: path + '/id',
        message:
          '原典のOverrideIDとして明示IDを使用します。設計の外部ID: ' +
          (designFunctionRuntimeId(design, fn) || '未指定') +
          ' → 今回の実行ID: ' +
          targetId,
      });
    const declared = types.filter((entry) => entry.attributes.ID === fn.attributes.FunctionTypeID);
    const type = declared[0]?.attributes.SortKey?.trim() ?? '';
    if (
      declared.length !== 1 ||
      !['XF000', 'XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310', 'XF390'].includes(type)
    ) {
      fail(path + '/FunctionTypeID', '原典の8種類の機能タイプを一意に指定してください: ' + type);
      continue;
    }
    const old = runtime.functions.filter((item) => item.id === targetId);
    if (old.length > 1 || (old[0] && old[0].type !== type)) {
      fail(path, '既存機能IDが重複、または機能タイプの変更です。');
      continue;
    }
    if (
      selected.some(
        (other) =>
          other !== id &&
          (
            plan.request.functionIds?.[other] ??
            (design.functions.find((fn) => fn.id === other)
              ? designFunctionRuntimeId(
                  design,
                  design.functions.find((fn) => fn.id === other)!,
                )
              : '')
          ).toUpperCase() === targetId,
      )
    ) {
      fail(path + '/id', '複数の設計機能が同じ実行IDになります。');
      continue;
    }
    const groups = design.groups.filter((group) => group.id === fn.group);
    const groupId = groups[0]?.sortKey ?? groups[0]?.attributes?.SortKey ?? '';
    if (fn.group && (groups.length !== 1 || !groupId)) {
      fail(path + '/group', 'サブシステムの外部IDが未解決です。');
      continue;
    }
    if (groups[0] && !runtime.groups.some((group) => group.id === groupId))
      runtime.groups.push({
        id: groupId,
        name: groups[0].name,
        description: groups[0].description ?? '',
      });
    for (const [attribute, value] of Object.entries(fn.attributes))
      if (
        ![
          'ID',
          'Name',
          'SortKey',
          'Alias',
          'FunctionTypeID',
          'SubsystemID',
          'Summary',
          'Descriptions',
        ].includes(attribute)
      )
        plan.notes.push({
          path: path + '/@' + attribute,
          message:
            '原典の機能取込の対象外です。設計に保持し、実行しません: ' +
            (/password|secret|token/i.test(attribute) ? '（秘匿値）' : value),
        });
    const ios = functionTableIO(design, index).sort(
      (a, b) => ioOrder.get(a.id)! - ioOrder.get(b.id)!,
    );
    const positioned = (position: string, japanese: string) =>
      ios.filter(
        (io) =>
          io.attributes.Position === position ||
          (io.attributes.NameExtension ?? '').toUpperCase().startsWith(position) ||
          (io.attributes.Descriptions ?? '').toUpperCase().startsWith(japanese),
      );
    // DIM:1338–1350/1746–1796 uses table SortKey literally, not imported internal IDs or aliases.
    const resolve = (tableId: string) => {
      const source = design.tables.filter((table) => table.id === tableId);
      const target = runtime.tables.filter((table) => table.id === source[0]?.code);
      if (
        source.length !== 1 ||
        target.length !== 1 ||
        design.tables.filter((table) => table.code === source[0]?.code).length !== 1
      )
        fail(
          path + '/IOTable[' + tableId + ']',
          '原典のテーブル外部ID（SortKey）で実行テーブルを解決できません。先にテーブルを変換し、明示的なID対応を確認してください。',
        );
      return source.length === 1 &&
        target.length === 1 &&
        design.tables.filter((table) => table.code === source[0]?.code).length === 1
        ? { source: source[0]!, target: target[0]! }
        : undefined;
    };
    const primary = ['XF100', 'XF110', 'XF200', 'XF290'].includes(type);
    const headerType = ['XF300', 'XF310', 'XF390'].includes(type);
    const primaryIO = primary
      ? ios.length === 1
        ? ios
        : positioned('PRIMARY', '一次テーブル')
      : [];
    const headerIO = headerType ? positioned('HEADER', '見出しテーブル') : [];
    if ((primary && !primaryIO.length) || (headerType && !headerIO.length)) {
      fail(path + '/IOTable', 'Primary/Headerの位置づけがありません。推測はしません。');
      continue;
    }
    const ownerId = (primary ? primaryIO[0] : headerIO[0])?.attributes.TableID ?? '';
    const owner = type === 'XF000' ? undefined : resolve(ownerId);
    if (type !== 'XF000' && !owner) continue;
    const details = headerType
      ? positioned('DETAIL', '明細テーブル').flatMap((io) => {
          const table = resolve(io.attributes.TableID ?? '');
          if (!table || !owner) return [];
          const keys = nativeDetailKeys(
            design,
            owner.target,
            table.target,
            ownerId,
            io.attributes.TableID ?? '',
          );
          if (!keys) {
            fail(
              path + '/IOTable[' + io.attributes.ID + ']',
              '見出し・明細キーの対応を原典の規則で解決できません。',
            );
            return [];
          }
          return [{ ...table, keys }];
        })
      : [];
    if (headerType && (!details.length || details.length > 20)) {
      fail(path + '/Detail', '原典のキー対応を持つ明細を1～20個指定してください。');
      continue;
    }
    // DIM:2091 uses OR, not AND. Distribution 1.3.36 bytecode confirms the
    // two independent back-branches (PC 5110/5117). Do not silently turn its
    // out-of-range failure into success for fewer than 20 details.
    if (type === 'XF300' && !old[0] && details.length < 20) {
      fail(
        path + '/Detail',
        '公開原典のXF300初期生成は20件未満の明細で範囲外参照になります。この形はWebでは原子的に拒否します。設計は保持し、Editorで画面を明示的に作成できます。',
      );
      continue;
    }
    if (type === 'XF310' && details.length > 1)
      plan.notes.push({
        path,
        message: '原典のXF310は最初の明細だけを使用します。残りは設計に保持します。',
      });
    const fonts = [...editorSystemOf(runtime).printFonts].sort((a, b) =>
      (a.attributes.FontName ?? '') < (b.attributes.FontName ?? '')
        ? -1
        : (a.attributes.FontName ?? '') > (b.attributes.FontName ?? '')
          ? 1
          : 0,
    );
    if (['XF290', 'XF390'].includes(type) && !fonts.length) {
      fail(
        path + '/FontID',
        '原典の既定印刷フォントがありません。変換先の実行定義で印刷フォントを登録してください。',
      );
      continue;
    }
    const fontId = fonts[0]?.attributes.ID ?? fonts[0]?.id ?? '';
    let next = newFunction(targetId, owner?.target ?? newTable('script', ''), type);
    next.name = fn.name;
    next.group = groupId;
    next.columns = [];
    next.fields = [];
    next.buttons = [];
    next.attributes = {};
    if (type === 'XF000') {
      next.table = '';
      if (!old[0]?.scripts.length) {
        const commentParts = [
          { attribute: 'Summary', text: fn.attributes.Summary ?? '' },
          { attribute: 'Descriptions', text: fn.attributes.Descriptions ?? fn.description },
        ];
        // ECMAScript // comments end at LF, CR, LS or PS; legacy EOL decoding
        // must not promote description text into executable code either.
        const unsafe = commentParts.find((part) => /[\r\n\u2028\u2029]|#EOL#/.test(part.text));
        if (unsafe) {
          fail(
            path + '/' + unsafe.attribute,
            '複数行の説明を原典のXF000コメントへ安全に変換できません。説明は設計に保持し、実行スクリプトはEditorで明示的に編集してください。',
          );
          continue;
        }
        const comment = commentParts
          .filter((part) => part.text)
          .map((part) => '//' + part.text)
          .join('\n');
        next.scripts = comment
          ? [
              {
                id: 'execute',
                name: fn.name,
                event: 'execute',
                phase: '',
                text: comment + '\n',
                attributes: {},
              },
            ]
          : [];
      }
    }
    if (primary) next.attributes = { KeyFields: '', Size: 'AUTO', InitialMsg: '' };
    if (['XF100', 'XF110'].includes(type)) {
      next.columns = screen(owner!.target, 5);
      next.filters = screen(owner!.target, 3).map((filter) => ({
        ...filter,
        options: [
          'INTEGER',
          'SMALLINT',
          'BIGINT',
          'DOUBLE',
          'DOUBLE PRECISION',
          'REAL',
          'DECIMAL',
          'NUMERIC',
        ].includes(
          owner!.target.fields.find((field) => filter.source === owner!.target.id + '.' + field.id)!
            .type,
        )
          ? 'IGNORE_IF_ZERO'
          : '',
      }));
      next.attributes = { ...next.attributes, OrderBy: '', InitialListing: 'T' };
      if (type === 'XF100') {
        const calls = functionCalls(design, index);
        const target =
          calls.length === 1
            ? design.functions[calls[0]!.target.status === 'found' ? calls[0]!.target.index : -1]
            : undefined;
        next.attributes.DetailFunction =
          calls.length === 1 ? (target?.attributes.SortKey ?? '') : 'NONE';
        if (calls.length === 1 && !target)
          plan.issues.push({
            document: design.id,
            target: path + '/FunctionUsedByThis',
            severity: 'warning',
            message: '設計の呼出先が未解決です。原典と同じく実行の呼出先は空欄になります。',
          });
        next.buttons = buttons([exit, [3, '6', '追加', 'ADD'], output]);
      } else {
        next.attributes = {
          ...next.attributes,
          BatchTable: '',
          BatchKeyFields: '',
          BatchWithKeyFields: '',
        };
        next.buttons = buttons([
          exit,
          [2, '4', '前へ', 'PREV'],
          [4, '5', '次へ', 'NEXT'],
          [4, '5', '更新', 'UPDATE'],
          output,
        ]);
      }
    }
    if (type === 'XF200') {
      next.fields = screen(owner!.target, Infinity);
      next.buttons = buttons([
        exit,
        [2, '5', '編集', 'EDIT'],
        [3, '7', '複写', 'COPY'],
        [4, '9', '削除', 'DELETE'],
        output,
      ]);
    }
    const phrases = (table: ModelTable) => [
      {
        id: 'title',
        attributes: {
          Order: '0000',
          Block: 'HEADER',
          Value: '&Text(' + fn.name.replace('の印刷', '').replace('の発行', '') + ')',
          Alignment: 'CENTER',
          FontID: fontId,
          FontSize: '15',
          FontStyle: 'BOLD',
        },
      },
      ...screen(table, 5).map((field, i) => ({
        id: 'phrase-' + i,
        attributes: {
          Order: order(i + 1),
          Block: 'PARAGRAPH',
          Value: '&DataSource(' + field.source + ')',
          Alignment: 'LEFT',
          AlignmentMargin: '0',
          FontID: fontId,
          FontSize: '12',
          FontStyle: '',
        },
      })),
    ];
    if (['XF290', 'XF390'].includes(type)) {
      next.attributes = {
        ...next.attributes,
        PageSize: 'A4',
        Direction: type === 'XF290' ? 'NORMAL' : 'LANDSCAPE',
        Margins: '50;50;50;50',
        WithPageNumber: type === 'XF290' ? 'F' : 'T',
      };
      next.phrases = phrases(owner!.target);
    }
    if (headerType) {
      next.headerKeys = type === 'XF300' ? [] : primaryKey(owner!.target);
      next.fields = type === 'XF390' ? [] : screen(owner!.target, 7);
      next.attributes = {
        ...next.attributes,
        ...(type === 'XF300'
          ? { HeaderFunction: '', Size: 'AUTO' }
          : type === 'XF310'
            ? { Size: 'AUTO' }
            : {}),
      };
      const headerPK = primaryKey(owner!.target);
      // Native Detail has no business ID. Use a bounded Web identity, not the
      // table's external ID (which can be long or occur in more than one tab).
      const reserved = new Set(old[0]?.details.map((detail) => detail.id));
      const detailIdentity = (index: number) => {
        let id = 'detail-' + index;
        while (reserved.has(id)) id += '_';
        reserved.add(id);
        return id;
      };
      next.details = (type === 'XF310' ? details.slice(0, 1) : details).map(
        (detail, i): ModelFunction['details'][number] => ({
          id: detailIdentity(i),
          name: type === 'XF390' && details.length === 1 ? '' : detail.target.name,
          table: detail.target.id,
          headerFields: type === 'XF310' ? headerPK : detail.keys.header,
          keyFields:
            type === 'XF310'
              ? primaryKey(detail.target)
              : type === 'XF300'
                ? adjustedKeys(
                    owner!.target,
                    detail.target,
                    detail.keys.header,
                    detail.keys.detail.length ? detail.keys.detail : primaryKey(detail.target),
                  )
                : detail.keys.detail.length
                  ? detail.keys.detail
                  : primaryKey(detail.target),
          columns: screen(detail.target, 5, headerPK).map((field) =>
            type === 'XF390' ? { ...field, attributes: { Width: '19', Alignment: 'LEFT' } } : field,
          ),
          filters: [],
          scripts: [],
          buttons:
            type === 'XF300'
              ? buttons([exit, [2, '6', '追加', 'ADD'], [4, '8', '見出し', 'HEADER'], output])
              : [],
          attributes:
            type === 'XF390'
              ? {
                  Order: order(i + 1),
                  CaptionFontSize: '12',
                  CaptionFontStyle: '',
                  FontID: fontId,
                  FontSize: '10',
                  RowNoWidth: '5',
                }
              : type === 'XF300'
                ? {
                    Order: order(i + 1),
                    DetailFunction: 'NONE',
                    InitialMsg: '',
                    InitialListing: 'T',
                  }
                : {},
        }),
      );
      if (type === 'XF310')
        next.buttons = buttons([
          exit,
          [2, '5', '更新', 'UPDATE'],
          [4, '6', '行追加', 'ADD_ROW'],
          [5, '9', '行削除', 'REMOVE_ROW'],
          output,
        ]);
    }
    if (old[0]) {
      if (old[0].table !== next.table) {
        fail(
          path,
          '既存機能の主/見出しテーブル・キー変更は拒否します。実行画面の編集で対応を確認してください。',
        );
        continue;
      }
      // DIM:2460–2720 updates name/group and appends missing XF300/390 details only.
      const previous = old[0];
      for (const detail of previous.details) {
        if (!next.details.some((item) => item.table === detail.table))
          plan.differences.push({
            path: 'functions[' + targetId + ']/details[' + detail.id + ']',
            action: 'removed-retained',
            before: JSON.stringify(detail),
            after: '',
          });
      }
      plan.notes.push({
        path,
        message:
          '原典の更新取込と同じく、既存の画面・ルール・キー対応は保持します。XF300/XF390の未登録明細だけを追加します。',
      });
      const appended = next.details
        .filter((detail) => !previous.details.some((old) => old.table === detail.table))
        .map((detail, index) => {
          const table = runtime.tables.find((table) => table.id === detail.table)!;
          const headerKeys = primaryKey(owner!.target);
          return {
            ...detail,
            name: table.name,
            headerFields: headerKeys,
            keyFields: primaryKey(table),
            columns: screen(
              {
                ...table,
                fields: table.fields.filter((field) => !headerKeys.join(';').includes(field.id)),
              },
              5,
            ).map((field) =>
              type === 'XF390'
                ? { ...field, attributes: { Width: '19', Alignment: 'LEFT' } }
                : field,
            ),
            attributes:
              type === 'XF390'
                ? { ...detail.attributes, Order: order(index + 1) }
                : { Order: order(index + 1) },
          };
        });
      next = {
        ...previous,
        name: fn.name,
        group: groupId,
        details: ['XF300', 'XF390'].includes(type)
          ? [...previous.details, ...appended]
          : previous.details,
        ...(type === 'XF000' && !previous.scripts.length ? { scripts: next.scripts } : {}),
      };
    }
    if (JSON.stringify(old[0]) !== JSON.stringify(next))
      plan.differences.push({
        path: 'functions[' + targetId + ']',
        action: old[0] ? 'changed' : 'added',
        before: old[0] ? JSON.stringify(old[0]) : '',
        after: JSON.stringify(next),
      });
    runtime.functions = old[0]
      ? runtime.functions.map((item) => (item === old[0] ? next : item))
      : [...runtime.functions, next];
    plan.entries.push({
      kind: 'function',
      designTable: id,
      designId: id,
      runtimeTable: 'functions',
      runtimeId: targetId,
      ...(fn.sourceNodeId ? { sourceNodeId: fn.sourceNodeId } : {}),
    });
    plan.notes.push({
      path,
      message:
        '原典の初期画面だけを生成します。入出力の操作指示・外部資料・業務説明は設計に保持し、実行ルールに書き換えません。',
    });
  }
  for (const entry of plan.entries.filter((entry) => entry.kind === 'function')) {
    const fn = runtime.functions.find((fn) => fn.id === entry.runtimeId);
    const call = fn?.type === 'XF100' ? fn.attributes.DetailFunction : '';
    if (call && call !== 'NONE' && !runtime.functions.some((target) => target.id === call))
      plan.issues.push({
        document: runtime.id,
        target: 'functions[' + entry.runtimeId + ']/DetailFunction',
        severity: 'warning',
        message:
          '原典の呼出先IDに対応する実行機能がありません: ' +
          call +
          '（機能を変換するか、Editorで呼出先を確認してください）',
      });
  }
}
