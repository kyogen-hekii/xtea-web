export function installRelease(
  root: string,
  prepare: (pending: string) => void | Promise<void>,
): Promise<string>;
