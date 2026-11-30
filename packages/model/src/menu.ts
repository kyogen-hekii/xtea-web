import type { ModelDocument } from './application';
import type { XmlNode } from './legacy';

export type ModelMenu = ModelDocument['menus'][number];
export type MenuEntry = NonNullable<ModelMenu['options']>[number];

/** XeafFileFormat p.1 names this slot Name; Editor/Driver use OptionName.
 * Explicit OptionName (even blank) wins if both spellings are present. */
export function nativeMenuCaption(attributes: Record<string, string>) {
  const optionName = attributes.OptionName ?? attributes.Name;
  return optionName === undefined || optionName.length > 240 ? {} : { optionName };
}

/** Native slot order, with each entry's position in the underlying array. */
export function orderedMenuEntries(menu: ModelMenu) {
  const entries: MenuEntry[] = menu.options ?? menu.functions.map((functionId) => ({ functionId }));
  const number = (value?: string) =>
    value !== undefined && /^\d+$/.test(value) ? Number(value) : Infinity;
  return entries
    .map((entry, position) => ({ entry, position }))
    .sort((a, b) => number(a.entry.index) - number(b.entry.index) || a.position - b.position);
}

/** Old Web definitions only carried the ordered function IDs. Do not mutate them on read. */
export function menuEntries(menu: ModelMenu): MenuEntry[] {
  return orderedMenuEntries(menu).map(({ entry }) =>
    entry.optionName === undefined &&
    entry.sourceNodeId &&
    entry.attributes &&
    entry.attributes.OptionName === undefined
      ? { ...entry, ...nativeMenuCaption(entry.attributes) }
      : entry,
  );
}

/** Promote legacy Web entries only on edit. Every option, including an empty/duplicate link,
 * gets an identity unrelated to its mutable slot or FunctionID. */
export function editableMenuEntries(menu: ModelMenu): MenuEntry[] {
  return menuEntries(menu).map((entry, position) => ({
    ...entry,
    // An old functions-only menu has no native slots. Materialize its ordered positions
    // before creating options; otherwise native export would emit unparseable Option nodes.
    index: entry.index ?? (menu.options ? undefined : String(position)),
    identity: entry.identity ?? (entry.sourceNodeId ? undefined : crypto.randomUUID()),
  }));
}

/** Read-time projection of pre-E05 imported saves. Never guess which duplicate native node
 * an edited option belonged to. A relaxed read leaves ambiguous data visible; native export
 * requests strict resolution and rejects it rather than deleting unknown source content. */
export function hydrateMenuDocument(document: ModelDocument, strict = false): ModelDocument {
  if (!document.sourceTree || !document.menus.length) return document;
  let root: XmlNode;
  try {
    root = JSON.parse(document.sourceTree) as XmlNode;
  } catch {
    if (strict) throw new Error('Invalid native Menu source tree');
    return document;
  }
  const sources = root.children?.filter((node) => node.name === 'Menu') ?? [];
  if (!sources.length) return document;
  let changed = false;
  // The old importer retained the full original attribute bag; exclude only attributes
  // edited through the previous Web Menu editor. Unknown attributes can disambiguate
  // native owners that share a business ID and title.
  const originalMenuMatches = (menu: ModelMenu, node: XmlNode) => {
    const attributes = menu.attributes;
    return (
      !!attributes &&
      ('ID' in attributes || 'Name' in attributes) &&
      Object.entries(attributes)
        .filter(
          ([key]) => !['HelpURL', 'FunctionsToBeLoaded', 'CrossCheckersToBeLoaded'].includes(key),
        )
        .every(([key, value]) => node.attributes[key] === value)
    );
  };
  const menus = document.menus.map((menu) => {
    const hasProvenance =
      !!menu.attributes && ('ID' in menu.attributes || 'Name' in menu.attributes);
    const candidates = menu.sourceNodeId
      ? sources.filter((node) => node.id === menu.sourceNodeId)
      : hasProvenance
        ? sources.filter((node) => originalMenuMatches(menu, node))
        : [];
    if (candidates.length !== 1) {
      if (
        strict &&
        (menu.sourceNodeId ||
          hasProvenance ||
          sources.some((node) => node.attributes.ID === menu.id))
      )
        throw new Error('Missing or ambiguous native Menu owner');
      return menu;
    }
    const node = candidates[0]!;
    // Two canonical owners for the same native node are not an editable source identity.
    if (
      document.menus.filter(
        (other) =>
          other !== menu &&
          (other.sourceNodeId === node.id ||
            (!other.sourceNodeId && originalMenuMatches(other, node))),
      ).length
    ) {
      if (strict) throw new Error('Ambiguous native Menu owner');
      return menu;
    }
    const sourceOptions = node.children.filter((child) => child.name === 'Option');
    let options = menu.options;
    if (!options && sourceOptions.length) {
      const sorted = [...sourceOptions]
        .map((child, position) => ({ child, position }))
        .sort(
          (a, b) =>
            Number(a.child.attributes.Index) - Number(b.child.attributes.Index) ||
            a.position - b.position,
        );
      if (
        sorted.length !== menu.functions.length ||
        sorted.some(({ child }, i) => child.attributes.FunctionID !== menu.functions[i])
      ) {
        if (strict) throw new Error('Ambiguous legacy Menu option projection');
        return menu;
      }
      options = sorted.map(({ child }) => ({
        sourceNodeId: child.id,
        functionId: child.attributes.FunctionID ?? '',
        ...(child.attributes.Index === undefined ? {} : { index: child.attributes.Index }),
        ...nativeMenuCaption(child.attributes),
        attributes: { ...child.attributes },
      }));
    }
    const originalOptionCandidates = (entry: MenuEntry) => {
      if (entry.attributes === undefined) return [];
      const baseline = Object.entries(entry.attributes).filter(([key]) => key !== 'OptionName');
      const matches = sourceOptions.filter((child) =>
        baseline.every(([key, value]) => child.attributes[key] === value),
      );
      // A distinct original caption can break a tie, but a changed caption cannot override
      // a unique immutable baseline or guess between indistinguishable originals.
      return matches.length > 1 && entry.attributes.OptionName !== undefined
        ? matches.filter((child) => child.attributes.OptionName === entry.attributes!.OptionName)
        : matches;
    };
    const resolved = options?.map((entry) => {
      if (entry.sourceNodeId) return entry;
      // Web-authored options have no retained native baseline; only a pre-E05 imported
      // option carries the unchanged source attribute bag (Index/FunctionID/unknowns).
      if (entry.attributes === undefined) {
        if (strict && !entry.identity && sourceOptions.length)
          throw new Error('Ambiguous native Option owner');
        return entry;
      }
      const matches = originalOptionCandidates(entry);
      const candidate = matches.length === 1 ? matches[0] : undefined;
      const collision =
        candidate &&
        options?.some(
          (other) =>
            other !== entry &&
            (other.sourceNodeId === candidate.id ||
              (!other.sourceNodeId && originalOptionCandidates(other).includes(candidate))),
        );
      if (!candidate || collision) {
        if (strict) throw new Error('Ambiguous native Option owner');
        return entry;
      }
      return { ...entry, sourceNodeId: candidate.id };
    });
    if (strict && resolved?.some((entry) => entry.attributes !== undefined && !entry.sourceNodeId))
      throw new Error('Ambiguous native Option owner');
    const next = { ...menu, sourceNodeId: node.id, ...(resolved ? { options: resolved } : {}) };
    if (
      next.sourceNodeId !== menu.sourceNodeId ||
      next.options?.some((entry, i) => entry !== menu.options?.[i])
    )
      changed = true;
    return next;
  });
  return changed ? { ...document, menus } : document;
}
export function withMenuEntries(menu: ModelMenu, options: MenuEntry[]): ModelMenu {
  return { ...menu, options, functions: options.map((entry) => entry.functionId).filter(Boolean) };
}
export function menuOptionIdentity(entry: MenuEntry): string | undefined {
  return entry.sourceNodeId
    ? `source:${entry.sourceNodeId}`
    : entry.identity
      ? `web:${entry.identity}`
      : undefined;
}

/** Move only one slot; preserve source attributes and repeated/missing function references. */
export function moveMenuEntry(menu: ModelMenu, position: number, direction: -1 | 1): ModelMenu {
  const next = position + direction;
  if (position < 0 || next < 0 || next >= menuEntries(menu).length) return menu;
  const entries = editableMenuEntries(menu);
  [entries[position], entries[next]] = [entries[next]!, entries[position]!];
  // Native Index is a numbered slot, not XML child order. Keep the slots attached to
  // positions, rather than moving their numbers with the entries.
  const slots = menuEntries(menu).map((entry, index) => entry.index ?? String(index));
  const options = entries.map((entry, index) => ({ ...entry, index: slots[index] }));
  // Native options may have no FunctionID. They remain in options/sourceTree, but the
  // legacy Web functions projection only admits nonempty IDs (same rule as import).
  return withMenuEntries(menu, options);
}

/** Never pass an untrusted imported URL to a browser navigation without this check. */
export type MenuCall = {
  functionId: string;
  name?: string;
  via: string;
  missing?: boolean;
  cycle?: boolean;
  children: MenuCall[];
};
/** Static XF000 calls in code, excluding comments and string literals (no script execution).
 * Editor.java 15328–15342 reads Script once and removes comments before searching. */
function staticScriptCalls(text: string): string[] {
  const ids: string[] = [];
  const source = text.replaceAll('#EOL#', '\n');
  const call = /instance\s*\.\s*callFunction\s*\(\s*(['"])([^'"\\\r\n]+)\1\s*\)/y;
  let state: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' = 'code';
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    const next = source[i + 1];
    if (state === 'line') {
      if (char === '\n' || char === '\r') state = 'code';
      continue;
    }
    if (state === 'block') {
      if (char === '*' && next === '/') {
        state = 'code';
        i++;
      }
      continue;
    }
    if (state !== 'code') {
      if (char === '\\') {
        i++;
        continue;
      }
      if (
        (state === 'single' && char === "'") ||
        (state === 'double' && char === '"') ||
        (state === 'template' && char === '`')
      )
        state = 'code';
      continue;
    }
    if (char === '/' && next === '/') {
      state = 'line';
      i++;
      continue;
    }
    if (char === '/' && next === '*') {
      state = 'block';
      i++;
      continue;
    }
    if (char === "'") {
      state = 'single';
      continue;
    }
    if (char === '"') {
      state = 'double';
      continue;
    }
    if (char === '`') {
      state = 'template';
      continue;
    }
    if (char !== 'i' || (i > 0 && /[\w$]/.test(source[i - 1]!))) continue;
    call.lastIndex = i;
    const match = call.exec(source);
    if (match) {
      ids.push(match[2]!);
      i += match[0].length - 1;
    }
  }
  return ids;
}

/** Source Editor.java 15320–15437: static call edges only; never execute scripts to preview. */
export function menuCallHierarchy(document: ModelDocument, functionId: string): MenuCall {
  const expand = (id: string, via: string, ancestors: Set<string>): MenuCall => {
    const matches = document.functions.filter((fn) => fn.id === id);
    if (matches.length !== 1) return { functionId: id, via, missing: true, children: [] };
    const fn = matches[0]!;
    if (ancestors.has(id)) return { functionId: id, name: fn.name, via, cycle: true, children: [] };
    const edges: { id: string; via: string }[] = [];
    const add = (id: string | undefined, via: string) => {
      if (id) edges.push({ id, via });
    };
    const buttons = (list: typeof fn.buttons, prefix: string) =>
      list.forEach((button, i) => {
        for (const hit of button.action.matchAll(/CALL\(([^)]*)\)/g))
          add(hit[1]?.split(',')[0]?.trim(), `${prefix} button ${i + 1}`);
      });
    if (fn.type === 'XF000') {
      // Imported Script is also projected as an execute script. The editable canonical
      // execute body wins over stale source attributes, even after a user changes it.
      const executable = fn.scripts.filter((script) => script.event === 'execute');
      const texts = executable.length
        ? executable.map((script) => script.text)
        : [fn.attributes.Script ?? ''];
      for (const text of texts)
        for (const id of staticScriptCalls(text)) add(id, 'script callFunction');
    }
    if (fn.type === 'XF100' || fn.type === 'XF110') {
      add(fn.attributes.DetailFunction, 'DetailFunction');
      buttons(fn.buttons, 'function');
    }
    if (fn.type === 'XF200') {
      buttons(fn.buttons, 'function');
      add(fn.attributes.FunctionAfterInsert, 'FunctionAfterInsert');
    }
    if (fn.type === 'XF300') {
      add(fn.attributes.HeaderFunction, 'HeaderFunction');
      fn.details.forEach((detail, i) => {
        add(detail.attributes.DetailFunction, `detail ${i + 1}`);
        buttons(detail.buttons, `detail ${i + 1}`);
      });
      buttons(fn.buttons, 'function');
    }
    const next = new Set(ancestors);
    next.add(id);
    return {
      functionId: id,
      name: fn.name,
      via,
      children: edges.map((edge) => expand(edge.id, edge.via, next)),
    };
  };
  return expand(functionId, 'menu option', new Set());
}

export function menuOptionEligibility(type: string): string | undefined {
  // Menu.HTML: options must start without input parameters; XF200/XF310 are target/detail forms.
  return ['XF000', 'XF100', 'XF110', 'XF300'].includes(type)
    ? undefined
    : `機能タイプ ${type} はメニューからパラメータなしで起動できるか未確認です`;
}

// Shared Editor/validation wording: syntax alone cannot authorize a project asset.
// Keep non-HTTP(S) references intact and let the runtime I07 resolver decide delivery.
export const menuHelpReferenceNotice =
  'メニューのヘルプURLは安全なhttp(s)形式ではありません。プロジェクト内の相対パスは認可後に隔離表示または資料をダウンロードします。絶対パス・file: URLは所有者の許可フォルダ内のみ、http(s) URLは許可された接続先のみ開きます。その他の形式や範囲外の親参照は拒否します。値は保持されます。';

export function safeMenuHelpUrl(value: string): string | undefined {
  if (
    !/^https?:\/\//i.test(value) ||
    [...value].some((char) => char.charCodeAt(0) <= 31 || char.charCodeAt(0) === 127)
  )
    return undefined;
  try {
    const url = new URL(value);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password
    )
      return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}
