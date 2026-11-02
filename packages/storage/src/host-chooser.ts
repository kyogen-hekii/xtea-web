import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { opendirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { hostPathLexicallyWithin, hostPathWithin } from './host-path';
import type { HostAccessPolicy } from './host-access';
import { StorageError } from './errors';

export type HostChooserConfig = {
  kind: 'file' | 'directory';
  title: string;
  extensions: string;
  currentFolder: string;
  filter?: number;
};
export type HostChooserInput = { path?: string; select?: string; filter?: number };
export type HostChooserListing = {
  directory: string;
  parent?: string;
  entries: { name: string; path: string; directory: boolean; token: string }[];
  token?: string;
  filters: string[];
  filter: number;
};
const refused = () =>
  new StorageError(
    'Host chooser: path is not allowed, missing, or changed. Reopen the allowed folders.',
    422,
  );
function fingerprint(path: string) {
  const info = statSync(path);
  return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs, info.isDirectory()].join(':');
}
/** Shared server-host browser. A token proves a listed identity, not authority:
 * policy, lexical/canonical containment and file identity are checked again on approval. */
export class HostChooser {
  private readonly secret = randomBytes(32);
  constructor(private readonly policy: HostAccessPolicy) {}
  run(
    project: string,
    actor: string,
    scope: string,
    config: HostChooserConfig,
    input: HostChooserInput,
  ): HostChooserListing | { selected: string } {
    try {
      const { revision, policy } = this.policy.read(project);
      const roots = policy.folders.filter((root) => {
        try {
          return realpathSync.native(root) === root && statSync(root).isDirectory();
        } catch {
          return false;
        }
      });
      const checked = (path: string) => {
        // Reject traversal even when normalization would land within a grant.
        if (
          !isAbsolute(path) ||
          // eslint-disable-next-line no-control-regex -- host path boundary.
          /[\x00-\x1f\x7f]/.test(path) ||
          path.split(/[\\/]/).includes('..') ||
          !roots.some((root) => hostPathLexicallyWithin(root, path))
        )
          throw refused();
        const canonical = realpathSync.native(path);
        if (!roots.some((root) => hostPathWithin(root, canonical))) throw refused();
        const info = statSync(canonical);
        if (!info.isDirectory() && !info.isFile()) throw refused();
        return { canonical, directory: info.isDirectory() };
      };
      // JFileChooser keeps all-files and each separately choosable extension;
      // setFileFilter in the native loop leaves the last extension active.
      const filters = config.extensions.split(';').filter(Boolean);
      const filter = input.filter ?? config.filter ?? filters.length - 1;
      if (!Number.isInteger(filter) || filter < -1 || filter >= filters.length) throw refused();
      const allowedFile = (path: string) =>
        filter === -1 || path.toLowerCase().endsWith('.' + filters[filter]!.toLowerCase());
      const sign = (payload: string) =>
        createHmac('sha256', this.secret).update(payload).digest('base64url');
      const token = (path: string) => {
        const payload = Buffer.from(
          JSON.stringify({
            project,
            // Ownership keys are server-only, even inside a signed payload.
            scope: sign(scope),
            revision,
            path,
            identity: fingerprint(path),
            expires: Date.now() + 600000,
          }),
        ).toString('base64url');
        return payload + '.' + sign(payload);
      };
      if (input.select) {
        const [payload, mac] = input.select.split('.');
        if (
          !payload ||
          !mac ||
          mac.length !== sign(payload).length ||
          !timingSafeEqual(Buffer.from(mac), Buffer.from(sign(payload)))
        )
          throw refused();
        const claim = JSON.parse(Buffer.from(payload, 'base64url').toString());
        if (
          claim.project !== project ||
          claim.scope !== sign(scope) ||
          claim.revision !== revision ||
          claim.expires < Date.now()
        )
          throw refused();
        const item = checked(claim.path);
        if (
          item.canonical !== claim.path ||
          fingerprint(item.canonical) !== claim.identity ||
          item.directory !== (config.kind === 'directory') ||
          (!item.directory && !allowedFile(item.canonical))
        )
          throw refused();
        this.policy.audit(
          project,
          actor,
          'chooser.select',
          item.canonical,
          true,
          'canonical host path',
        );
        return { selected: item.canonical };
      }
      const entries: HostChooserListing['entries'] = [];
      const add = (path: string, name: string) => {
        const item = checked(path);
        if (!item.directory && (config.kind === 'directory' || !allowedFile(item.canonical)))
          return;
        entries.push({
          name,
          path: item.canonical,
          directory: item.directory,
          token: token(item.canonical),
        });
      };
      let path = input.path ?? config.currentFolder;
      if (!path) {
        for (const root of roots) add(root, root);
        this.policy.audit(project, actor, 'chooser.list', '', true, 'allowed roots');
        return { directory: '', entries, filters, filter };
      }
      let item = checked(path);
      if (!item.directory) {
        path = dirname(item.canonical);
        item = checked(path);
      }
      const before = fingerprint(item.canonical);
      const directory = opendirSync(item.canonical);
      try {
        let count = 0;
        for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
          if (++count > 1000)
            throw new StorageError(
              'Host chooser: folder exceeds 1000 entries. Choose a smaller folder.',
              422,
            );
          try {
            add(join(item.canonical, entry.name), entry.name);
          } catch {
            /* Never disclose escaped, vanished or special entries. */
          }
        }
      } finally {
        directory.closeSync();
      }
      if (checked(path).canonical !== item.canonical || before !== fingerprint(item.canonical))
        throw refused();
      const parent = dirname(item.canonical);
      const result = {
        directory: item.canonical,
        filters,
        filter,
        entries: entries.sort(
          (a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name),
        ),
        ...(roots.some((root) => hostPathWithin(root, parent)) ? { parent } : {}),
        ...(config.kind === 'directory' ? { token: token(item.canonical) } : {}),
      };
      this.policy.audit(project, actor, 'chooser.list', item.canonical, true, 'allowed contents');
      return result;
    } catch (error) {
      this.policy.audit(project, actor, 'chooser', '', false, 'refused');
      if (error instanceof StorageError) throw error;
      throw refused(); // OS errors must not reveal an ungranted target or its existence.
    }
  }
}
