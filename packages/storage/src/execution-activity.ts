import { AsyncLocalStorage } from 'node:async_hooks';
import { setImmediate } from 'node:timers/promises';
import type {
  ActivityOutcome,
  ActivityRecord,
  ExecutionProgress,
  ExecutionState,
} from '@xtea/model';
import { StorageError, retireBorrowedWait, terminalHostError } from './errors';

export type ActivityFrame = { frameId: string; functionId: string; depth: number };
type Line = NonNullable<ActivityRecord['lines']>[number];

type Scope = {
  activity: ExecutionActivity;
  frame: ActivityFrame;
  progress?: ExecutionProgress;
  lines: Line[];
  omitted: number;
  recorded: boolean;
  lastYield?: number;
};
const scopes = new AsyncLocalStorage<Scope>();
export const executionActivityScope = () => scopes.getStore();

type NativeResult = {
  returnMap: Record<string, unknown>;
  caughtScriptError?: string;
  reportFault?: string;
};
function resultOutcome(result: NativeResult) {
  const code = result.returnMap.RETURN_CODE;
  return {
    outcome: (result.caughtScriptError || result.reportFault
      ? 'failed'
      : code === '99'
        ? 'rejected'
        : code === '01'
          ? 'cancelled'
          : 'completed') as ActivityOutcome,
    returnCode: typeof code === 'string' && /^\d{2}$/.test(code) ? code : undefined,
    error:
      result.caughtScriptError || result.reportFault
        ? '機能のルール実行中に例外が発生しました。'
        : undefined,
  };
}

export class ExecutionActivity {
  readonly #active = new Map<string, Scope>();
  readonly #base: ActivityRecord;
  #finished = false;
  failure = false;

  constructor(
    base: Omit<ActivityRecord, 'startedAt' | 'outcome'>,
    private readonly write: (row: ActivityRecord) => void,
  ) {
    this.#base = { ...base, startedAt: new Date().toISOString(), outcome: 'running' };
  }

  #record(row: ActivityRecord) {
    // Telemetry must not change a business commit or strand a VM waiter. A
    // failed write is surfaced separately in the retained execution state.
    try {
      this.write(row);
    } catch {
      this.failure = true;
    }
  }

  start() {
    this.#record(this.#base);
  }

  async invoke<T extends NativeResult>(
    frame: ActivityFrame,
    execute: () => Promise<T>,
    parentId = scopes.getStore()?.frame.frameId,
    timerTick = false,
  ): Promise<T> {
    const scope: Scope = { activity: this, frame, lines: [], omitted: 0, recorded: false };
    const row = {
      ...this.#base,
      functionId: frame.functionId,
      frameId: frame.frameId,
      parentFrameId: parentId,
      ...(timerTick && { timerTick: true as const }),
      startedAt: new Date().toISOString(),
    };
    this.#active.set(frame.frameId, scope);
    const close = (result: Partial<ActivityRecord>) => {
      if (scope.recorded) return;
      scope.recorded = true;
      this.#record({
        ...row,
        ...result,
        endedAt: new Date().toISOString(),
        lines: scope.lines,
        omitted: scope.omitted || undefined,
      });
    };
    try {
      const result = await scopes.run(scope, execute);
      close(resultOutcome(result));
      return result;
    } catch (error) {
      close(errorOutcome(error));
      throw error;
    } finally {
      this.#active.delete(frame.frameId);
    }
  }

  /** Direct rules and LoginScript have no suspended browser turn. Their
   * progress and notices still belong to the exact VM invocation. */
  invokeSync<T>(frame: ActivityFrame, execute: () => T): T {
    const scope: Scope = { activity: this, frame, lines: [], omitted: 0, recorded: false };
    const row = { ...this.#base, frameId: frame.frameId, startedAt: new Date().toISOString() };
    try {
      const value = scopes.run(scope, execute);
      this.#record({
        ...row,
        outcome: 'completed',
        endedAt: new Date().toISOString(),
        lines: scope.lines,
        omitted: scope.omitted || undefined,
      });
      return value;
    } catch (error) {
      this.#record({
        ...row,
        ...errorOutcome(error),
        endedAt: new Date().toISOString(),
        lines: scope.lines,
        omitted: scope.omitted || undefined,
      });
      throw error;
    } finally {
      scope.recorded = true;
    }
  }

  finish(state: ExecutionState, outputWarning?: string) {
    // Detached consoles may update after their modal finishes; the run summary
    // is written once and frame records settle independently.
    if (this.#finished) return;
    this.#finished = true;
    const outcome =
      state.status === 'completed'
        ? resultOutcome({
            returnMap: state.result ?? {},
            caughtScriptError: state.errorDiagnostics?.length ? 'diagnostic' : undefined,
          })
        : state.status === 'cancelled'
          ? { outcome: 'cancelled' as const }
          : errorOutcome(state.error);
    this.#record({
      ...this.#base,
      ...outcome,
      endedAt: new Date().toISOString(),
      commits: state.commits,
      ...(outputWarning && !('error' in outcome && outcome.error) && { error: outputWarning }),
    });
  }

  presentation() {
    const progress = [...this.#active.values()].flatMap(({ progress }) =>
      progress ? [{ ...progress }] : [],
    );
    return {
      ...(progress.length ? { progress } : {}),
      ...(this.failure ? { activityLogUnavailable: true as const } : {}),
    };
  }
}

function errorOutcome(error: unknown): Partial<ActivityRecord> {
  if (error === retireBorrowedWait) return { outcome: 'cancelled' };
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (/^(?:未対応|この.*未対応|Unported\b)/i.test(text))
    return { outcome: 'unsupported', error: '機能または実行場面に未対応の操作があります。' };
  if (error instanceof StorageError && [409, 422].includes(error.status))
    return { outcome: 'rejected', error: '実行が拒否されました。' };
  return { outcome: 'failed', error: '機能の実行中に例外が発生しました。' };
}

/** Shared progress validation and log projection. Explicit capture at VM creation
 * also works when a parked VM is resumed by an unrelated HTTP request. */
export function progressControl(
  scope: Scope | undefined,
  { action, args }: { action: string; args: unknown[] },
  canYield = false,
) {
  if (!['progressStart', 'progressIncrement', 'progressEnd', 'progressTick'].includes(action))
    return false;
  if (!scope || scope.recorded || (action === 'progressTick' && !canYield))
    throw terminalHostError(new StorageError('この実行場面で進捗APIは未対応です。', 422));
  if (action === 'progressTick') return true;
  if (action === 'progressStart') {
    const max = args[1];
    if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > 2147483647)
      throw terminalHostError(
        new StorageError('進捗の最大値には正の整数を指定してください。', 422),
      );
    scope.progress = {
      functionId: scope.frame.functionId,
      frameId: scope.frame.frameId,
      text: String(args[0]).slice(0, 1000),
      max,
      value: 0,
    };
  } else if (action === 'progressEnd') scope.progress = undefined;
  else if (scope.progress && ++scope.progress.value >= scope.progress.max)
    scope.progress = undefined;
  return true;
}

/** Asyncify lanes can yield while the guest is otherwise doing CPU work.
 * Throttle per frame so a tight loop cannot hold a server turn open via I/O. */
export async function yieldActivityProgress(scope: Scope | undefined, tick = false) {
  if (!scope || (!scope.progress && !tick)) return;
  const now = performance.now();
  if (scope.lastYield !== undefined && now - scope.lastYield < 25) return;
  scope.lastYield = now;
  // Yield to host I/O, not to the clock that drives guest timer schedules.
  await setImmediate();
}

export function recordActivityLine(scope: Scope | undefined, action: string, args: unknown[]) {
  if (!scope || scope.recorded || (action !== 'status' && action !== 'log')) return;
  const text = String(args[0] ?? '').slice(0, 1000);
  const kind = action === 'status' ? 'status' : 'process';
  if (kind === 'status' && args[1] === true && scope.lines.at(-1)?.kind === 'status')
    scope.lines.pop();
  for (const line of text.split(/\r?\n/)) scope.lines.push({ kind, text: line });
  const overflow = scope.lines.length - 100;
  if (overflow > 0) {
    scope.lines.splice(0, overflow);
    scope.omitted += overflow;
  }
}
