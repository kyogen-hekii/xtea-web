import { z } from 'zod';
import { decodeLegacyEol, sortSystemTerms } from './system-content';
import { maintenanceTimestamp } from './maintenance-summary';

const text = z.string().max(2_000_000);
/** ID is an internal, stable identity; attributes.ID retains the original native value. */
export const maintenanceLogSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(128)
      .refine((value) => [...value].every((c) => c.charCodeAt(0) >= 32)),
    sortKey: text,
    headder: text, // Canonical field name retained for existing saves.
    headingAttribute: z.literal('Header').optional(), // Runtime source provenance; absent in older saves.
    description: text,
    attributes: z.record(z.string().max(128), text),
  })
  .strict();
export type MaintenanceLog = z.infer<typeof maintenanceLogSchema>;

export const sortMaintenanceLogs = sortSystemTerms<MaintenanceLog>;

/** Missing fields in old saves may be recovered from the original imported tree. Never guess on corrupt trees. */
export function maintenanceLogsOf(document: {
  maintenanceLogs?: MaintenanceLog[];
  sourceTree: string;
}): MaintenanceLog[] {
  if (document.maintenanceLogs !== undefined) return document.maintenanceLogs;
  if (!document.sourceTree) return [];
  const tree = JSON.parse(document.sourceTree) as unknown;
  const source = z
    .object({
      children: z.array(
        z
          .object({
            name: z.string(),
            id: z.string(),
            attributes: z.record(z.string(), z.string()),
          })
          .passthrough(),
      ),
    })
    .passthrough()
    .parse(tree);
  const logs = source.children
    .filter((child) => child.name === 'MaintenanceLog')
    .map((child) => ({
      id: child.id,
      sortKey: child.attributes.SortKey ?? '',
      headder: child.attributes.Headder ?? '',
      description: decodeLegacyEol(child.attributes.Descriptions ?? ''),
      attributes: child.attributes,
    }));
  if (new Set(logs.map((log) => log.id)).size !== logs.length)
    throw new Error('Duplicate maintenance identities in source tree');
  return sortMaintenanceLogs(z.array(maintenanceLogSchema).max(2000).parse(logs));
}

/** Native next numeric ID (max + 1); malformed native IDs are retained but not used for allocation. */
export function newMaintenanceLog(
  logs: readonly MaintenanceLog[],
  version: string,
  identity: string,
  overview = '',
  now = new Date(),
): MaintenanceLog {
  const ids = new Set(logs.map((log) => log.id));
  if (ids.has(identity)) throw new Error('Duplicate maintenance identity');
  const nativeIds = new Set(logs.map((log) => log.attributes.ID));
  let next = 1;
  for (const native of nativeIds) {
    if (native && /^(0|[1-9]\d*)$/.test(native)) {
      const value = Number(native);
      if (Number.isSafeInteger(value)) {
        // Native max+1 must stay exactly representable; incrementing MAX_SAFE_INTEGER
        // rounds off and a collision at that value would otherwise loop forever.
        if (value === Number.MAX_SAFE_INTEGER)
          throw new Error('No available native maintenance ID');
        next = Math.max(next, value + 1);
      }
    }
  }
  while (nativeIds.has(String(next))) {
    if (next >= Number.MAX_SAFE_INTEGER) throw new Error('No available native maintenance ID');
    next++;
  }
  if (!Number.isSafeInteger(next)) throw new Error('No available native maintenance ID');
  return maintenanceLogSchema.parse({
    id: identity,
    sortKey: maintenanceTimestamp(now),
    headder: version,
    description: overview,
    attributes: { ID: String(next) },
  });
}

/** Copy keeps the source attributes (including unknowns), but allocates an independent native
 * and Web identity. Like native paste, its content may subsequently be edited separately. */
export function copyMaintenanceLog(
  logs: readonly MaintenanceLog[],
  id: string,
  identity: string,
): MaintenanceLog {
  const original = logs.find((log) => log.id === id);
  if (!original || logs.filter((log) => log.id === id).length !== 1)
    throw new Error('Maintenance identity is missing or ambiguous');
  const allocated = newMaintenanceLog(logs, original.headder, identity);
  return maintenanceLogSchema.parse({
    ...original,
    id: identity,
    attributes: { ...original.attributes, ID: allocated.attributes.ID },
  });
}

export function updateMaintenanceLog(
  logs: readonly MaintenanceLog[],
  change: MaintenanceLog,
): MaintenanceLog[] {
  if (logs.filter((log) => log.id === change.id).length !== 1)
    throw new Error('Maintenance identity is missing or ambiguous');
  return sortMaintenanceLogs(
    logs.map((log) => (log.id === change.id ? maintenanceLogSchema.parse(change) : log)),
  );
}

export function deleteMaintenanceLog(
  logs: readonly MaintenanceLog[],
  id: string,
): MaintenanceLog[] {
  if (logs.filter((log) => log.id === id).length !== 1)
    throw new Error('Maintenance identity is missing or ambiguous');
  return logs.filter((log) => log.id !== id);
}
