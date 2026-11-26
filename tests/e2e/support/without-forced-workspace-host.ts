/** Only for synchronous construction of the injected 5b adapter control.
 * Playwright workers have separate environments; no request runs in this scope. */
export function withoutForcedWorkspaceHost<T>(create: () => T): T {
  const previous = process.env.XTEA_S12_FORCE_HOST;
  delete process.env.XTEA_S12_FORCE_HOST;
  try {
    return create();
  } finally {
    if (previous !== undefined) process.env.XTEA_S12_FORCE_HOST = previous;
  }
}
