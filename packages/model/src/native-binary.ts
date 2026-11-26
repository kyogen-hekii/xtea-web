import {
  optionTokens,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
} from './application';

/** Native Driver binary families are distinct from Derby's FOR BIT DATA scalars. */
export function nativeBinaryType(type: string): boolean {
  return ['BYTEA', 'BINARY', 'VARBINARY', 'BLOB'].includes(type);
}

/** A companion is data, never a path. Preserve case and Unicode extensions. */
export function byteaCompanionSource(
  sources: readonly string[],
  fieldId: string,
): string | undefined {
  return sources.find((source) => {
    const separator = source.indexOf('.');
    return separator >= 0 && source.slice(separator + 1) === fieldId;
  });
}

const nativeScriptFieldProperties = [
  'value',
  'oldValue',
  'color',
  'enabled',
  'editable',
  'error',
  'valueChanged',
];
const nativeScriptDelimiters = new Set([
  '(',
  ')',
  '{',
  '}',
  '+',
  '-',
  '/',
  '*',
  '=',
  '<',
  '>',
  ';',
  '|',
  '&',
  '\n',
  '\t',
  ',',
  ' ',
  '!',
]);

function nativeOptionValue(options: string, keyword: string): string {
  return (
    optionTokens(options)
      .find((token) => token.startsWith(keyword + '(') && token.endsWith(')'))
      ?.slice(keyword.length + 1, -1) ?? ''
  );
}

function removeNativeScriptComments(text: string): string {
  let result = '';
  let position = 0;
  while (position < text.length) {
    let start = text.indexOf('//', position);
    let end = 0;
    if (start < 0) {
      start = text.indexOf('/*', position);
      if (start < 0) {
        start = text.length;
        end = text.length;
      } else {
        end = text.indexOf('*/', start);
        end = end < 0 ? text.length : end + 2;
      }
    } else {
      end = text.indexOf('\n', start);
      end = end < 0 ? text.length : end + 1;
    }
    result += text.slice(position, start);
    position = end;
  }
  return result;
}

function nativeScriptFieldSources(text: string, tableIds: readonly string[]): string[] {
  const source = removeNativeScriptComments(text);
  const result: string[] = [];
  for (const property of nativeScriptFieldProperties) {
    let position = 0;
    while (position < source.length) {
      const propertyStart = source.indexOf('.' + property, position);
      if (propertyStart < 0) break;
      let cursor = propertyStart - 1;
      while (cursor > -1) {
        cursor--;
        if (cursor === -1 || nativeScriptDelimiters.has(source[cursor]!)) {
          const expression = source.slice(cursor + 1, propertyStart);
          let dataSource = '';
          if ([...expression].filter((char) => char === '_').length > 1) {
            const tableId = tableIds
              .filter((id) => expression.startsWith(id + '_'))
              .sort((left, right) => right.length - left.length)[0];
            if (tableId) dataSource = expression.replace(tableId + '_', tableId + '.');
          }
          if (!dataSource) {
            const separator = expression.indexOf('_');
            if (separator > -1)
              dataSource = expression.slice(0, separator) + '.' + expression.slice(separator + 1);
          }
          if (dataSource && !result.includes(dataSource)) result.push(dataSource);
          break;
        }
      }
      position = propertyStart + 6;
    }
  }
  return result;
}

/** XF200 puts event-script bindings before BYTEA fallbacks and reference fields. */
export function nativeXf200FieldSources(
  document: ModelDocument,
  fn: ModelFunction,
  table: ModelTable,
): string[] {
  const sources: string[] = [];
  const add = (source: string) => {
    if (source.includes('.') && !sources.includes(source)) sources.push(source);
  };
  for (const fieldId of (fn.attributes.KeyFields ?? '')
    .split(';')
    .map((field) => field.trim())
    .filter(Boolean))
    add(table.id + '.' + fieldId);
  for (const key of table.keys.filter((key) => key.type === 'SK'))
    for (const fieldId of key.fields) add(table.id + '.' + fieldId);
  for (const field of fn.fields) add(field.source);
  for (const field of fn.fields) {
    let exchange = nativeOptionValue(field.options, 'PROMPT_CALL');
    exchange = nativeOptionValue(exchange, 'PROMPT_CALL_TO_PUT');
    for (const source of exchange.split(';'))
      if (source) add(source.includes('.') ? source : table.id + '.' + source);
    exchange = nativeOptionValue(exchange, 'PROMPT_CALL_TO_GET_TO');
    for (const source of exchange.split(';'))
      if (source) add(source.includes('.') ? source : table.id + '.' + source);
  }
  for (const key of table.keys.filter((key) => key.type === 'PK'))
    for (const fieldId of key.fields) add(table.id + '.' + fieldId);
  for (const key of table.keys.filter((key) => key.type === 'UK'))
    for (const fieldId of key.fields) add(table.id + '.' + fieldId);
  const tableIds = document.tables.map((item) => item.id);
  const scriptEvents = ['BC', 'AC', 'BR', 'AR', 'BU', 'AU', 'BD', 'AD'];
  for (const script of table.scripts) {
    if (
      script.attributes.Hold === 'T' ||
      !scriptEvents.some((event) => script.event.includes(event))
    )
      continue;
    for (const source of nativeScriptFieldSources(script.text, tableIds)) {
      const [alias, fieldId, extra] = source.split('.');
      if (extra || !alias || !fieldId) continue;
      if (alias === table.id && table.fields.some((field) => field.id === fieldId)) add(source);
      else {
        const reference = table.references.find((item) => (item.alias || item.target) === alias);
        const target = document.tables.find((item) => item.id === reference?.target);
        if (
          reference?.displayFields.includes(fieldId) &&
          target?.fields.some((field) => field.id === fieldId)
        )
          add(source);
      }
    }
  }
  for (let index = 0; index < sources.length; index++) {
    const [alias, fieldId, extra] = sources[index]!.split('.');
    if (extra || !alias || !fieldId) continue;
    const direct = document.tables.find((item) => item.id === alias);
    const reference = table.references.find((item) => (item.alias || item.target) === alias);
    const field =
      direct?.fields.find((item) => item.id === fieldId) ??
      document.tables
        .find((item) => item.id === reference?.target)
        ?.fields.find((item) => item.id === fieldId);
    const companion = field?.type === 'BYTEA' ? field.attributes.ByteaTypeField : undefined;
    if (companion && table.fields.some((item) => item.id === companion))
      add(table.id + '.' + companion);
  }
  for (const reference of [...table.references].reverse()) {
    const alias = reference.alias || reference.target;
    const activatedByDisplay = reference.displayFields.some((fieldId) =>
      sources.includes(alias + '.' + fieldId),
    );
    const activatedByKey = reference.fields.some((source) => {
      const [sourceTable, fieldId] = source.includes('.')
        ? source.split('.', 2)
        : [table.id, source];
      return sourceTable === table.id && sources.includes(table.id + '.' + fieldId);
    });
    if (!activatedByDisplay && !activatedByKey) continue;
    for (const fieldId of reference.displayFields) add(alias + '.' + fieldId);
    for (const source of reference.fields)
      add(source.includes('.') ? source : table.id + '.' + source);
  }
  return sources;
}

export function nativeXf200ByteaCompanionSource(
  document: ModelDocument,
  fn: ModelFunction,
  table: ModelTable,
  fieldId: string,
): string | undefined {
  return byteaCompanionSource(nativeXf200FieldSources(document, fn, table), fieldId);
}

export function validByteaExtension(value: string): boolean {
  return (
    value.length <= 128 &&
    ![...value].some(
      (char) =>
        char === '/' || char === '\\' || char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  );
}
