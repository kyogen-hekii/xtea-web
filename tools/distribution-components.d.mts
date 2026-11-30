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
  packages: {
    name: string;
    version: string;
    classification: 'bundled' | 'external' | 'excluded';
    includedIn: string[];
    blocker: string | null;
    notices: { path: string; sha256: string; source?: string }[];
  }[];
  assets: { path: string; includedIn: string[] }[];
};
export function componentNotices(inventory: ReturnType<typeof componentInventory>): string;
