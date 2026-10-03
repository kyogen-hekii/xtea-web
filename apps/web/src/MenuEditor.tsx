import {
  definitionSearchKey,
  menuEntries,
  moveMenuEntry,
  safeMenuHelpUrl,
  type ModelMenu,
  type ModelDocument,
} from '@xtea/model';

export function MenuEditor({
  document,
  busy = false,
  onChange,
}: {
  document: ModelDocument;
  busy?: boolean;
  onChange: (document: ModelDocument) => void;
}) {
  const menus = document.menus;
  const replace = (menu: ModelMenu) => {
    if (busy) return;
    onChange({ ...document, menus: menus.map((item) => (item.id === menu.id ? menu : item)) });
  };
  return (
    <section className="menu-editor" aria-label="メニューの編集">
      <h3>メニューの編集</h3>
      <button
        className="button secondary small"
        disabled={busy}
        onClick={() => {
          if (busy) return;
          onChange({
            ...document,
            menus: [
              ...document.menus,
              {
                id: crypto.randomUUID(),
                name: 'メニュー ' + (document.menus.length + 1),
                functions: [],
              },
            ],
          });
        }}
      >
        メニューを追加
      </button>
      {menus.map((menu, index) => (
        <div className="menu-editor-card" key={`${menu.id}:${index}`} data-menu-id={menu.id}>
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
              onChange={(event) => replace({ ...menu, name: event.target.value })}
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
              onChange={(event) => replace({ ...menu, helpUrl: event.target.value })}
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
                  replace({
                    ...menu,
                    attributes: { ...menu.attributes, [key]: event.target.value },
                  })
                }
                placeholder="ID;ID"
              />
            </label>
          ))}
          {menu.helpUrl && !safeMenuHelpUrl(menu.helpUrl) && (
            <p className="menu-warning" role="alert">
              安全なhttp(s) URLではないため開けません。値は保持されます。
            </p>
          )}
          <ol className="menu-entry-list">
            {menuEntries(menu).map((entry, index) => {
              const fn = document.functions.find((item) => item.id === entry.functionId);
              return (
                <li key={index}>
                  <span>
                    {fn?.name ?? `${entry.functionId}（機能定義なし）`}{' '}
                    <code>{entry.functionId}</code>
                  </span>
                  <button
                    className="button subtle small"
                    aria-label={`${menu.name} ${index + 1} 上へ`}
                    disabled={busy || index === 0}
                    onClick={() => replace(moveMenuEntry(menu, index, -1))}
                  >
                    ↑
                  </button>
                  <button
                    className="button subtle small"
                    aria-label={`${menu.name} ${index + 1} 下へ`}
                    disabled={busy || index === menuEntries(menu).length - 1}
                    onClick={() => replace(moveMenuEntry(menu, index, 1))}
                  >
                    ↓
                  </button>
                </li>
              );
            })}
          </ol>
          <small className="muted">
            機能の登録は各機能の「メニューへの登録」で変更します。原本のオプション属性は保持されます。
          </small>
        </div>
      ))}
    </section>
  );
}
