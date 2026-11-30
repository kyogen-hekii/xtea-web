export function installRelease(
  root: string,
  prepare: (pending: string) => void | Promise<void>,
  activate?: boolean,
): Promise<string>;
export function promoteRelease(root: string, candidate: string, expected: string): Promise<void>;
export function localRuntimeTrees(platform: string, arch: string): string[];
export function localRuntimeEvidence(
  platform: string,
  arch: string,
  manifest: {
    dependencies: Record<
      string,
      {
        classification: string;
        version: string;
        integrity: string;
        treeSha256: string | null;
        notices: { path: string }[];
        blocker?: string;
      }
    >;
    dependencyObservations: Record<string, { installed: boolean; targetApplicable: boolean }>;
  },
  lock: {
    packages: Record<
      string,
      {
        version: string;
        integrity: string;
        os?: string[];
        cpu?: string[];
        dependencies?: Record<string, string>;
      }
    >;
  },
  observe: (path: string, name: string, version: string) => string,
): {
  path: string;
  version: string;
  treeSha256: string;
  evidence: string;
  notices: string[];
  blocker: string | null;
}[];
