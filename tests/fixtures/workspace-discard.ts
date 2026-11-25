import { randomUUID } from 'node:crypto';
import type { ExecutionState } from '@xtea/model';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { ProjectStore } from '@xtea/storage';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { workspaceSessionEndFixture } from './workspace-session-end';

export function workspaceDiscardFixture() {
  const f = workspaceSessionEndFixture('W7');
  const insert = (factory: string, offset: number, note: string) => `
    var op=${factory}.createTableOperator('Insert','${f.table.id}');
    op.setValueOf('ID',base+${offset});op.setValueOf('COUNT',1);op.setValueOf('NOTE','${note}');
    if(op.execute()!==1) throw Error('missing ${note}');`;
  f.root.scripts[0]!.text = `
    var base=Number(instance.parmMap.get('BASE'));
    var mode=String(instance.parmMap.get('MODE'));
    if(mode==='seed') {
      ${insert('instance', 1, 'P')}
      instance.commit();
      ${insert('session', 2, 'S')}
    }
    ${insert('instance', 3, 'A')}
    ${insert('instance', 4, 'B')}
    session.setAttribute('w7-base',String(base));
  `;
  // The switched XF110 offers a supported retained reply; arbitrary XF000
  // InputDialog is not part of the borrowed bridge.
  f.list.scripts[0]!.text = `instance.callFunction('${f.child.id}');`;
  f.child.scripts[0]!.text = `
    instance.returnMap.put('RETURN_CODE','00');
    instance.returnMap.put('W7_BASE',String(session.getAttribute('w7-base')));
  `;
  return f;
}

type Fixture = ReturnType<typeof workspaceDiscardFixture>;
export function workspaceImage(db: DatabaseSync, f: Fixture, receipts = false) {
  const table = quoteIdentifier(physicalTable(db, f.document.id, f.table.id));
  return {
    rows: db.prepare(`SELECT ID, NOTE FROM ${table} ORDER BY ID`).all(),
    audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
    ...(receipts
      ? { receipts: db.prepare('SELECT * FROM xtea_workspace_receipts ORDER BY rowid').all() }
      : {}),
  };
}

export function durableWorkspaceImage(root: string, project: string, f: Fixture) {
  using db = new DatabaseSync(join(root, project, 'data.sqlite3'), { readOnly: true });
  return workspaceImage(db, f, true);
}

export function executionClient(
  url: string,
  auth: { cookie: string; lifetime?: string },
  request: (url: string, init: RequestInit) => Response | Promise<Response>,
) {
  let runtimeCookie = '';
  const origin = new URL(url).origin;
  const call = async (
    path: string,
    method = 'GET',
    input: unknown = {},
    extra: Record<string, string> = {},
  ) => {
    const r = await request(url + path, {
      method,
      headers: {
        origin,
        cookie: auth.cookie + (runtimeCookie ? '; ' + runtimeCookie : ''),
        ...(auth.lifetime ? { 'x-xtea-runtime-lifetime': auth.lifetime } : {}),
        'content-type': 'application/json',
        ...extra,
      },
      ...(!['GET', 'HEAD'].includes(method) ? { body: JSON.stringify(input) } : {}),
    });
    const cookie = r.headers.get('set-cookie')?.split(';')[0];
    if (cookie?.startsWith('xtea-runtime=')) runtimeCookie = cookie;
    return r;
  };
  const start = async (fn: string, parameters = {}) => {
    const r = await call('/' + fn + '/start', 'POST', {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters,
    });
    if (r.status !== 200) throw Error(`start ${fn}: ${r.status} ${await r.text()}`);
    return (await r.json()) as ExecutionState;
  };
  return {
    call,
    start,
    reply: (state: ExecutionState) =>
      call('/runs/' + state.id + '/reply', 'POST', {
        stepId: state.pending!.stepId,
        cancel: true,
        values: {},
      }),
  };
}

export function sessionFor(store: ProjectStore, project: string, authKey: string) {
  // White-box observation only: the Session must have been admitted via HTTP.
  const sessions = Reflect.get(store, 'sessions') as Map<
    string,
    {
      id: string;
      attributes: Record<string, string>;
    }
  >;
  const session = [...sessions].find(
    ([key]) => key.startsWith(`xtea-auth:${authKey}:`) && key.endsWith(':' + project),
  )?.[1];
  if (!session) throw Error('No admitted Session');
  const registration = store.sessionWorkspaces.lookup(session.id);
  if (!registration) throw Error('No registered real workspace');
  return { session, ...registration };
}

export function pendingWorkspaceImage(owner: ReturnType<typeof sessionFor>, f: Fixture) {
  const { coordinator } = owner;
  const borrow = coordinator.borrow(randomUUID());
  if (borrow.kind !== 'owned') throw Error(`snapshot borrow: ${borrow.kind}`);
  try {
    return coordinator.manual(borrow.owner, (db) => workspaceImage(db, f));
  } finally {
    coordinator.retire(borrow.owner);
  }
}
