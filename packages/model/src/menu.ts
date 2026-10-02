import type { ModelDocument } from './application';

export type ModelMenu = ModelDocument['menus'][number];
export type MenuEntry = NonNullable<ModelMenu['options']>[number];

/** Old Web definitions only carried the ordered function IDs. Do not mutate them on read. */
export function menuEntries(menu: ModelMenu): MenuEntry[] {
  return menu.options ?? menu.functions.map((functionId) => ({ functionId }));
}

/** Move only one slot; preserve source attributes and repeated/missing function references. */
export function moveMenuEntry(menu: ModelMenu, position: number, direction: -1 | 1): ModelMenu {
  const entries = menuEntries(menu).map((entry) => ({ ...entry }));
  const next = position + direction;
  if (position < 0 || next < 0 || next >= entries.length) return menu;
  [entries[position], entries[next]] = [entries[next]!, entries[position]!];
  // Native Index is a numbered slot, not XML child order. Keep the slots attached to
  // positions, rather than moving their numbers with the entries.
  const slots = menuEntries(menu).map((entry, index) => entry.index ?? String(index));
  const options = entries.map((entry, index) => ({ ...entry, index: slots[index] }));
  // Native options may have no FunctionID. They remain in options/sourceTree, but the
  // legacy Web functions projection only admits nonempty IDs (same rule as import).
  return { ...menu, options, functions: options.map((entry) => entry.functionId).filter(Boolean) };
}

/** Never pass an untrusted imported URL to a browser navigation without this check. */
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
