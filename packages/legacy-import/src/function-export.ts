import {
  modelDocumentSchema,
  functionAttributeMatrix,
  functionAttributeValue,
  optionTokens,
  primaryKey,
  editorSystemOf,
  nativeReferenceOrder,
  type ModelDocument,
  type ModelFunction,
  type ModelDetail,
  type ScreenField,
  type ModelButton,
  type XmlNode,
} from '@xtea/model';
import { serializeNativeTree } from './native-export';
import { writeRowAdditionAttributes } from './row-addition-attributes';
import { nativeRuntimeOrder, writeNativeScriptText } from './runtime-native-values';

/** Function-scoped native export: canonical edited values over immutable import provenance. */
export function exportRuntimeFunctionsXml(input: ModelDocument): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    serializeNativeTree(exportRuntimeFunctionsTree(input))
  );
}

/** Tree form retains native identities for whole-document overlays. */
export function exportRuntimeFunctionsTree(input: ModelDocument, wholeDocument = false): XmlNode {
  const document = modelDocumentSchema.parse(input);
  if (document.kind !== 'runtime') throw new Error('Function export requires a runtime document');
  const root: XmlNode = document.sourceTree
    ? JSON.parse(document.sourceTree)
    : make('web-system', 'System', { ...document.attributes, Name: document.name });
  if (root.name !== 'System') throw new Error('Expected native System root');
  const source = new Map<string, XmlNode>();
  const functionOwner = new Map<string, string | undefined>();
  const visit = (node: XmlNode, parentFunction?: string, depth = 0) => {
    if (depth > 64 || source.has(node.id)) throw new Error('Ambiguous native source identity');
    source.set(node.id, node);
    const owner = node.name === 'Function' ? node.id : parentFunction;
    functionOwner.set(node.id, owner);
    node.children.forEach((child) => visit(child, owner, depth + 1));
  };
  visit(root);
  // BYTEA companion IDs are canonical table-field metadata, not Function Field
  // options. Project only this owned attribute onto the original table nodes;
  // never rebuild imported tables or discard unknown siblings/attributes.
  // Existing runtime fields have table provenance but not field node identity,
  // so an ambiguous/removed owner is an error rather than a guessed mapping.
  if (document.sourceTree && !wholeDocument) {
    for (const table of document.tables) {
      const tables = root.children.filter(
        (node) =>
          node.name === 'Table' &&
          (table.sourceNodeId ? node.id === table.sourceNodeId : node.attributes.ID === table.id),
      );
      for (const field of table.fields) {
        if (!Object.hasOwn(field.attributes, 'ByteaTypeField')) continue;
        const value = field.attributes.ByteaTypeField!;
        const fields = tables.flatMap((node) =>
          node.children.filter(
            (child) => child.name === 'Field' && child.attributes.ID === field.id,
          ),
        );
        if (tables.length !== 1 || fields.length !== 1)
          throw new Error(
            'Missing or ambiguous BYTEA type-field owner: ' + table.id + '.' + field.id,
          );
        const node = fields[0]!;
        const original = node.attributes.ByteaTypeField;
        if (value === original || (value === '' && original === undefined)) continue;
        const sourceType =
          node.attributes.Type === 'DATETIME' ? 'TIMESTAMP' : node.attributes.Type || 'VARCHAR';
        if (field.type !== sourceType)
          throw new Error(
            'Changed physical field type needs native field export; retain canonical JSON: ' +
              table.id +
              '.' +
              field.id,
          );
        node.attributes.ByteaTypeField = value;
      }
    }
  }
  // Snapshot templates before changing any node, including moves between Field and TabField.
  const templates = new Map([...source].map(([id, node]) => [id, structuredClone(node)]));
  const used = new Set<string>();
  let currentNativeFunction: string | undefined;
  function owner(id: string | undefined, name: string, fallback: string): XmlNode {
    const template = id ? templates.get(id) : undefined;
    if (id && !template) throw new Error('Missing native child identity: ' + id);
    if (id && used.has(id)) throw new Error('Duplicate native child identity: ' + id);
    if (template && functionOwner.get(template.id) !== currentNativeFunction)
      throw new Error('Native child identity belongs to another Function: ' + id);
    const fieldMove =
      template &&
      ['Field', 'TabField'].includes(template.name) &&
      ['Field', 'TabField'].includes(name);
    const phraseMove =
      template &&
      ['Phrase', 'HeaderPhrase'].includes(template.name) &&
      ['Phrase', 'HeaderPhrase'].includes(name);
    if (template && template.name !== name && !fieldMove && !phraseMove)
      throw new Error('Native child identity has the wrong element type: ' + id);
    if (id) used.add(id);
    const result = template ? structuredClone(template) : make(fallback, name);
    result.name = name; // moving Field ⇄ TabField keeps its own unknown descendants
    return result;
  }
  function reconcile(parent: XmlNode, names: string[], desired: XmlNode[], ordered = false) {
    const original = parent.children.filter((child) => names.includes(child.name));
    if (ordered) desired = nativeRuntimeOrder(original, desired);
    const old = new Set(original.map((child) => child.id));
    let cursor = 0;
    parent.children = parent.children.flatMap((child) =>
      old.has(child.id) ? (cursor < desired.length ? [desired[cursor++]!] : []) : [child],
    );
    parent.children.push(...desired.slice(cursor));
    if (parent.content) {
      cursor = 0;
      parent.content = parent.content.flatMap((part) =>
        typeof part !== 'string' && 'nodeId' in part && old.has(part.nodeId)
          ? cursor < desired.length
            ? [{ nodeId: desired[cursor++]!.id }]
            : []
          : [part],
      );
      parent.content.push(...desired.slice(cursor).map((child) => ({ nodeId: child.id })));
    }
  }
  function attributes(
    node: XmlNode,
    canonical: Record<string, string> | undefined,
    managed: readonly string[],
  ) {
    return {
      ...Object.fromEntries(
        Object.entries(node.attributes).filter(([name]) => !managed.includes(name)),
      ),
      ...canonical,
    };
  }
  function fields(parent: XmlNode, kind: string, entries: ScreenField[]) {
    const desired = entries.map((field, index) => {
      const node = owner(field.sourceNodeId, kind, `${parent.id}:${kind}:web:${index}`);
      const options = optionTokens(field.options).filter(
        (token) => token !== 'HIDDEN' && !token.startsWith('CAPTION('),
      );
      if (!field.visible) options.push('HIDDEN');
      if (field.caption) options.push(`CAPTION(${field.caption})`);
      node.attributes = {
        ...attributes(node, field.attributes, [
          'DataSource',
          'Order',
          'FieldOptions',
          'Width',
          'Alignment',
        ]),
        DataSource: field.source,
        FieldOptions: options.join(','),
      };
      return node;
    });
    reconcile(parent, [kind], desired, true);
  }
  function buttons(parent: XmlNode, kind: string, entries: ModelButton[]) {
    reconcile(
      parent,
      [kind],
      entries.map((button, index) => {
        const node = owner(button.sourceNodeId, kind, `${parent.id}:${kind}:web:${index}`);
        node.attributes = {
          ...node.attributes,
          ...button.attributes,
          Caption: button.caption,
          Action: button.action,
          Position: String(button.position ?? index),
        };
        // Physical DOM order defines button precedence. Preserve any uninterpreted
        // source Order attribute rather than turning it into an ordering contract.
        if (button.number !== undefined) node.attributes.Number = button.number;
        else delete node.attributes.Number;
        return node;
      }),
    );
  }
  function scripts(parent: XmlNode, entries: ModelFunction['scripts']) {
    reconcile(
      parent,
      ['Script'],
      entries
        .filter((script) => script.event !== 'execute')
        .map((script) => {
          const native = templates.get(script.id)?.name === 'Script';
          const node = owner(
            native ? script.id : undefined,
            'Script',
            `${parent.id}:script:${script.id}`,
          );
          if (!Object.hasOwn(script.attributes, 'Hold')) delete node.attributes.Hold;
          node.attributes = {
            ...node.attributes,
            ...script.attributes,
            Name: script.name,
            EventP: script.event,
            EventR: script.phase,
          };
          // The raw attribute map is a snapshot. Don't let it write stale script text.
          if (native) {
            const originalText = templates.get(script.id)!.attributes.Text;
            if (originalText === undefined) delete node.attributes.Text;
            else node.attributes.Text = originalText;
          } else delete node.attributes.Text;
          writeNativeScriptText(node, script);
          return node;
        }),
      true,
    );
  }
  function detail(parent: XmlNode, item: ModelDetail) {
    // Older projected saves used the native path as the canonical detail ID.
    const nativeId =
      item.sourceNodeId ?? (templates.get(item.id)?.name === 'Detail' ? item.id : undefined);
    const node = owner(nativeId, 'Detail', `${parent.id}:detail:${item.id}`);
    node.attributes = {
      ...attributes(node, item.attributes, [
        ...functionAttributeMatrix['XF300/Detail']!,
        ...functionAttributeMatrix['XF390/Detail']!,
      ]),
      Caption: item.name,
      Table: item.table,
      HeaderKeyFields: item.headerFields.join(';'),
      KeyFields: item.keyFields.join(';'),
    };
    if (
      templates.get(currentNativeFunction ?? '')?.attributes.Type === 'XF390' &&
      Object.hasOwn(node.attributes, 'TableRowNoWidth')
    ) {
      // The canonical spelling is consumed by Driver. Keep the historical
      // spelling in provenance only, except in older saved Web snapshots that
      // still carry the unmigrated attribute as their only value.
      if (
        item.attributes.RowNoWidth !== undefined ||
        !Object.hasOwn(item.attributes, 'TableRowNoWidth')
      )
        delete node.attributes.TableRowNoWidth;
    }
    fields(node, 'Column', item.columns);
    fields(node, 'Filter', item.filters);
    buttons(node, 'Button', item.buttons);
    scripts(node, item.scripts);
    return node;
  }
  const functionIds = new Set<string>();
  const desired = document.functions.map((fn) => {
    if (functionIds.has(fn.id)) throw new Error('Duplicate Function ID');
    functionIds.add(fn.id);
    currentNativeFunction = fn.sourceNodeId;
    const executeScripts = fn.scripts.filter((script) => script.event === 'execute');
    if (executeScripts.length > 1)
      throw new Error(
        'Native Function has one Script slot; use canonical JSON for multiple execute scripts',
      );
    // XF000.runScript executes the root Script attribute unconditionally. Unlike
    // child Script elements, that slot has no Hold flag: flattening re-enables code.
    if (executeScripts.some((script) => script.attributes.Hold === 'T'))
      throw new Error(
        'Native Function Script cannot represent held execute scripts; use canonical JSON to retain their Hold state',
      );
    if (fn.type === 'XF310' && fn.details.length > 1)
      throw new Error(
        'Native XF310 has only one detail slot; retain canonical JSON for multiple details',
      );
    if (fn.type === 'XF310' && fn.details[0]) {
      const detail = fn.details[0];
      const table = document.tables.find((item) => item.id === fn.table);
      const keys = fn.headerKeys.length ? fn.headerKeys : table ? primaryKey(table) : [];
      const mapping = detail.headerFields.length
        ? detail.headerFields
        : table
          ? primaryKey(table)
          : [];
      if (
        JSON.stringify(keys) !== JSON.stringify(mapping) ||
        detail.filters.length ||
        detail.buttons.length ||
        detail.scripts.length
      )
        throw new Error(
          'Native XF310 cannot represent independent detail-header keys or detail-only controls; use canonical JSON to retain these Web definitions',
        );
    }
    if (document.sourceTree && !document.functionDefinitionIdentityVersion && fn.sourceNodeId) {
      const old = templates.get(fn.sourceNodeId);
      if (
        old?.children.some((child) =>
          ['Field', 'Column', 'Filter', 'Button', 'BatchField', 'Detail', 'Tab'].includes(
            child.name,
          ),
        )
      )
        throw new Error(
          'Reimport this older source before native function export to recover stable child identities; canonical JSON export remains safe',
        );
    }
    const node = owner(fn.sourceNodeId, 'Function', `web-function:${fn.id}`);
    const originalType = node.attributes.Type;
    if (fn.sourceNodeId && fn.type !== originalType) {
      const ownerTypes: Readonly<Record<string, readonly string[]>> = {
        Tab: ['XF200'],
        BatchField: ['XF110'],
        Detail: ['XF300', 'XF390'],
        Phrase: ['XF290'],
        HeaderPhrase: ['XF390'],
        AddRowListColumn: ['XF310'],
        AddRowListFilter: ['XF310'],
        AddRowListButton: ['XF310'],
      };
      const opaque = node.children.find((child) => {
        const types = Object.hasOwn(ownerTypes, child.name) ? ownerTypes[child.name] : undefined;
        return types?.includes(fn.type) && !types.includes(originalType ?? '');
      });
      if (opaque)
        throw new Error(
          `Function ${fn.id}: changing Type would activate unprojected ${opaque.name} content; native export refused`,
        );
    }
    node.attributes = { ...node.attributes, ...fn.attributes };
    for (const name of functionAttributeMatrix[fn.type] ?? ['ID', 'Type', 'Name', 'SubsystemID'])
      node.attributes[name] = functionAttributeValue(fn, name);
    // The Web FixedWhere alias must never override a later native edit on reimport.
    if (['XF310', 'XF390'].includes(fn.type)) delete node.attributes.FixedWhere;
    // XF390 always exports the edited canonical blocks, never a second executable
    // legacy snapshot (which would resurrect a removed last Detail on reimport).
    if (fn.type === 'XF390')
      for (const key of [
        'DetailTable',
        'DetailTableKey',
        'TableFontID',
        'TableFontSize',
        'KeyFields',
      ])
        delete node.attributes[key];
    fields(
      node,
      'Field',
      fn.fields.filter((field) => !field.tab),
    );
    const tabs = (fn.tabs ?? []).map((tab) => {
      const nativeId =
        tab.sourceNodeId ?? (templates.get(tab.id)?.name === 'Tab' ? tab.id : undefined);
      const child = owner(nativeId, 'Tab', `${node.id}:tab:${tab.id}`);
      child.attributes = {
        ...child.attributes,
        ...tab.attributes,
        Caption: tab.caption,
      };
      fields(
        child,
        'TabField',
        fn.fields.filter((field) => field.tab === tab.id),
      );
      return child;
    });
    // Only reconcile collections that were projected for the source type. An
    // out-of-type native-looking element is still opaque provenance, not an
    // undeclared deletion just because the canonical collection is empty.
    if (originalType === 'XF200' || tabs.length) reconcile(node, ['Tab'], tabs, true);
    fields(node, 'Column', fn.type === 'XF310' ? (fn.details[0]?.columns ?? []) : fn.columns);
    fields(node, 'Filter', fn.filters);
    if (originalType === 'XF110' || fn.batchFields?.length)
      fields(node, 'BatchField', fn.batchFields ?? []);
    buttons(node, 'Button', fn.buttons);
    if (
      ['XF300', 'XF390'].includes(originalType ?? '') ||
      (fn.type !== 'XF310' && fn.details.length)
    )
      reconcile(
        node,
        ['Detail'],
        fn.type === 'XF310' ? [] : fn.details.map((item) => detail(node, item)),
        true,
      );
    if (fn.type === 'XF310') {
      writeRowAdditionAttributes(node.attributes, fn.addRowList);
      fields(node, 'AddRowListColumn', fn.addRowList?.columns ?? []);
      fields(node, 'AddRowListFilter', fn.addRowList?.filters ?? []);
      buttons(node, 'AddRowListButton', fn.addRowList?.buttons ?? []);
    }
    if (fn.phrases !== undefined)
      reconcile(
        node,
        [originalType === 'XF390' ? 'HeaderPhrase' : 'Phrase'],
        fn.phrases.map((phrase) => {
          const child = owner(
            phrase.sourceNodeId,
            fn.type === 'XF290' ? 'Phrase' : 'HeaderPhrase',
            `${node.id}:phrase:${phrase.id}`,
          );
          child.attributes = attributes(
            child,
            phrase.attributes,
            functionAttributeMatrix['XF290/Phrase']!,
          );
          return child;
        }),
        true,
      );
    scripts(node, fn.scripts);
    return node;
  });
  reconcile(root, ['Function'], desired);
  if (!document.sourceTree) {
    const tables = document.tables.map((table) => {
      const node = make(`web-table:${table.id}`, 'Table', {
        ...table.attributes,
        ID: table.id,
        Name: table.name,
      });
      node.children = table.fields.map((field) =>
        make(`${node.id}:${field.id}`, 'Field', {
          ...field.attributes,
          ID: field.id,
          Name: field.name,
          Type: field.type,
          Size: String(field.size),
          Decimal: String(field.scale),
          Nullable: field.nullable ? 'T' : 'F',
        }),
      );
      node.children.push(
        ...table.keys.map((key, index) =>
          make(`${node.id}:key:${index}`, 'Key', {
            ...key.attributes,
            Type: key.type,
            Fields: key.fields.join(';'),
          }),
        ),
      );
      node.children.push(
        ...nativeReferenceOrder(table.references).map((reference, index) =>
          make(`${node.id}:refer:${index}`, 'Refer', {
            ...reference.attributes,
            ToTable: reference.target,
            TableAlias: reference.alias,
            WithKeyFields: reference.fields.join(';'),
            ToKeyFields: reference.targetFields.join(';'),
            Fields: reference.displayFields.join(';'),
            Order: String(index).padStart(4, '0'),
          }),
        ),
      );
      scripts(node, table.scripts);
      return node;
    });
    const fonts = editorSystemOf(document).printFonts.map((font, index) =>
      make(`web-font:${index}`, 'PrintFont', { ...font.attributes, ID: font.id }),
    );
    root.children.unshift(...fonts, ...tables);
  }
  return root;
}
function make(id: string, name: string, attributes: Record<string, string> = {}): XmlNode {
  return { id, name, path: '', attributes, children: [], text: '' };
}
