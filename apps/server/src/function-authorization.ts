import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { directlyLaunchableFunctions, type MenuPreparation, type ModelDocument } from '@xtea/model';
import type { AuthPrincipal } from './auth';
import type { ExecutionFrame, ExecutionFrameObserver } from '@xtea/storage';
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
        /** Present only when a real retained aggregate frame owns the child. */
        aggregateOwner?: { functionId: string; frameId: string };
      }
    | undefined;
  prepare: (
    project: string,
    user: string,
    grant: string,
  ) => { revision: number; definitionTag: string; preload: MenuPreparation };
};
type ManagedFrame = { frame: ExecutionFrame; handle: object; token?: string };
type ManagedRun = { subject: Subject; run: string; stack: ManagedFrame[] };
type Frame = {
  subject: Subject;
  run: string;
  root: string;
  runRoot: string;
  aggregateOwner?: { functionId: string; frameId: string };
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
  private readonly managed = new Map<string, ManagedRun>();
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
      run.functionId === frame.runRoot &&
      (frame.aggregateOwner
        ? run.aggregateOwner?.functionId === frame.aggregateOwner.functionId &&
          run.aggregateOwner.frameId === frame.aggregateOwner.frameId
        : !run.aggregateOwner) &&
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

  /** A run selector is not a parent assertion. If present, only the current
   * server-managed child frame for this exact run/tab may grant the operation;
   * malformed, stale and foreign selectors never fall back to direct authority. */
  authorizeRunSelection(
    principal: AuthPrincipal,
    project: string,
    functionId: string,
    client: string,
    runId?: string,
  ): boolean {
    if (principal.role === 'owner') return true;
    if (runId === undefined) return this.authorize(principal, project, functionId, client);
    if (!z.uuid().safeParse(runId).success) return false;
    const token = this.activeChildToken(principal, project, client, runId, functionId);
    return !!token && this.authorize(principal, project, functionId, client, token);
  }

  /** Recheck an already admitted direct turn without rebuilding or cloning its
   * presentation. Read the current identity, grant and applied definition on
   * every check; the prior scope is only an equality fence, not a credential. */
  recheckDirectScope(
    principal: RuntimePrincipal,
    project: string,
    client: string,
    functionId: string,
    expected: { revision: number; definitionTag: string; menuGrant: string },
  ) {
    try {
      const current = this.scope({ principal, project, client });
      return (
        !!current &&
        current.direct.has(functionId) &&
        current.revision === expected.revision &&
        current.definitionTag === expected.definitionTag &&
        current.grant === expected.menuGrant
      );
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

  /** Only a live directly granted root, or a child actually owned by a live
   * directly granted aggregate frame, can anchor a run. */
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
        scope.document.functions.filter((fn) => fn.id === live.functionId).length !== 1 ||
        !scope.direct.has(live.aggregateOwner?.functionId ?? live.functionId)
      )
        return undefined;
      const frame: Frame = {
        subject,
        run,
        root: live.aggregateOwner?.functionId ?? live.functionId,
        runRoot: live.functionId,
        ...(live.aggregateOwner ? { aggregateOwner: { ...live.aggregateOwner } } : {}),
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
      const token = this.issue(frame);
      if (!token) return undefined;
      this.frames.set(handle, frame);
      return { frame: handle, token };
    } catch {
      return undefined;
    }
  }

  private issue(frame: Frame): string | undefined {
    if (this.tokens.size >= 1000 || !this.validFrame(frame)) return undefined;
    let token: string, key: string;
    do {
      token = randomBytes(32).toString('base64url');
      key = digest(token);
    } while (this.tokens.has(key));
    this.tokens.set(key, frame);
    return token;
  }

  /** Trusted engine-only observer. Each push is validated against the actual
   * registered run stack, not a client-supplied parent or static call graph.
   * Child tokens stay server-side; the adapter may retrieve only the live top
   * frame for an already authenticated project/tab/run. */
  observeFrames(
    principal: RuntimePrincipal,
    project: string,
    client: string,
    run: string,
  ): ExecutionFrameObserver {
    const subject = { principal: { ...principal }, project, client };
    const key = JSON.stringify([project, client, run]);
    const managed: ManagedRun = { subject, run, stack: [] };
    const dispose = () => {
      for (const item of managed.stack.toReversed()) this.close(item.handle);
      managed.stack.length = 0;
      if (this.managed.get(key) === managed) this.managed.delete(key);
    };
    return {
      enter: (frame) => {
        try {
          const live = this.dependencies.run(project, run, client);
          if (
            (frame.depth === 0 && this.managed.has(key)) ||
            frame.depth !== managed.stack.length ||
            live?.frames.length !== frame.depth + 1 ||
            live.frames[frame.depth]?.frameId !== frame.frameId ||
            live.frames[frame.depth]?.functionId !== frame.functionId
          )
            throw new Error('実行フレームを確認できません。');
          if (frame.depth === 0) {
            const handle = this.openRoot(principal, project, client, run);
            if (!handle) throw new Error('実行権限を確認できません。');
            const item: ManagedFrame = { frame: { ...frame }, handle };
            managed.stack.push(item);
            this.managed.set(key, managed);
            // A borrowed aggregate child is the engine's root frame but is not
            // a direct grant; it receives a token tied to the actual owner.
            if (live.aggregateOwner) {
              item.token = this.issue(this.frames.get(handle)!);
              if (!item.token) throw new Error('子の実行権限を確認できません。');
            }
          } else {
            const parent = managed.stack.at(-1);
            const issued = parent && this.child(parent.handle, frame.functionId);
            if (!issued) throw new Error('子の実行権限を確認できません。');
            managed.stack.push({ frame: { ...frame }, handle: issued.frame, token: issued.token });
          }
        } catch (error) {
          dispose();
          throw error;
        }
      },
      leave: (frame) => {
        const current = managed.stack.at(-1);
        if (
          !current ||
          current.frame.frameId !== frame.frameId ||
          current.frame.functionId !== frame.functionId ||
          current.frame.depth !== frame.depth
        ) {
          // Also handles an enter that failed after the engine pushed its frame.
          dispose();
          return;
        }
        this.close(current.handle);
        managed.stack.pop();
        if (!managed.stack.length) this.managed.delete(key);
      },
    };
  }

  /** Host-only lookup; run ID selects an existing live stack, never grants one. */
  activeChildToken(
    principal: RuntimePrincipal,
    project: string,
    client: string,
    run: string,
    functionId: string,
  ): string | undefined {
    const key = JSON.stringify([project, client, run]);
    const managed = this.managed.get(key);
    const top = managed?.stack.at(-1);
    if (
      !managed ||
      !top?.token ||
      top.frame.functionId !== functionId ||
      managed.subject.principal.sessionKey !== principal.sessionKey ||
      managed.subject.principal.id !== principal.id ||
      managed.subject.principal.revision !== principal.revision
    )
      return undefined;
    try {
      const live = this.dependencies.run(project, run, client);
      if (
        !live ||
        live.frames.length !== managed.stack.length ||
        live.frames.at(-1)?.frameId !== top.frame.frameId ||
        !this.authorize(principal, project, functionId, client, top.token)
      )
        return undefined;
      return top.token;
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
