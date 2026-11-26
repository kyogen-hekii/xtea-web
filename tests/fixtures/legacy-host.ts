import { createApp } from '../../apps/server/src/app';

/** Explicit OFF control for fixtures with private registrations or legacy wire
 * oracles. App construction is synchronous; never hold the override across a
 * request or an await. The production store must actually remain unswitched. */
export function createLegacyApp(...args: Parameters<typeof createApp>) {
  const force = process.env.XTEA_S12_FORCE_HOST;
  delete process.env.XTEA_S12_FORCE_HOST;
  try {
    const app = createApp(...args);
    if (args[0].sessionWorkspaceRootsEnabled) throw Error('Expected an unswitched fixture host.');
    return app;
  } finally {
    if (force !== undefined) process.env.XTEA_S12_FORCE_HOST = force;
  }
}
