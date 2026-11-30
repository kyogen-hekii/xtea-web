export function componentInventory(
  catalog: {
    lockSha256: string;
    dependencies: Record<string, object>;
    assets: Record<string, object>;
  },
  lock: { packages: Record<string, object> },
  buildRecords: { path: string; contributors: string[] }[],
): {
  distributionApproved: false;
  packages: { name: string; version: string; includedIn: string[]; notices: { path: string }[] }[];
  assets: { path: string; includedIn: string[] }[];
};
export function componentNotices(inventory: ReturnType<typeof componentInventory>): string;
