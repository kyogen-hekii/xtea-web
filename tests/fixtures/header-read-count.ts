import { headerExecutionFixture, headerRule } from './header-execution';

export function headerReadCountFixture(prefix = 'HeaderRead') {
  const m = headerExecutionFixture(prefix);
  m.header.details[0]!.attributes.InitialReadCount = '1';
  m.header.details[0]!.scripts.push(
    headerRule(
      `
    if (typeof savedCell !== 'undefined' && savedCell !== ${m.rows.id}_LABEL) throw 'cell identity changed';
    var savedCell = ${m.rows.id}_LABEL;
    var n = (instance.getVariant('reads') || 0) + 1;
    instance.setVariant('reads', n);
  `,
      'AR',
      'BR()',
    ),
  );
  m.header.scripts.push(
    headerRule(
      `
    instance.returnMap.put('SUMMARIES', (instance.returnMap.get('SUMMARIES') || 0) + 1);
    instance.returnMap.put('READS', instance.getVariant('reads') || 0);
  `,
      'AR',
      'AS()',
    ),
  );
  return m;
}

/** A native XML compatibility input, not a production runtime exporter. */
export function headerReadCountNativeXml(m: ReturnType<typeof headerReadCountFixture>) {
  const escape = (value: unknown) =>
    String(value)
      .replaceAll('&', '&amp;')
      .replaceAll('"', '&quot;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('\n', '#EOL#');
  const node = (name: string, attrs: Record<string, unknown>, children = '') =>
    `<${name} ${Object.entries(attrs)
      .map(([key, value]) => `${key}="${escape(value)}"`)
      .join(' ')}>${children}</${name}>`;
  const scripts = (items: typeof m.header.scripts) =>
    items
      .map((script) =>
        node('Script', {
          ...script.attributes,
          Name: script.name,
          EventP: script.event,
          EventR: script.phase,
          Text: script.text,
        }),
      )
      .join('');
  const fields = (name: string, items: typeof m.header.fields) =>
    items
      .map((field) =>
        node(name, {
          DataSource: field.source,
          FieldOptions: field.options + (field.visible ? '' : ',HIDDEN'),
        }),
      )
      .join('');
  const buttons = (items: typeof m.header.buttons) =>
    items
      .map((button) =>
        node('Button', {
          Caption: button.caption,
          Action: button.action,
          Number: button.number ?? '2',
          Position: button.position ?? 0,
        }),
      )
      .join('');
  const tables = m.document.tables
    .map((table) =>
      node(
        'Table',
        { ID: table.id, Name: table.name },
        table.fields
          .map((field) =>
            node('Field', {
              ID: field.id,
              Name: field.name,
              Type: field.type,
              Size: field.size,
              Decimal: field.scale,
              TypeOptions: field.virtual ? 'VIRTUAL' : '',
            }),
          )
          .join('') +
          table.keys
            .map((key) => node('Key', { Type: key.type, Fields: key.fields.join(';') }))
            .join('') +
          table.references
            .map((ref) =>
              node('Refer', {
                ToTable: ref.target,
                TableAlias: ref.alias,
                WithKeyFields: ref.fields.join(';'),
                ToKeyFields: ref.targetFields.join(';'),
                Fields: ref.displayFields.join(';'),
              }),
            )
            .join('') +
          scripts(table.scripts),
      ),
    )
    .join('');
  const functions = m.document.functions
    .filter((fn) => fn.type !== 'XF310')
    .map((fn) =>
      node(
        'Function',
        {
          ...fn.attributes,
          ID: fn.id,
          Name: fn.name,
          Type: fn.type,
          [fn.type === 'XF300' ? 'HeaderTable' : 'PrimaryTable']: fn.table,
        },
        fields('Field', fn.fields) +
          fields('Column', fn.columns) +
          fields('Filter', fn.filters) +
          scripts(fn.scripts) +
          buttons(fn.buttons) +
          fn.details
            .map((detail) =>
              node(
                'Detail',
                {
                  ...detail.attributes,
                  Caption: detail.name,
                  Table: detail.table,
                  HeaderKeyFields: detail.headerFields.join(';'),
                  KeyFields: detail.keyFields.join(';'),
                },
                fields('Column', detail.columns) +
                  fields('Filter', detail.filters) +
                  scripts(detail.scripts) +
                  buttons(detail.buttons),
              ),
            )
            .join(''),
      ),
    )
    .join('');
  return node('System', { Name: m.document.name }, tables + functions);
}
