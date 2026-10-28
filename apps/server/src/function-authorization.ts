import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { directlyLaunchableFunctions, type MenuPreparation, type ModelDocument } from '@xtea/model';
import type { AuthPrincipal } from './auth';
import type { RuntimePrincipal } from './runtime-auth';

type Subject = { principal: RuntimePrincipal; project: string; client: string };
type Applied = { document: ModelDocument; revision: number };
type Dependencies = {
  identity: (key: string) => { principal: RuntimePrincipal; menuGrant: string } | undefined;
  applied: (project: string) => Applied;
  run: (
    project: string,
    run: string,
    client: string,
  ) =>
    | {
        functionId: string;
        revision: number;
        definitionTag: string;
        frames: { functionId: string; frameId: string; depth: number }[];
      }
    | undefined;
  prepare: (
    project: string,
    user: string,
    grant: string,
  ) => { revision: number; definitionTag: string; preload: MenuPreparation };
};
type Frame = {
  subject: Subject;
  run: string;
  root: string;
  revision: number;
  definitionTag: string;
  functionId: string;
  frameId: string;
  depth: number;
  parent?: Frame;
  active: boolean;
};
const tokenValid = (token: string) =>
  /^[A-Za-z0-9_-]{43}$/.test(token) &&
  Buffer.from(token, 'base64url').toString('base64url') === token;
const digest = (token: string) => createHash('sha256').update(token, 'ascii').digest('hex');

/** Authority is distinct from preparation. Tokens identify server-registered,
 * live child frames, not a caller-supplied parent ID. No issuance route is
 * mounted in CP2B; only trusted execution code may register an actual child. */
export class FunctionAuthority {
  private readonly frames = new WeakMap<object, Frame>();
  private readonly tokens = new Map<string, Frame>();
  constructor(private readonly dependencies: Dependencies) {}

  private scope(subject: Subject, requireClient = true) {
    const { principal, project, client } = subject;
    if (principal.project !== project) return undefined;
    if (requireClient) {
      const prefix = `xtea-auth:${principal.sessionKey}:`;
      if (!client.startsWith(prefix)) return undefined;
      const tail = client.slice(prefix.length);
      const parts = tail.split(':');
      if (
        parts.length === 1
          ? !z.uuid().safeParse(parts[0]).success
          : parts.length !== 3 ||
            parts[0] !== 'xtea-tab' ||
            !z.uuid().safeParse(parts[1]).success ||
            !z.uuid().safeParse(parts[2]).success
      )
        return undefined;
    }
    const current = this.dependencies.identity(principal.sessionKey);
    if (
      !current ||
      current.principal.id !== principal.id ||
      current.principal.project !== project ||
      current.principal.sessionKey !== principal.sessionKey ||
      current.principal.revision !== principal.revision
    )
      return undefined;
    const applied = this.dependencies.applied(project);
    return {
      ...applied,
      definitionTag: createHash('sha256').update(JSON.stringify(applied.document)).digest('hex'),
      grant: current.menuGrant,
      direct: directlyLaunchableFunctions(applied.document, {
        role: 'runtime',
        menuGrant: current.menuGrant,
      }),
    };
  }

  private validFrame(frame: Frame) {
    const chain: Frame[] = [];
    for (let current: Frame | undefined = frame; current; current = current.parent) {
      if (!current.active) return false;
      chain.unshift(current);
    }
    const scope = this.scope(frame.subject);
    if (
      !scope ||
      scope.revision !== frame.revision ||
      scope.definitionTag !== frame.definitionTag ||
      !scope.direct.has(frame.root)
    )
      return false;
    const run = this.dependencies.run(frame.subject.project, frame.run, frame.subject.client);
    return (
      !!run &&
      run.functionId === frame.root &&
      run.revision === frame.revision &&
      run.definitionTag === frame.definitionTag &&
      chain.every((expected, index) => {
        const actual = run.frames[index];
        return (
          actual?.frameId === expected.frameId &&
          actual.functionId === expected.functionId &&
          actual.depth === expected.depth &&
          actual.depth === index
        );
      })
    );
  }

  /** Single decision for every function-ID HTTP operation. Owners are a strict
   * no-op: do not even look up the project/definition, preserving old errors. */
  authorize(
    principal: AuthPrincipal,
    project: string,
    functionId: string,
    client: string,
    token?: string,
  ): boolean {
    if (principal.role === 'owner') return true;
    try {
      const subject = { principal, project, client };
      if (token !== undefined) {
        if (!tokenValid(token)) return false;
        const frame = this.tokens.get(digest(token));
        return (
          !!frame &&
          frame.functionId === functionId &&
          frame.subject.project === project &&
          frame.subject.client === client &&
          frame.subject.principal.sessionKey === principal.sessionKey &&
          frame.subject.principal.id === principal.id &&
          frame.subject.principal.revision === principal.revision &&
          this.validFrame(frame)
        );
      }
      // Direct grants bind to the authenticated principal, not an isolation
      // cookie. The route may authorize before allocating a new runtime cookie.
      return this.scope(subject, false)?.direct.has(functionId) ?? false;
    } catch {
      return false;
    }
  }

  /** Host-only; returns a summary only for a freshly validated principal, and
   * refuses a concurrent application revision change. Never grants execution. */
  preparation(principal: RuntimePrincipal, project: string, client: string) {
    try {
      const scope = this.scope({ principal, project, client });
      if (!scope) return undefined;
      const result = this.dependencies.prepare(project, principal.id, scope.grant);
      return result.revision === scope.revision && result.definitionTag === scope.definitionTag
        ? structuredClone(result.preload)
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** Host-only presentation scope. The authenticated grant and the applied
   * document/preparation must still refer to the same revision and bytes. It is
   * not a wire DTO and never authorizes a function or a retained continuation. */
  presentationScope(principal: RuntimePrincipal, project: string, client: string) {
    try {
      const scope = this.scope({ principal, project, client });
      if (!scope) return undefined;
      const preparation = this.dependencies.prepare(project, principal.id, scope.grant);
      const current = this.scope({ principal, project, client });
      if (
        !current ||
        current.revision !== scope.revision ||
        current.definitionTag !== scope.definitionTag ||
        current.grant !== scope.grant ||
        preparation.revision !== scope.revision ||
        preparation.definitionTag !== scope.definitionTag
      )
        return undefined;
      return {
        document: scope.document,
        revision: scope.revision,
        definitionTag: scope.definitionTag,
        menuGrant: scope.grant,
        preload: structuredClone(preparation.preload),
      };
    } catch {
      return undefined;
    }
  }

  /** Names of actual live frames only. A caller cannot request a child by ID;
   * no frame identity or delegation token is returned in the presentation. */
  presentationFrames(
    principal: RuntimePrincipal,
    project: string,
    client: string,
    runId: string,
  ): string[] | undefined {
    try {
      const root = this.openRoot(principal, project, client, runId);
      const frame = root && this.frames.get(root);
      const run = this.dependencies.run(project, runId, client);
      const scope = this.scope({ principal, project, client });
      if (
        !frame ||
        !run ||
        !scope ||
        !this.validFrame(frame) ||
        run.revision !== scope.revision ||
        run.definitionTag !== scope.definitionTag ||
        !run.frames.every(
          (item, index) =>
            item.depth === index &&
            scope.document.functions.filter((fn) => fn.id === item.functionId).length === 1,
        )
      )
        return undefined;
      return run.frames.map((item) => item.functionId);
    } catch {
      return undefined;
    }
  }

  /** Only a real, still-live, directly authorized root can anchor a run. */
  openRoot(
    principal: RuntimePrincipal,
    project: string,
    client: string,
    run: string,
  ): object | undefined {
    try {
      const subject = { principal: { ...principal }, project, client };
      const scope = this.scope(subject),
        live = this.dependencies.run(project, run, client);
      if (
        !scope ||
        !live ||
        live.revision !== scope.revision ||
        live.definitionTag !== scope.definitionTag ||
        live.frames[0]?.functionId !== live.functionId ||
        live.frames[0]?.depth !== 0 ||
        !scope.direct.has(live.functionId)
      )
        return undefined;
      const frame: Frame = {
        subject,
        run,
        root: live.functionId,
        revision: live.revision,
        definitionTag: scope.definitionTag,
        functionId: live.functionId,
        frameId: live.frames[0]!.frameId,
        depth: 0,
        active: true,
      };
      const handle = Object.freeze({});
      this.frames.set(handle, frame);
      return handle;
    } catch {
      return undefined;
    }
  }

  /** This method is for a trusted server invocation event, never an HTTP body:
   * a JSON copy or guessed parent ID cannot reproduce the private frame handle. */
  child(parentHandle: object, functionId: string): { frame: object; token: string } | undefined {
    try {
      const parent = this.frames.get(parentHandle);
      if (!parent || !this.validFrame(parent) || this.tokens.size >= 1000) return undefined;
      const scope = this.scope(parent.subject);
      const live = this.dependencies.run(parent.subject.project, parent.run, parent.subject.client);
      const actualParent = live?.frames[parent.depth];
      const actualChild = live?.frames[parent.depth + 1];
      if (
        !scope ||
        !live ||
        live.revision !== parent.revision ||
        live.definitionTag !== parent.definitionTag ||
        scope.revision !== parent.revision ||
        scope.definitionTag !== parent.definitionTag ||
        !scope.direct.has(parent.root) ||
        actualParent?.frameId !== parent.frameId ||
        actualChild?.functionId !== functionId ||
        actualChild.depth !== parent.depth + 1 ||
        scope.document.functions.filter((fn) => fn.id === functionId).length !== 1
      )
        return undefined;
      const frame: Frame = {
        ...parent,
        functionId,
        frameId: actualChild.frameId,
        depth: actualChild.depth,
        parent,
        active: true,
      };
      const handle = Object.freeze({});
      let token: string, key: string;
      do {
        token = randomBytes(32).toString('base64url');
        key = digest(token);
      } while (this.tokens.has(key));
      this.frames.set(handle, frame);
      this.tokens.set(key, frame);
      return { frame: handle, token };
    } catch {
      return undefined;
    }
  }

  /** A parent closing invalidates all descendants, even if their tokens remain
   * in a browser. Token map entries are reclaimed without granting any fallback. */
  close(handle: object) {
    const parent = this.frames.get(handle);
    if (!parent) return;
    parent.active = false;
    for (const [key, frame] of this.tokens) {
      for (let current: Frame | undefined = frame; current; current = current.parent)
        if (current === parent) {
          this.tokens.delete(key);
          break;
        }
    }
  }
}
