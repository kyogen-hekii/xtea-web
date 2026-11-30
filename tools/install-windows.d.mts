export function installRelease(
  root: string,
  prepare: (pending: string) => void | Promise<void>,
  activate?: boolean,
): Promise<string>;
export function promoteRelease(root: string, candidate: string, expected: string): Promise<void>;
