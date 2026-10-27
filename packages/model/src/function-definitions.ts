import type { ModelDocument, ModelFunction } from './application';
import type { XmlNode } from './legacy';
import { timerOptionProblem } from './timer';

/** Older saved imports did not project phrases. Materialize only on editing; an explicit [] wins. */
export function functionPhrases(
  document: ModelDocument,
  fn: ModelFunction,
): NonNullable<ModelFunction['phrases']> {
  if (fn.phrases !== undefined) return fn.phrases;
  if (!document.sourceTree || !['XF290', 'XF390'].includes(fn.type)) return [];
  const root = JSON.parse(document.sourceTree) as XmlNode;
  const owners = root.children.filter(
    (node) =>
      node.name === 'Function' &&
      (fn.sourceNodeId ? node.id === fn.sourceNodeId : node.attributes.ID === fn.id),
  );
  if (owners.length !== 1) return [];
  return owners[0]!.children
    .filter((node) => node.name === (fn.type === 'XF290' ? 'Phrase' : 'HeaderPhrase'))
    .sort((a, b) => {
      const left = a.attributes.Order ?? '';
      const right = b.attributes.Order ?? '';
      return left < right ? -1 : left > right ? 1 : 0;
    })
    .map((node) => ({ id: node.id, sourceNodeId: node.id, attributes: { ...node.attributes } }));
}

/** XeafFileFormat.pdf (Driver 1.3.36), scoped attributes, not runtime capability claims. */
export const functionTypes = [
  'XF000',
  'XF100',
  'XF110',
  'XF200',
  'XF290',
  'XF300',
  'XF310',
  'XF390',
] as const;
const words = (text: string) => text.split(' ');
const common = 'ID Type SubsystemID Name ';
const screen = words('DataSource Order FieldOptions');
const button = words('Position Number Caption Action');
const phrase = words(
  'Block Order Value Alignment AlignmentMargin SpacingAfter FontID FontSize FontStyle',
);
const pdfFunctionAttributes: Readonly<Record<string, readonly string[]>> = {
  XF000: words(common + 'TimerOption TimerMessage ServiceName Script'),
  XF100: words(
    common +
      'PrimaryTable KeyFields OrderBy FixedWhere DetailFunction ParmType ParmAdditional InitialListing ProcessRowIfOnlyOne Size InitialReadCount InitialMsg',
  ),
  'XF100/Column': screen,
  'XF100/Filter': screen,
  'XF100/Button': button,
  XF110: words(
    common +
      'PrimaryTable KeyFields OrderBy FixedWhere Size InitialReadCount InitialListing InitialMsg BatchTable BatchKeyFields BatchWithKeyFields BatchRecordFunction BatchRecordFunctionMsg',
  ),
  'XF110/Column': screen,
  'XF110/Filter': screen,
  'XF110/BatchField': screen,
  'XF110/Button': button,
  XF200: words(
    common +
      'PrimaryTable KeyFields FixedWhere FunctionAfterInsert Size UpdateOnly InitialMsg DataName',
  ),
  'XF200/Field': screen,
  'XF200/Tab': ['Caption'],
  'XF200/Tab/TabField': screen,
  'XF200/Button': button,
  XF290: words(common + 'PrimaryTable KeyFields PageSize Direction Margins WithPageNumber'),
  'XF290/Phrase': phrase,
  XF300: words(
    common +
      'HeaderTable HeaderKeyFields FixedWhere HeaderFunction HeaderParmAdditional Size StructureTable StructureUpperKeys StructureChildKeys StructureOrderBy StructureRootText StructureNodeText StructureNodeDefaultIcon StructureNodeIconsFieldID StructureNodeIconsFieldValues StructureNodeIcons StructureViewWidth StructureViewTitle',
  ),
  'XF300/Field': screen,
  'XF300/Detail': words(
    'Caption Order Table KeyFields HeaderKeyFields OrderBy FixedWhere DetailFunction ParmType ParmAdditional InitialReadCount InitialListing InitialMsg',
  ),
  'XF300/Detail/Column': screen,
  'XF300/Detail/Filter': screen,
  'XF300/Detail/Button': button,
  XF310: words(
    common +
      'HeaderTable HeaderKeyFields HeaderFixedWhere DetailTable DetailKeyFields DetailFixedWhere DetailOrderBy StartInAddMode Size InitialMsg',
  ),
  'XF310/Field': screen,
  'XF310/Column': screen,
  'XF310/AddRowListColumn': screen,
  'XF310/AddRowListButton': button,
  'XF310/Button': button,
  XF390: words(
    common +
      'HeaderTable HeaderKeyFields HeaderFixedWhere DetailTable DetailKeyFields DetailFixedWhere DetailOrderBy PageSize Direction Margins WithPageNumber',
  ),
  'XF390/HeaderPhrase': phrase,
  'XF390/Column': words('DataSource Order Width Alignment FieldOptions'),
  'XF390/Detail': words(
    'Caption CaptionFontSize CaptionFontStyle Order Table KeyFields HeaderKeyFields OrderBy FixedWhere FontID FontSize FontStyle',
  ),
  'XF390/Detail/Column': words('DataSource Order Width Alignment FieldOptions'),
};
/** Additional attributes documented by the hash-matched HTML help and pinned Java. */
export const functionHelpAttributes: Readonly<Record<string, readonly string[]>> = {
  XF200: ['ContinueAdd'],
  'XF290/Phrase': ['MarginLeft', 'MarginRight'],
  'XF390/HeaderPhrase': ['MarginLeft', 'MarginRight'],
  'XF390/Detail': ['RowNoWidth'],
};
export const functionAttributeMatrix: Readonly<Record<string, readonly string[]>> =
  Object.fromEntries(
    Object.entries(pdfFunctionAttributes).map(([scope, names]) => [
      scope,
      [...names, ...(functionHelpAttributes[scope] ?? [])],
    ]),
  );

export type FunctionAttributeKind = 'text' | 'multiline' | 'integer' | 'decimal' | 'boolean';
export function functionAttributeKind(name: string): FunctionAttributeKind {
  if (
    [
      'InitialListing',
      'ProcessRowIfOnlyOne',
      'UpdateOnly',
      'StartInAddMode',
      'WithPageNumber',
      'ContinueAdd',
    ].includes(name)
  )
    return 'boolean';
  if (
    [
      'InitialReadCount',
      'StructureViewWidth',
      'FontSize',
      'CaptionFontSize',
      'Width',
      'RowNoWidth',
    ].includes(name)
  )
    return 'integer';
  if (['AlignmentMargin', 'SpacingAfter', 'MarginLeft', 'MarginRight'].includes(name))
    return 'decimal';
  if (
    [
      'Script',
      'Value',
      'InitialMsg',
      'TimerMessage',
      'BatchRecordFunctionMsg',
      'FixedWhere',
      'HeaderFixedWhere',
      'DetailFixedWhere',
    ].includes(name)
  )
    return 'multiline';
  return 'text';
}
export function functionAttributeChoices(
  name: string,
  type?: string,
): readonly string[] | undefined {
  return (
    {
      Alignment: ['LEFT', 'CENTER', 'RIGHT'],
      Direction: ['NORMAL', 'LANDSCAPE'],
      PageSize: ['A2', 'A3', 'A4', 'A5', 'A6', 'B2', 'B3', 'B4', 'B5', 'B6', 'LETTER'],
      FontStyle: ['NORMAL', 'BOLD', 'ITALIC', 'BOLDITALIC', 'UNDERLINE'],
      CaptionFontStyle: ['NORMAL', 'BOLD', 'ITALIC', 'BOLDITALIC', 'UNDERLINE'],
      Block: type === 'XF390' ? ['HEADER', 'PARAGRAPH', 'FOOTER'] : ['HEADER', 'PARAGRAPH'],
      ParmType: ['KEYS', 'COLUMNS'],
    } as Record<string, string[]>
  )[name];
}
const split = (text: string) =>
  text
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);
/** Typed canonical projections always win over the imported attribute snapshot. */
export function functionAttributeValue(fn: ModelFunction, name: string): string {
  switch (name) {
    case 'ID':
      return fn.id;
    case 'Type':
      return fn.type;
    case 'Name':
      return fn.name;
    case 'SubsystemID':
      return fn.group;
    case 'PrimaryTable':
    case 'HeaderTable':
      return fn.table;
    case 'HeaderKeyFields':
      return fn.headerKeys.join(';');
    case 'HeaderFixedWhere':
      return fn.attributes.FixedWhere ?? fn.attributes.HeaderFixedWhere ?? '';
    case 'Script':
      // Mandatory canonical collections distinguish an explicit empty/delete from
      // optional, not-yet-projected content (such as phrases). Never revive a snapshot.
      return fn.scripts.find((script) => script.event === 'execute')?.text ?? '';
    default: {
      // Compatibility root controls alias the first canonical block, never an
      // obsolete imported snapshot. Import normalization itself follows native keys.
      if (['XF310', 'XF390'].includes(fn.type)) {
        const detail = fn.details[0];
        if (name === 'DetailTable') return detail?.table ?? '';
        if (name === 'DetailKeyFields') return detail?.keyFields.join(';') ?? '';
        if (name === 'DetailFixedWhere') return detail?.attributes.FixedWhere ?? '';
        if (name === 'DetailOrderBy') return detail?.attributes.OrderBy ?? '';
      }
      return fn.attributes[name] ?? '';
    }
  }
}
export function editFunctionAttribute(
  fn: ModelFunction,
  name: string,
  value: string,
): ModelFunction {
  switch (name) {
    case 'ID':
      return { ...fn, id: value };
    case 'Type':
      return { ...fn, type: value };
    case 'Name':
      return { ...fn, name: value };
    case 'SubsystemID':
      return { ...fn, group: value };
    case 'PrimaryTable':
    case 'HeaderTable':
      return { ...fn, table: value };
    case 'HeaderKeyFields':
      return {
        ...fn,
        headerKeys: split(value),
        ...(fn.type === 'XF310'
          ? { details: fn.details.map((detail) => ({ ...detail, headerFields: split(value) })) }
          : {}),
      };
    case 'HeaderFixedWhere':
      return {
        ...fn,
        attributes: { ...fn.attributes, FixedWhere: value, HeaderFixedWhere: value },
      };
    case 'Script': {
      const script = fn.scripts.find((item) => item.event === 'execute');
      return {
        ...fn,
        attributes: { ...fn.attributes, Script: value.replaceAll('\n', '#EOL#') },
        scripts: script
          ? fn.scripts.map((item) => (item === script ? { ...item, text: value } : item))
          : [
              ...fn.scripts,
              {
                id: `${fn.id}-execute`,
                name: fn.name,
                event: 'execute',
                phase: '',
                text: value,
                attributes: {},
              },
            ],
      };
    }
    default: {
      if (
        ['XF310', 'XF390'].includes(fn.type) &&
        name.startsWith('Detail') &&
        ['DetailTable', 'DetailKeyFields', 'DetailFixedWhere', 'DetailOrderBy'].includes(name)
      ) {
        const detail = fn.details[0] ?? {
          id: 'detail',
          name: '',
          table: '',
          headerFields: [],
          keyFields: [],
          columns: [],
          filters: [],
          buttons: [],
          scripts: [],
          attributes: {},
        };
        const next =
          name === 'DetailTable'
            ? { ...detail, table: value }
            : name === 'DetailKeyFields'
              ? { ...detail, keyFields: split(value) }
              : {
                  ...detail,
                  attributes: {
                    ...detail.attributes,
                    [name === 'DetailFixedWhere' ? 'FixedWhere' : 'OrderBy']: value,
                  },
                };
        return { ...fn, details: [next, ...fn.details.slice(1)] };
      }
      return { ...fn, attributes: { ...fn.attributes, [name]: value } };
    }
  }
}
export type FunctionDefinitionProblem = { path: string; message: string };
/** Editing legality only; runtime availability is diagnosed separately, never a save barrier. */
export function functionDefinitionProblems(
  _document: ModelDocument,
  fn: ModelFunction,
): FunctionDefinitionProblem[] {
  const result: FunctionDefinitionProblem[] = [];
  const add = (path: string, message: string) => result.push({ path, message });
  const checkAttributes = (attributes: Record<string, string>, path = '') => {
    for (const [name, value] of Object.entries(attributes)) {
      if (!value) continue;
      const kind = functionAttributeKind(name);
      if (
        (kind === 'integer' && (!/^\+?\d+$/.test(value) || Number(value) > 2147483647)) ||
        (kind === 'decimal' &&
          (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) ||
            !Number.isFinite(Number(value))))
      )
        add(path + name, `${name}: 数値の形式を確認してください。`);
      if (
        ['FontSize', 'CaptionFontSize'].includes(name) &&
        /^\d+$/.test(value) &&
        (Number(value) < 8 || Number(value) > 40)
      )
        add(path + name, `${name}: 8〜40を指定してください。`);
      if (
        name === 'StructureViewWidth' &&
        /^\d+$/.test(value) &&
        (Number(value) < 50 || Number(value) > 500)
      )
        add(path + name, 'StructureViewWidth: 50〜500を指定してください。');
      if (kind === 'boolean' && value !== 'T' && value !== 'F')
        add(path + name, `${name}: T / F を指定してください。`);
    }
  };
  checkAttributes(fn.attributes);
  if (_document.kind === 'runtime' && fn.type === 'XF000') {
    const problem = timerOptionProblem(fn.attributes.TimerOption ?? '');
    if (problem) add('TimerOption', problem);
  }
  if (['XF290', 'XF390'].includes(fn.type)) {
    for (const name of ['PageSize', 'Direction']) {
      const value = fn.attributes[name];
      if (value && !functionAttributeChoices(name, fn.type)!.includes(value))
        add(name, `${name}: 未対応の値です: ${value}`);
    }
    if (fn.attributes.Margins) {
      const values = fn.attributes.Margins.split(';');
      if (
        values.length !== 4 ||
        values.some(
          (value) => !value.trim() || !Number.isFinite(Number(value)) || Number(value) < 0,
        )
      )
        add('Margins', 'Margins: 左;右;上;下 の非負数を指定してください。');
    }
    if (fn.type === 'XF290' && fn.attributes.KeyFields) {
      const keys = fn.attributes.KeyFields.split(';').map((value) => value.trim());
      const table = _document.tables.find((table) => table.id === fn.table);
      if (
        new Set(keys).size !== keys.length ||
        keys.some((key) => !table?.fields.some((field) => field.id === key && !field.virtual))
      )
        add('KeyFields', 'PDFの処理キーを確認してください。');
    }
  }
  const allowed: Record<string, string[]> = {
    columns: ['XF100', 'XF110', 'XF390'],
    fields: ['XF200', 'XF300', 'XF310'],
    filters: ['XF100', 'XF110'],
    buttons: ['XF100', 'XF110', 'XF200', 'XF310'],
    details: ['XF300', 'XF310', 'XF390'],
    batchFields: ['XF110'],
    tabs: ['XF200'],
    phrases: ['XF290', 'XF390'],
  };
  // XF310 stores columns on its synthetic detail; older saves also have the root projection.
  if (fn.type === 'XF310') allowed.columns!.push('XF310');
  for (const [name, types] of Object.entries(allowed)) {
    const entries = (fn as unknown as Record<string, unknown>)[name];
    if (Array.isArray(entries) && entries.length && !types.includes(fn.type))
      add(
        name,
        `${fn.type} では ${name} を定義できません。削除または機能タイプを修正してください。`,
      );
  }
  if (fn.addRowList && fn.type !== 'XF310') add('addRowList', '行追加候補はXF310専用です。');
  if (fn.type === 'XF310' && fn.details.length > 1) add('details', 'XF310の明細は1つだけです。');
  if (fn.type === 'XF390' && fn.details.length > 10)
    add('details', 'XF390の表ブロックは最大10個です。');
  const seen = new Set<string>();
  const identity = (id: string | undefined, path: string) => {
    if (!id) return;
    if (seen.has(id)) add(path, '子要素の元定義IDが重複しています。');
    seen.add(id);
  };
  for (const [name, fields] of [
    ['fields', fn.fields],
    ['columns', fn.type === 'XF310' && fn.details.length ? [] : fn.columns],
    ['filters', fn.filters],
    ['batchFields', fn.batchFields ?? []],
  ] as const)
    fields.forEach((field, i) => {
      identity(field.sourceNodeId, `${name}[${i + 1}]`);
      checkAttributes(field.attributes ?? {}, `${name}[${i + 1}].`);
    });
  (fn.tabs ?? []).forEach((tab, index) =>
    identity(tab.sourceNodeId ?? tab.id, `tabs[${index + 1}]`),
  );
  fn.fields.forEach((field, index) => {
    if (field.tab && !fn.tabs?.some((tab) => tab.id === field.tab))
      add(`fields[${index + 1}]`, `項目のタブがありません: ${field.tab}`);
  });
  fn.buttons.forEach((button, index) => identity(button.sourceNodeId, `buttons[${index + 1}]`));
  fn.scripts.forEach((script) => identity(script.id, `scripts[${script.id}]`));
  if (fn.addRowList)
    for (const [name, entries] of [
      ['columns', fn.addRowList.columns],
      ['filters', fn.addRowList.filters],
      ['buttons', fn.addRowList.buttons],
    ] as const)
      entries.forEach((entry, index) =>
        identity(entry.sourceNodeId, `addRowList.${name}[${index + 1}]`),
      );
  (fn.phrases ?? []).forEach((entry, i) => {
    identity(entry.sourceNodeId ?? entry.id, `phrases[${i + 1}]`);
    checkAttributes(entry.attributes, `phrases[${i + 1}].`);
    for (const name of ['Alignment', 'FontStyle']) {
      const value = entry.attributes[name];
      if (value && !functionAttributeChoices(name, fn.type)!.includes(value))
        add(`phrases[${i + 1}].${name}`, `${name}: 未対応の値です: ${value}`);
    }
    if (
      entry.attributes.Block &&
      !functionAttributeChoices('Block', fn.type)!.includes(entry.attributes.Block)
    )
      add(`phrases[${i + 1}].Block`, `${fn.type}の句ブロックが不正です: ${entry.attributes.Block}`);
  });
  fn.details.forEach((detail) => {
    identity(detail.sourceNodeId ?? detail.id, `details[${detail.id}]`);
    checkAttributes(detail.attributes, `details[${detail.id}].`);
    for (const [name, values] of [
      ['columns', detail.columns],
      ['filters', detail.filters],
      ['buttons', detail.buttons],
    ] as const) {
      // XF310's pre-existing Web synthetic detail can retain generic filters/buttons.
      // They are not native child slots; native export rejects them instead of dropping them.
      if (fn.type === 'XF390' && name !== 'columns' && values.length)
        add(`details[${detail.id}].${name}`, `${fn.type}の明細には${name}を定義できません。`);
      values.forEach((item, i) => {
        identity(item.sourceNodeId, `details[${detail.id}].${name}[${i + 1}]`);
        checkAttributes(item.attributes ?? {}, `details[${detail.id}].${name}[${i + 1}].`);
      });
    }
  });
  return result;
}
