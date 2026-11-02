import {
  definitionSearchKey,
  editableMenuEntries,
  menuCallHierarchy,
  menuEntries,
  menuHelpReferenceNotice,
  menuOptionEligibility,
  moveMenuEntry,
  safeMenuHelpUrl,
  withMenuEntries,
  type ModelMenu,
  type ModelDocument,
  type MenuCall,
} from '@xtea/model';

function CallTree({ call, onNavigate }: { call: MenuCall; onNavigate: (id: string) => void }) {
  return (
    <li>
      {call.missing ? (
        <span role="alert">{call.functionId || '（空）'}（機能定義なし）</span>
      ) : (
        <button className="button subtle small" onClick={() => onNavigate(call.functionId)}>
          {call.name} ({call.functionId})
        </button>
      )}
      <small>
        {' '}
        {call.via}
        {call.cycle ? '（循環・ここで停止）' : ''}
      </small>
      {call.children.length > 0 && (
        <ul>
          {call.children.map((child, i) => (
            <CallTree key={i} call={child} onNavigate={onNavigate} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function MenuEditor({
  document,
  busy = false,
  onChange,
  onNavigate,
}: {
  document: ModelDocument;
  busy?: boolean;
  onChange: (document: ModelDocument) => void;
  onNavigate?: (functionId: string) => void;
}) {
  const menus = document.menus;
  const replace = (position: number, menu: ModelMenu) => {
    if (busy) return;
    onChange({ ...document, menus: menus.map((item, i) => (i === position ? menu : item)) });
  };
  const uniqueId = () => {
    let n = 1;
    while (menus.some((menu) => menu.id === `MENU_${n}`)) n++;
    return `MENU_${n}`;
  };
  return (
    <section className="menu-editor" aria-label="メニューの編集">
      <h3>メニューの編集</h3>
      <label>
        <input
          type="checkbox"
          aria-label="SKIP_PRELOAD（Web定義の事前準備を省略）"
          checked={document.attributes.WebSkipPreload === 'T'}
          disabled={busy}
          onChange={(event) => {
            if (!busy)
              onChange({
                ...document,
                attributes: {
                  ...document.attributes,
                  WebSkipPreload: event.target.checked ? 'T' : 'F',
                },
              });
          }}
        />
        SKIP_PRELOAD（Web定義の事前準備を省略）
      </label>
      <p className="muted">
        適用した文書のうち、利用者に許可されたメニューから機能定義を準備します。所有者は全メニューが対象です。業務スクリプト・データ更新は実行しません。利用可能メニューは所有者が利用者管理で設定します。
      </p>
      <button
        className="button secondary small"
        disabled={busy}
        onClick={() => {
          if (!busy)
            onChange({
              ...document,
              menus: [
                ...menus,
                {
                  id: uniqueId(),
                  name: `メニュー ${menus.length + 1}`,
                  functions: [],
                  options: [],
                },
              ],
            });
        }}
      >
        メニューを追加
      </button>
      {menus.map((menu, position) => {
        const entries = menuEntries(menu);
        const duplicate = menus.filter((item) => item.id === menu.id).length > 1;
        const changeEntry = (
          index: number,
          change: (entry: (typeof entries)[number]) => (typeof entries)[number],
        ) => {
          const options = editableMenuEntries(menu);
          options[index] = change(options[index]!);
          replace(position, withMenuEntries(menu, options));
        };
        return (
          <div
            className="menu-editor-card"
            key={menu.sourceNodeId ?? `web:${position}`}
            data-menu-id={menu.id}
          >
            <label>
              メニュー ID{' '}
              <input
                aria-label={`${menu.id} メニューID`}
                value={menu.id}
                disabled={busy}
                onChange={(event) => replace(position, { ...menu, id: event.target.value })}
              />
            </label>
            {!menu.id && <p role="alert">メニュー ID が空です。ID を指定してください。</p>}
            {duplicate && (
              <p role="alert">メニュー ID が重複しています。別の ID に変更してください。</p>
            )}
            <label>
              メニュー名{' '}
              <input
                aria-label={`${menu.id} メニュー名`}
                data-menu-name
                data-definition-search-key={definitionSearchKey(
                  { kind: 'menu', id: menu.id },
                  'name',
                )}
                value={menu.name}
                disabled={busy}
                onChange={(event) => replace(position, { ...menu, name: event.target.value })}
              />
            </label>
            <label>
              オンライン業務マニュアル URL{' '}
              <input
                aria-label={`${menu.id} ヘルプURL`}
                data-definition-search-key={definitionSearchKey(
                  { kind: 'menu', id: menu.id },
                  'helpUrl',
                )}
                value={menu.helpUrl ?? ''}
                disabled={busy}
                onChange={(event) => replace(position, { ...menu, helpUrl: event.target.value })}
                placeholder="https://example.org/manual"
              />
            </label>
            {(['FunctionsToBeLoaded', 'CrossCheckersToBeLoaded'] as const).map((key) => (
              <label key={key}>
                {key === 'FunctionsToBeLoaded' ? '先読みする機能 ID' : '先読みする照合テーブル ID'}
                <input
                  aria-label={`${menu.id} ${key}`}
                  data-menu-attribute={key}
                  value={menu.attributes?.[key] ?? ''}
                  disabled={busy}
                  onChange={(event) =>
                    replace(position, {
                      ...menu,
                      attributes: { ...menu.attributes, [key]: event.target.value },
                    })
                  }
                  placeholder="ID;ID"
                />
                {(menu.attributes?.[key] ?? '')
                  .split(';')
                  .map((id) => id.trim())
                  .filter(Boolean)
                  .map(
                    (id, i) =>
                      !(key === 'FunctionsToBeLoaded' ? document.functions : document.tables).some(
                        (item) => item.id === id,
                      ) && (
                        <small role="alert" key={i}>
                          参照先がありません: {id}
                        </small>
                      ),
                  )}
              </label>
            ))}
            {menu.helpUrl && !safeMenuHelpUrl(menu.helpUrl) && (
              <p className="menu-warning" role="alert">
                {menuHelpReferenceNotice}
              </p>
            )}
            <button
              className="button subtle small"
              disabled={busy}
              onClick={() => {
                if (!busy) onChange({ ...document, menus: menus.filter((_, i) => i !== position) });
              }}
            >
              このメニューを削除
            </button>
            <h4>メニューオプション</h4>
            <button
              className="button secondary small"
              disabled={busy}
              onClick={() => {
                const options = editableMenuEntries(menu);
                const slots = options
                  .map((entry) => Number(entry.index))
                  .filter(Number.isSafeInteger);
                const index = String(slots.length ? Math.max(...slots) + 1 : 0);
                replace(
                  position,
                  withMenuEntries(menu, [
                    ...options,
                    { identity: crypto.randomUUID(), functionId: '', index },
                  ]),
                );
              }}
            >
              オプションを追加
            </button>
            <ol className="menu-entry-list">
              {entries.map((entry, index) => {
                const matches = document.functions.filter((item) => item.id === entry.functionId);
                const fn = matches.length === 1 ? matches[0] : undefined;
                return (
                  <li key={entry.sourceNodeId ?? entry.identity ?? `legacy:${index}`}>
                    <label>
                      Index{' '}
                      <input
                        aria-label={`${menu.id} オプション ${index + 1} Index`}
                        value={entry.index ?? ''}
                        disabled={busy}
                        onChange={(event) =>
                          changeEntry(index, (item) => ({ ...item, index: event.target.value }))
                        }
                      />
                    </label>
                    {menu.options &&
                      (entry.index === undefined ||
                        !/^\d+$/.test(entry.index) ||
                        Number(entry.index) > 18) && (
                        <small role="alert">
                          Driver の Index は 0〜18 の整数スロットです。元の値を保持します。
                        </small>
                      )}
                    {entries.filter((item) => item.index === entry.index).length > 1 &&
                      entry.index !== undefined && (
                        <small role="alert">Index が重複しています</small>
                      )}
                    <label>
                      機能 ID{' '}
                      <input
                        aria-label={`${menu.id} オプション ${index + 1} 機能 ID`}
                        value={entry.functionId}
                        disabled={busy}
                        onChange={(event) =>
                          changeEntry(index, (item) => ({
                            ...item,
                            functionId: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <label>
                      オプション記述{' '}
                      <input
                        aria-label={`${menu.id} オプション ${index + 1} 記述`}
                        value={entry.optionName ?? ''}
                        disabled={busy}
                        placeholder={fn?.name ?? '機能名'}
                        onChange={(event) =>
                          changeEntry(index, (item) => ({
                            ...item,
                            optionName: event.target.value,
                          }))
                        }
                      />
                    </label>
                    {!fn && (
                      <small role="alert">{entry.functionId || '（空）'}（機能定義なし）</small>
                    )}
                    {fn && menuOptionEligibility(fn.type) && (
                      <small role="alert">{menuOptionEligibility(fn.type)}</small>
                    )}
                    <button
                      className="button subtle small"
                      aria-label={`${menu.name} ${index + 1} 上へ`}
                      disabled={busy || index === 0}
                      onClick={() => replace(position, moveMenuEntry(menu, index, -1))}
                    >
                      ↑
                    </button>
                    <button
                      className="button subtle small"
                      aria-label={`${menu.name} ${index + 1} 下へ`}
                      disabled={busy || index === entries.length - 1}
                      onClick={() => replace(position, moveMenuEntry(menu, index, 1))}
                    >
                      ↓
                    </button>
                    <button
                      className="button subtle small"
                      aria-label={`${menu.name} ${index + 1} 削除`}
                      disabled={busy}
                      onClick={() =>
                        replace(
                          position,
                          withMenuEntries(
                            menu,
                            editableMenuEntries(menu).filter((_, i) => i !== index),
                          ),
                        )
                      }
                    >
                      削除
                    </button>
                    <details>
                      <summary>メニューツリー</summary>
                      <ul>
                        <CallTree
                          call={menuCallHierarchy(document, entry.functionId)}
                          onNavigate={(id) => onNavigate?.(id)}
                        />
                      </ul>
                    </details>
                  </li>
                );
              })}
            </ol>
          </div>
        );
      })}
    </section>
  );
}
