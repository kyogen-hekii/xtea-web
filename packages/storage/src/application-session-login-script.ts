import type { DatabaseSync } from 'node:sqlite';
import type { ModelDocument } from '@xtea/model';
import type { NativeFunctionCloseEvent } from './application-execution';
import { loginScriptSources } from './application-rules';
import { RuleExecution, type LoginScriptStatus } from './application-rule-execution';

export type LoginScriptCommitOutcome<Receipt> =
  | { kind: 'committed'; receipt: Receipt }
  | { kind: 'conflict'; detail?: unknown }
  | { kind: 'failed'; detail?: unknown };

export type LoginScriptEndResult<Receipt> =
  | {
      kind: 'not-ended';
      outcome: Exclude<LoginScriptCommitOutcome<Receipt>, { kind: 'committed' }>;
    }
  | {
      kind: 'ended';
      receipt: Receipt;
      status: Exclude<LoginScriptStatus, 'ACT'>;
      diagnostic?: string;
    }
  | { kind: 'discarded'; receipt: Receipt };

type Lifecycle = 'active' | 'ending' | 'ended' | 'discarded';

export class SessionLoginScriptLifecycle {
  #status: LoginScriptStatus = 'ACT';
  #lifecycle: Lifecycle = 'active';
  #errorJudgment = false;
  #forcedClose = false;
  #ending?: Promise<LoginScriptEndResult<unknown>>;
  #endResult?: LoginScriptEndResult<unknown>;
  readonly #rules: RuleExecution;

  constructor(
    db: DatabaseSync,
    private readonly document: ModelDocument,
    independent?: Parameters<RuleExecution['bindIndependentOperators']>[0],
  ) {
    this.#rules = RuleExecution.forOwnerlessLogin(
      db,
      document,
      () => this.#status,
      () => this.#forcedClose,
    );
    if (independent) this.#rules.bindIndependentOperators(independent);
    try {
      this.#evaluate('LoginScript startup');
    } catch (error) {
      this.#rules.close();
      this.#lifecycle = 'discarded';
      throw error;
    }
  }

  get status() {
    return this.#status;
  }

  get hasErrorJudgment() {
    return this.#errorJudgment;
  }

  get lifecycle() {
    return this.#lifecycle;
  }

  /** Called from the native function-close boundary, never from a live Map write. */
  observeFunctionClose(event: NativeFunctionCloseEvent) {
    if ((this.#lifecycle === 'active' || this.#lifecycle === 'ending') && event.returnCode === '99')
      this.#errorJudgment = true;
  }

  explicitEnd<Receipt>(
    commit: () => LoginScriptCommitOutcome<Receipt> | Promise<LoginScriptCommitOutcome<Receipt>>,
  ): Promise<LoginScriptEndResult<Receipt>> {
    if (this.#endResult) return Promise.resolve(this.#endResult as LoginScriptEndResult<Receipt>);
    if (this.#ending) return this.#ending as Promise<LoginScriptEndResult<Receipt>>;
    if (this.#lifecycle !== 'active')
      return Promise.reject(new Error('LoginScript Session is no longer active.'));

    this.#lifecycle = 'ending';
    const ending = (async (): Promise<LoginScriptEndResult<Receipt>> => {
      let committed: LoginScriptCommitOutcome<Receipt>;
      try {
        committed = await commit();
      } catch (error) {
        if (this.#lifecycle === 'ending') this.#lifecycle = 'active';
        throw error;
      }
      if (committed.kind !== 'committed') {
        if (this.#lifecycle === 'ending') this.#lifecycle = 'active';
        return { kind: 'not-ended', outcome: committed };
      }
      if (this.#lifecycle === 'discarded') {
        const result: LoginScriptEndResult<Receipt> = {
          kind: 'discarded',
          receipt: committed.receipt,
        };
        this.#endResult = result as LoginScriptEndResult<unknown>;
        return result;
      }

      return this.#complete(committed.receipt);
    })();
    this.#ending = ending as Promise<LoginScriptEndResult<unknown>>;
    void ending
      .finally(() => {
        if (this.#lifecycle !== 'ending') this.#ending = undefined;
      })
      .catch(() => undefined);
    return ending;
  }

  /** Synchronous host lane: the coordinator has already committed and rebound the ending turn. */
  completeEnd<Receipt>(receipt: Receipt, trace?: (run: () => void) => void) {
    if (this.#lifecycle !== 'active') throw new Error('LoginScript Session is no longer active.');
    this.#lifecycle = 'ending';
    return this.#complete(receipt, trace);
  }

  /** No checkpoint or authority survives host-forced retirement. */
  forceClose(trace?: (run: () => void) => void) {
    if (this.#lifecycle !== 'active') return;
    this.#forcedClose = true;
    this.#lifecycle = 'ending';
    return this.#close(trace);
  }

  #complete<Receipt>(
    receipt: Receipt,
    trace?: (run: () => void) => void,
  ): Extract<LoginScriptEndResult<Receipt>, { kind: 'ended' }> {
    const result = { kind: 'ended' as const, receipt, ...this.#close(trace) };
    this.#endResult = result;
    return result;
  }

  #close(trace?: (run: () => void) => void) {
    this.#status = this.#forcedClose || this.#errorJudgment ? 'ERR' : 'END';
    let diagnostic: string | undefined;
    try {
      const evaluate = () =>
        this.#evaluate(this.#forcedClose ? 'LoginScript forced close' : 'LoginScript explicit end');
      if (trace) trace(evaluate);
      else evaluate();
    } catch (error) {
      diagnostic = error instanceof Error ? error.message : String(error);
    } finally {
      try {
        this.#rules.close();
      } catch (error) {
        const cleanup = error instanceof Error ? error.message : String(error);
        diagnostic = diagnostic ? diagnostic + '; ' + cleanup : cleanup;
      }
      this.#lifecycle = this.#forcedClose ? 'discarded' : 'ended';
    }
    return { status: this.#status, ...(diagnostic ? { diagnostic } : {}) };
  }

  discard() {
    if (this.#lifecycle === 'discarded' || this.#lifecycle === 'ended') return;
    this.#lifecycle = 'discarded';
    this.#rules.close();
  }

  #evaluate(label: string) {
    this.#rules.run(loginScriptSources(this.document), label);
  }
}
