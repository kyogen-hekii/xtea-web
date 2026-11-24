import { randomUUID } from 'node:crypto';
import { constants, DatabaseSync } from 'node:sqlite';
import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import type { ModelDocument } from '@xtea/model';
import { isTerminalHostError, terminalHostError } from './errors';
import { authorizeConnection } from './connection-authorization';
import {
  bindCredentialSqlPolicy,
  credentialSqlRules,
  withSqlPolicy,
} from './connection-sql-policy';
import { bindSqlNativeFunctions } from './sql-native-functions';
import { executeTableOperator, type OperatorRequest } from './application-table-operator';
import type { OwnerClose } from './application-owner-close';
import type {
  ApplicationTransactionCoordinator,
  TransactionOwner,
  TransactionScope,
} from './application-transaction-coordinator';
import type { WorkspaceEpoch } from './application-workspace-port';

export function primitiveGuestString(vm: QuickJSContext, value: QuickJSHandle): string {
  if (vm.typeof(value) !== 'string')
    throw terminalHostError(new Error('Webのスクリプト転送にはプリミティブ文字列が必要です。'));
  return vm.getString(value);
}

export function readGuestError(
  vm: QuickJSContext,
  reader: QuickJSHandle,
  error: QuickJSHandle,
): { name?: string; message?: string } {
  const result = vm.callFunction(reader, vm.undefined, error);
  if (result.error) {
    result.error.dispose();
    return {};
  }
  try {
    return JSON.parse(primitiveGuestString(vm, result.value));
  } finally {
    result.value.dispose();
  }
}

// Captured before authored code. Proxy membership does not trap, even for
// revoked proxies. Error extraction reads own data descriptors only.
export const guestExtractionBootstrap = `
  const [__nativeStringify,__nativeParse,__isGuestProxy,__readGuestError,__jsonUnchanged] = (()=>{
    const global=globalThis, originalJSON=global.JSON, {stringify,parse}=originalJSON, own=Object.getOwnPropertyDescriptor;
    const proto=Object.getPrototypeOf, define=Object.defineProperty, hasOwn=Object.hasOwn;
    const data=(object,key)=>{const d=own(object,key);return d && hasOwn(d,'value') ? d.value : undefined;};
    const nativeProxy=Proxy, revocable=Proxy.revocable, tracked=new WeakSet();
    const add=WeakSet.prototype.add.bind(tracked), has=WeakSet.prototype.has.bind(tracked);
    const errorTypes=[Error.prototype,InternalError.prototype,SyntaxError.prototype,TypeError.prototype,RangeError.prototype,ReferenceError.prototype,EvalError.prototype,URIError.prototype];
    function trackedProxy(target,handler) {
      if (!new.target) throw new TypeError('Proxy requires new');
      const value=new nativeProxy(target,handler);add(value);return value;
    }
    // Match the native constructor: no exposed original constructor or prototype.
    const wrapped=trackedProxy.bind(undefined);
    define(wrapped,'name',{value:'Proxy',configurable:true});
    define(wrapped,'revocable',{value:(target,handler)=>{
      const pair=revocable(target,handler);add(pair.proxy);return pair;
    },writable:true,configurable:true});
    define(globalThis,'Proxy',{value:wrapped,writable:true,configurable:true});
    const readError=error=>{
      if(typeof error==='string') return stringify({__proto__:null,message:error});
      if(!error || typeof error!=='object' || has(error)) return '{}';
      const message=data(error,'message');
      let name=data(error,'name');
      const parent=proto(error);
      for(let i=0;i<errorTypes.length;i++) if(parent===errorTypes[i]) {name ??= data(parent,'name');break;}
      return stringify({__proto__:null,name:typeof name==='string'?name:undefined,message:typeof message==='string'?message:undefined});
    };
    const apply=Reflect.apply;
    return [(value,replacer)=>apply(stringify,undefined,[value,replacer]),(text,reviver)=>apply(parse,undefined,[text,reviver]),has,readError,
      (approved=stringify)=>data(global,'JSON')===originalJSON && data(originalJSON,'stringify')===approved];
  })();
`;

type ProjectionCoordinator = Pick<
  ApplicationTransactionCoordinator<DatabaseSync>,
  'session' | 'activeEpoch' | 'openScope' | 'finishScope' | 'manual' | 'trial' | 'failOwner'
>;
type ProjectionSegment = { scratch?: DatabaseSync };

/** 4b host-only registration. A logical scope may outlive a wait/checkpoint;
 * each synchronous guest segment owns only its disposable SQL image. No
 * authored code runs while borrowing the manual connection to copy its pages. */
export class RegisteredOfferProjection {
  #epoch?: WorkspaceEpoch;
  #scope: TransactionScope;
  #segment?: ProjectionSegment;
  #failure?: Error;
  #closed = false;

  constructor(
    private readonly tx: ProjectionCoordinator,
    private readonly owner: TransactionOwner,
    private readonly document: ModelDocument,
  ) {
    if (document.id !== tx.session.definitionId)
      throw terminalHostError(new Error('Projection document does not match the workspace.'));
    const opened = tx.openScope(owner, (_view, epoch) => {
      const quiesce = () => {
        if (this.#failure) throw this.#failure;
        if (this.#segment)
          throw (this.#failure ??= terminalHostError(
            new Error('Active serialization cannot suspend or checkpoint.'),
          ));
      };
      const finish = () => {
        quiesce();
        this.#closed = true;
        this.#epoch = undefined;
      };
      return {
        activate: () => {
          this.#epoch = epoch;
        },
        quiesce,
        finish,
        abort: finish,
      };
    });
    if (opened.kind !== 'opened') throw this.#scopeFailure(opened);
    this.#scope = opened.scope;
  }

  get serializing() {
    return this.#segment !== undefined;
  }

  get failure() {
    return this.#failure;
  }

  /** A private VM is bound to the same receiver and initial view, never to
   * a connection lookup by owner kind, function ID, or guest flags. */
  assertReceiver(receiver: OwnerClose | undefined, initialView?: DatabaseSync) {
    const binding = receiver?.transaction;
    const coordinator: object = this.tx;
    if (!binding || binding.coordinator !== coordinator || binding.owner !== this.owner)
      throw terminalHostError(new Error('Projection has a foreign owner binding.'));
    if (initialView && this.#manual((view) => view !== initialView))
      throw terminalHostError(new Error('Projection has a foreign initial view.'));
  }

  authorize() {
    this.#manual(() => {});
  }

  run<T>(work: () => T): T {
    this.authorize();
    const outer = !this.#segment;
    const segment = (this.#segment ??= {});
    let outcome: { result: T } | { error: unknown };
    try {
      const result = work();
      if (result instanceof Promise)
        throw terminalHostError(new Error('Asynchronous offer projection.'));
      this.#assertTurn();
      outcome = { result };
    } catch (error) {
      if (isTerminalHostError(error)) this.poison(error);
      outcome = { error };
    } finally {
      if (outer) {
        this.#segment = undefined;
        try {
          segment.scratch?.close();
        } catch (error) {
          this.poison(error);
        }
      }
    }
    if (this.#failure) throw this.#failure;
    if ('error' in outcome) throw outcome.error;
    return outcome.result;
  }

  /** This is the only private SQL dispatch from a getter. Legacy replay and
   * other guest bridges have no path to this or to the manual write lane. */
  table(input: OperatorRequest, functionId: string) {
    const segment = this.#segment;
    if (!segment) throw this.poison(new Error('Projection SQL outside serialization.'));
    this.authorize();
    try {
      const db = (segment.scratch ??= this.#scratch());
      const result = withSqlPolicy(
        db,
        (code) =>
          code === constants.SQLITE_ATTACH || code === constants.SQLITE_DETACH
            ? constants.SQLITE_DENY
            : constants.SQLITE_OK,
        () => executeTableOperator(db, this.document, input, functionId),
      );
      if (!db.isTransaction) throw new Error('Projection lost its scratch transaction.');
      // Node's sqlite3_serialize() on a deserialized memory DB reads its backing
      // buffer, not the unflushed pager. Refresh only that private buffer so the
      // next bounded SELECT sees this getter's DML. This connection has no file,
      // journal, workspace use-right or receipt, and is always destroyed at exit.
      if (
        typeof result === 'number' &&
        result > 0 &&
        ['insert', 'update', 'delete'].includes(input.operation.toLowerCase())
      )
        db.exec('COMMIT; BEGIN');
      return result;
    } catch (error) {
      // Ordinary constraint rejection already returns a count. Fail closed on
      // escaping SQL/adapter errors as well, including isolated read transport
      // errors that don't retain the original SQLite error code.
      throw this.poison(error);
    }
  }

  /** Remember the original host fault even if a getter catches and replaces it. */
  poison(cause: unknown) {
    if (this.#failure) return this.#failure;
    const error = (this.#failure = terminalHostError(cause));
    // Do not settle through an expired, parked, or foreign use-right. If the
    // scope can resume, quiesce still fences a subsequent checkpoint.
    if (!this.#closed && this.#epoch && this.#epoch === this.tx.activeEpoch(this.owner))
      this.tx.failOwner(this.owner, { kind: 'failed', cause: error });
    return error;
  }

  close() {
    if (this.#closed || this.#failure || !this.tx.activeEpoch(this.owner)) return;
    this.#assertTurn();
    const result = this.tx.finishScope(this.owner, this.#scope);
    if (result.kind !== 'closed') throw this.#scopeFailure(result);
  }

  #scopeFailure(result: { kind: string; fault?: { kind: string; cause?: unknown } }) {
    return (this.#failure ??= terminalHostError(
      result.fault?.cause ?? new Error('Projection scope: ' + result.kind),
    ));
  }

  #assertTurn() {
    if (this.#failure) throw this.#failure;
    if (this.#closed) throw terminalHostError(new Error('Projection scope is closed.'));
    if (!this.#epoch || this.#epoch !== this.tx.activeEpoch(this.owner))
      throw this.poison(new Error('Projection has no active owner use-right.'));
  }

  #manual<T>(work: (view: DatabaseSync) => T): T {
    this.#assertTurn();
    try {
      return this.tx.manual(this.owner, (view) => {
        if (!view.isOpen || !view.isTransaction)
          throw new Error('Projection lost its manual transaction.');
        authorizeConnection(view);
        return work(view);
      });
    } catch (error) {
      throw this.poison(error);
    }
  }

  #scratch() {
    const credentials = this.#manual(credentialSqlRules);
    // Ask the port for the authoritative pending image, independent of how it
    // stores the manual view. Only detached bytes leave this host callback;
    // neither a view nor a guest callback crosses the port's trial boundary.
    const snapshot = this.tx.trial(this.owner, (view) => {
      const pragma = (name: string) => Number(view.prepare('PRAGMA main.' + name).get()![name]);
      const size = pragma('page_count') * pragma('page_size');
      if (size > 128_000_000) throw new Error('Projection DB snapshot exceeds its resource limit.');
      // Node 24.19 exposes serialize/deserialize before the matching TS types.
      const image = Buffer.from((view as DatabaseSync & { serialize(): Uint8Array }).serialize());
      if (
        image.length !== size ||
        image.subarray(0, 16).toString('binary') !== 'SQLite format 3\u0000'
      )
        throw new Error('Invalid projection DB snapshot.');
      // The private image is self-contained; only its header leaves WAL mode.
      if (image[18] === 2 && image[19] === 2) image[18] = image[19] = 1;
      return image;
    });
    if (snapshot.kind !== 'probed') throw this.#scopeFailure(snapshot);
    const db = new DatabaseSync(':memory:') as DatabaseSync & {
      deserialize(image: Uint8Array): void;
    };
    try {
      db.deserialize(snapshot.result);
      bindSqlNativeFunctions(db);
      if (credentials.length) {
        bindCredentialSqlPolicy(db, this.document, true);
        if (JSON.stringify(credentials) !== JSON.stringify(credentialSqlRules(db)))
          throw new Error('Projection credential policy does not match the manual view.');
      }
      db.exec('BEGIN');
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }
}

const projections = new WeakSet<DatabaseSync>();

export function isOfferProjection(db: DatabaseSync) {
  return projections.has(db);
}

/** Web-only serialization has no native rule-body counterpart. Its calculated
 * fields and VM state survive, but its SQL and audit/version writes do not. */
export function projectOffer<T>(db: DatabaseSync, project: () => T): T {
  if (isOfferProjection(db)) return project();
  const name = 'xtea_offer_' + randomUUID().replaceAll('-', '');
  db.exec('SAVEPOINT ' + name);
  projections.add(db);
  let refusal: Error | undefined;
  try {
    return project();
  } catch (error) {
    if (isTerminalHostError(error)) refusal = error;
    throw error;
  } finally {
    finishProjection(db, name, refusal);
  }
}

function finishProjection(db: DatabaseSync, name: string, refusal?: Error) {
  try {
    db.exec('ROLLBACK TO ' + name + '; RELEASE ' + name);
  } catch (error) {
    throw refusal ?? terminalHostError(error);
  } finally {
    projections.delete(db);
  }
}

/** Autonomous writes cannot be undone by rolling back the offer savepoint. */
export function assertOfferAllowsIndependentWrite(db: DatabaseSync, operation?: string) {
  if (isOfferProjection(db))
    throw terminalHostError(
      new Error(
        operation
          ? `Webの画面表示中は独立した入出力を実行できません: ${operation}`
          : 'Webの画面表示中は採番・システム変数などの独立した更新を実行できません。',
      ),
    );
}
