import type { ModelDocument } from './application';
import { menuEntries, type ModelMenu } from './menu';
import { menuGrantSchema } from './project-users';

/** Project-user grants are source tokens, not whitespace-normalized identifiers.
 * Invalid, absent or ambiguous grants never fall back to all menus. */
export function grantedMenus(document: ModelDocument, grant: unknown): ModelMenu[] {
  const parsed = menuGrantSchema.safeParse(grant);
  if (!parsed.success || !parsed.data) return [];
  if (parsed.data === 'ALL') return [...document.menus];
  const tokens = new Set(parsed.data.split(','));
  const counts = new Map<string, number>();
  for (const menu of document.menus) counts.set(menu.id, (counts.get(menu.id) ?? 0) + 1);
  // Duplicate definition IDs cannot select an arbitrary menu; duplicate grant
  // tokens are harmless. Unknown tokens have no effect on known ones.
  return document.menus.filter((menu) => tokens.has(menu.id) && counts.get(menu.id) === 1);
}

/** Only menu options, not preload references, confer direct runtime authority. */
export function directlyLaunchableFunctions(
  document: ModelDocument,
  principal: { role: 'owner' } | { role: 'runtime'; menuGrant: unknown },
): Set<string> {
  if (principal.role === 'owner') return new Set(document.functions.map((fn) => fn.id));
  const counts = new Map<string, number>();
  for (const fn of document.functions) counts.set(fn.id, (counts.get(fn.id) ?? 0) + 1);
  return new Set(
    grantedMenus(document, principal.menuGrant)
      .flatMap((menu) => menuEntries(menu).map((option) => option.functionId))
      .filter((id) => !!id && counts.get(id) === 1),
  );
}
