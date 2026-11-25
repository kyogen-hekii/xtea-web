import type { DatabaseSync } from 'node:sqlite';
import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import type { ModelFunction } from '@xtea/model';
import type {
  ApplicationTransactionCoordinator,
  TransactionOwner,
} from './application-transaction-coordinator';
import { authorizeConnection } from './connection-authorization';
import { isOfferProjection } from './application-offer-projection';
import { isTerminalHostError, terminalHostError } from './errors';

const applySignal = Symbol('apply owner-close signal');

type OwnerCloseTransaction = Readonly<{
  coordinator: Pick<ApplicationTransactionCoordinator<unknown>, 'rewind' | 'failOwner'>;
  owner: TransactionOwner;
}>;

export type OwnerCloseSignal =
  | Readonly<{ origin: 'setter' }>
  | Readonly<{ origin: 'sublist-error' }>
  | Readonly<{ origin: 'operator-constructor'; diagnostic: string }>
  | Readonly<{ origin: 'native-catch' | 'evaluator-field'; error: Error }>;

/** One handle per actual receiver/lifetime, not a lookup by function ID or call depth.
 * Later stages supply the owner's source-specific transition and transaction binding.
 * Requested close is not the live Map code, native flow flag, or evidence of rewind. */
export class OwnerClose {
  #lastSignal?: OwnerCloseSignal;
  readonly kind: ModelFunction['type'] | 'XF110_SubList';
  readonly transaction?: OwnerCloseTransaction;

  constructor(
    kind: OwnerClose['kind'],
    private readonly transition: (signal: OwnerCloseSignal) => void,
    transaction?: OwnerCloseTransaction,
  ) {
    this.kind = kind;
    this.transaction = transaction && Object.freeze({ ...transaction });
  }

  get lastSignal() {
    return this.#lastSignal;
  }

  /** Dispatch only through the guarded bridge. This does not run an owner tail. */
  [applySignal](signal: OwnerCloseSignal) {
    this.transition(signal);
    this.#lastSignal = signal;
  }
}

/** Presence is the host's private VM construction policy. No project, HTTP or guest
 * option selects it. An absent receiver in a private VM is a refusal, not legacy. */
export type OwnerCloseReceivers = Readonly<{ main?: OwnerClose; sublist?: OwnerClose }>;

export type OwnerCloseRoute = Readonly<{
  receiver: () => OwnerClose | undefined;
  serialization?: () => boolean;
  guard: (signal: OwnerCloseSignal) => void;
  failure?: () => Error | undefined;
  rememberFailure: (error: Error) => void;
}> &
  (
    | Readonly<{ db: DatabaseSync; withConnection?: never }>
    | Readonly<{ db?: never; withConnection: (check: (db: DatabaseSync) => void) => void }>
  );

/** Synchronous even inside an Asyncify rule. The only guest input is a primitive
 * receiver check produced by the captured adapter, never a handle, origin or Map. */
export class OwnerCloseBridge {
  #writeReturnCode?: QuickJSHandle;
  #failure?: Error;
  #disposed = false;

  constructor(
    private readonly vm: QuickJSContext,
    private readonly options: OwnerCloseRoute,
  ) {}

  createFunction(owner: OwnerClose | undefined, name = '__ownerClose') {
    // Bind the setter to the receiver at construction. Active-owner lookup can
    // revoke its use across a phase change, never redirect a retained alias.
    return this.vm.newFunction(name, (correctReceiver) => {
      this.#dispatch(owner, { origin: 'setter' }, this.vm.eq(correctReceiver, this.vm.true));
    });
  }

  /** Capture the adapter closure before authored code, not a guest-supplied function. */
  bindMapWriter(writer: QuickJSHandle) {
    this.#writeReturnCode = writer;
  }

  signal(owner: OwnerClose, signal: Exclude<OwnerCloseSignal, { origin: 'setter' }>) {
    this.#dispatch(owner, signal, true);
  }

  #dispatch(expected: OwnerClose | undefined, signal: OwnerCloseSignal, correctReceiver: boolean) {
    const previous = this.#failure ?? this.options.failure?.();
    if (previous) throw previous;
    try {
      if (this.#disposed) throw new Error('Owner close: expired VM binding.');
      if ('error' in signal && isTerminalHostError(signal.error)) throw signal.error;
      const live = this.options.receiver();
      if (!live || !expected) throw new Error('Owner close: no active owner.');
      if (!correctReceiver || live !== expected)
        throw new Error('Owner close: incorrect receiver.');
      const check = (db: DatabaseSync) => {
        if (this.options.serialization?.() || isOfferProjection(db))
          throw new Error('Owner close is not allowed during serialization.');
        this.options.guard(signal);
        authorizeConnection(db);
      };
      // Borrowed owners check the current view, not the connection from bootstrap.
      // Release the synchronous check before the transition asks for a rewind.
      if (this.options.withConnection) this.options.withConnection(check);
      else check(this.options.db);
      // The SubList uses its own flow/reply instead of writing main RETURN_CODE.
      if (live.kind !== 'XF110_SubList') {
        const writer = this.#writeReturnCode;
        if (!writer) throw new Error('Owner close: unbound Map writer.');
        const result = this.vm.callFunction(writer, this.vm.undefined);
        if (result.error) {
          result.error.dispose(); // never dump/format a guest error at this boundary
          throw new Error('Owner close: registered return Map update refused.');
        }
        using updated = result.value;
        if (!this.vm.eq(updated, this.vm.true))
          throw new Error('Owner close: registered return Map update refused.');
      }
      live[applySignal](signal);
    } catch (cause) {
      const error = (this.#failure ??= this.options.failure?.() ?? terminalHostError(cause));
      this.options.rememberFailure(error);
      throw error;
    }
  }

  dispose() {
    this.#disposed = true;
    this.#writeReturnCode?.dispose();
    this.#writeReturnCode = undefined;
  }
}
