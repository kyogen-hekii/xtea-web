import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_LIST_PAGE_SIZE, type AppPage, type ModelDocument } from '@xtea/model';
import { applicationList, orderApplicationRows } from './application-runtime';
import type { RuntimeQuery } from './application-query';
import { ListReadSnapshot } from './application-list-read-snapshot';
import { RuleExecution } from './application-rule-execution';
import { StorageError } from './errors';
import { closeDatabase, transaction } from './sqlite';

/** Standalone HTTP adapter for the same accepted-row cursor used by native lists.
 * Retains the real VM/connection, not a replayable list of prior rule inputs.
 * No SQL transaction/lock is held while the browser waits between requests. */
export class ListInvocation {
  private readonly rules: RuleExecution;
  private all?: AppPage;
  private lastInput?: RuntimeQuery;
  private displayed?: AppPage;
  private readSnapshot = new ListReadSnapshot();
  private closed = false;
  private closeFailure?: unknown;
  // Initial validation can fail before a SQL turn; an unstarted owner is not reusable.
  failed = true;
  constructor(
    private db: DatabaseSync,
    document: ModelDocument,
    private functionId: string,
  ) {
    this.rules = new RuleExecution(db, document, functionId);
  }
  query(input: RuntimeQuery): AppPage {
    const more = input.more === true;
    const readAll = input.readAll === true || input.readAll === 'true';
    if (this.displayed && isDeepStrictEqual(input, this.lastInput)) return this.displayed;
    if (input.more === false) {
      if (!this.all?.hasMore || Number(input.offset) !== this.all.readCount)
        throw new StorageError('続きの読取位置が変わりました。再検索してください。', 409);
      return this.displayed!;
    }
    if (this.all && ((!more && !readAll) || (!this.all.hasMore && readAll))) {
      const offset = readAll ? 0 : Number(input.offset ?? 0);
      if (this.all.hasMore && offset > 0 && offset >= this.all.records.length)
        throw new StorageError('未読のページです。次のページまたは全件読取を選んでください。', 409);
      return this.present(input, offset);
    }
    if (more && (!this.all?.hasMore || Number(input.offset) !== this.all.readCount))
      throw new StorageError('続きの読取位置が変わりました。再検索してください。', 409);
    if (!this.all && !readAll && Number(input.offset ?? 0) !== 0)
      throw new StorageError('読取状態がありません。最初から再検索してください。', 409);
    const previous = this.all;
    const cursor = previous?.readCount ?? 0;
    try {
      const all = transaction(
        this.db,
        () => {
          const next = applicationList(
            this.db,
            this.functionId,
            {
              ...input,
              offset: cursor,
              more: !!previous,
              pagedRead: true,
              readSnapshot: this.readSnapshot,
            },
            this.rules,
            true,
          );
          const records = orderApplicationRows(
            this.db,
            this.functionId,
            input,
            [...(previous?.records ?? []), ...next.records],
            true,
          );
          return {
            ...next,
            records,
            offset: 0,
            limit: DEFAULT_LIST_PAGE_SIZE,
            total: next.hasMore ? next.total : records.length,
            loadedCount: records.length,
            readCount: cursor + (next.readCount ?? 0),
          };
        },
        'DEFERRED',
      );
      this.all = all;
      this.failed = false;
      // A completed HTTP listing only needs its immutable presentation cache.
      // Do not keep a guest VM, key snapshot or Windows SQLite handle until expiry.
      if (!all.hasMore) this.close();
      const offset =
        previous && !readAll
          ? Math.min(
              previous.records.length,
              Math.max(
                0,
                Math.floor((all.records.length - 1) / DEFAULT_LIST_PAGE_SIZE) *
                  DEFAULT_LIST_PAGE_SIZE,
              ),
            )
          : 0;
      return this.present(input, offset);
    } catch (error) {
      // SQL can roll back a window; guest globals cannot. Never reuse/replay it.
      this.failed = true;
      throw error;
    }
  }
  private present(input: RuntimeQuery, offset: number) {
    this.lastInput = { ...input };
    return (this.displayed = {
      ...this.all!,
      offset,
      limit: DEFAULT_LIST_PAGE_SIZE,
      records: this.all!.records.slice(offset, offset + DEFAULT_LIST_PAGE_SIZE),
    });
  }
  close() {
    if (this.closed) {
      if (this.closeFailure) throw this.closeFailure;
      return;
    }
    this.closed = true;
    this.readSnapshot.clear();
    const errors: unknown[] = [];
    try {
      this.rules.close();
    } catch (error) {
      errors.push(error);
    }
    try {
      closeDatabase(this.db);
    } catch (error) {
      errors.push(error);
    }
    if (errors.length) {
      this.closeFailure = new AggregateError(errors, 'List reader disposal failed.');
      throw this.closeFailure;
    }
  }
}
