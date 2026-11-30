export function separateRoots(install: string, data: string): [string, string];
export function withInstallLock<T>(root: string, operation: () => T | Promise<T>): Promise<T>;
export function serverEnvironment(data: string, port: string): NodeJS.ProcessEnv;
export function launch(
  root: string,
  args: string[],
  candidate?: string,
  allowActive?: boolean,
): Promise<void>;
