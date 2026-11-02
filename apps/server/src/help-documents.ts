import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StorageError, type ProjectStore } from '@xtea/storage';

function denied(message = 'ヘルプのリンクは許可された資料の範囲外です。'): never {
  throw new StorageError(message, 422);
}
function decoded(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return denied('ヘルプのリンクURIが不正です。');
  }
}
type Location = { kind: 'project' | 'host'; path: string; root: string };
type Entry = { scope: string; location: Location; expires: number };
/** Opaque, bounded navigation cursors contain no file bytes. Every read checks
 * the current menu/grant/definition and the current S26 policy again. */
export class HelpDocuments {
  private readonly entries = new Map<string, Entry>();
  constructor(private readonly store: ProjectStore) {}

  read(project: string, actor: string, scope: string, reference: string, token = '', link = '') {
    for (const [key, entry] of this.entries)
      if (entry.expires <= Date.now()) this.entries.delete(key);
    let location: Location;
    let target = reference;
    let fragment = '';
    const splitFragment = (value: string) => {
      const index = value.indexOf('#');
      if (index < 0) return value;
      fragment = decoded(value.slice(index + 1));
      return value.slice(0, index);
    };
    if (token) {
      const entry = this.entries.get(token);
      if (!entry || entry.scope !== scope)
        denied('ヘルプの参照が失効しました。再度開いてください。');
      location = entry.location;
      if (
        link.length > 2048 ||
        [...link].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
      )
        denied();
      if (/^https?:/i.test(link)) return this.store.hostAccess.help(project, actor, link);
      if (/^[a-z][a-z0-9+.-]*:/i.test(link) && !/^file:/i.test(link)) denied();
      if (location.kind === 'host') {
        const base = location.path;
        const path = splitFragment(link);
        target = /^file:/i.test(path)
          ? fileURLToPath(path)
          : !path
            ? base
            : isAbsolute(path)
              ? path
              : resolve(dirname(base), decoded(path));
        location = { ...location, path: target };
      } else {
        if (/^file:/i.test(link) || /^[a-z]:/i.test(link)) denied();
        const url = new URL(link.replaceAll('\\', '/'), 'https://help.invalid/' + location.path);
        if (url.origin !== 'https://help.invalid' || url.search) denied();
        target = decoded(url.pathname.slice(1));
        fragment = decoded(url.hash.slice(1));
        if (!target.startsWith(location.root)) denied();
        location = { ...location, path: target };
      }
    } else if (/^https?:/i.test(target)) {
      return this.store.hostAccess.help(project, actor, target);
    } else if (isAbsolute(target) || /^file:/i.test(target)) {
      target = /^file:/i.test(target) ? fileURLToPath(splitFragment(target)) : target;
      location = { kind: 'host', path: target, root: '' };
    } else {
      target = splitFragment(target);
      const found = this.store.resolveProjectAsset(project, target);
      if (found.status !== 'resolved') denied(found.reason);
      target = found.path;
      location = {
        kind: 'project',
        path: target,
        root: target.slice(0, target.lastIndexOf('/') + 1),
      };
    }
    let name: string, bytes: Buffer, mime: string;
    if (location.kind === 'host') {
      const file = this.store.hostAccess.help(project, actor, target);
      if (file.kind !== 'file') denied();
      name = file.name;
      bytes = Buffer.from(file.bytes);
      mime = /\.pdf$/i.test(name)
        ? 'application/pdf'
        : /\.html?$/i.test(name)
          ? 'text/html'
          : /\.png$/i.test(name)
            ? 'image/png'
            : /\.jpe?g$/i.test(name)
              ? 'image/jpeg'
              : /\.gif$/i.test(name)
                ? 'image/gif'
                : /\.webp$/i.test(name)
                  ? 'image/webp'
                  : 'application/octet-stream';
    } else {
      const found = this.store.resolveProjectAsset(project, target);
      if (found.status !== 'resolved') denied(found.reason);
      const asset = this.store.projectAsset(project, found.path);
      name = asset.name;
      mime = asset.mime;
      bytes = Buffer.from(asset.base64, 'base64');
    }
    if (this.entries.size >= 1000)
      denied('ヘルプの参照数が上限です。しばらくして再度開いてください。');
    const next = randomUUID();
    this.entries.set(next, { scope, location, expires: Date.now() + 10 * 60_000 });
    return {
      kind: 'document' as const,
      token: next,
      name,
      mime,
      base64: bytes.toString('base64'),
      ...(fragment ? { fragment } : {}),
    };
  }
}
