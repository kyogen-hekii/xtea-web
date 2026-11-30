import { createHash } from 'node:crypto';
import {
  ASSET_MAX_BYTES,
  canvasDefaults,
  canvasSize,
  canvasStyles,
  canvasText,
  ioColors,
  isIOColor,
  isNativeXmlText,
  ioDescription,
  ioImageKeys,
  maxCanvasStyles,
  maxCanvasText,
  parseIOStyle,
  decodeLegacyEol,
  type IOCanvas,
  nativeDefinitionsOf,
  procedureAssociations,
  procedureIOName,
  protocolOf,
  type ModelDocument,
  type ModelFunction,
  type ProcedureIO,
} from '@xtea/model';
import { modelerIOImage, StorageError, type ProjectStore } from '@xtea/storage';
import { readProjectResource } from './project-resource';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const escape = (text = '') =>
  text.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
  );
const paragraph = (value?: string) => (value ? `<p>${escape(decodeLegacyEol(value))}</p>` : '');
const pathFor = (digest: string) => `manuals/${digest}/index.html`;
const raster = new Set(['image/png', 'image/gif', 'image/jpeg', 'image/webp']);
const pageStart = '<!doctype html><html lang="ja"><meta charset="utf-8">';
const offlinePolicy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">`;

/** Modeler canvases use styled fixed-column text, not captured browser controls.
 * Use the same palette, geometry and UTF-16 ranges as the form/report editor. */
function renderCanvas(document: ModelDocument, entry: IOCanvas) {
  const defaults = canvasDefaults(entry.kind);
  const size = canvasSize(entry.attributes.Size || defaults.Size);
  const background = entry.attributes.Background || defaults.Background;
  const font = entry.attributes.FontSize ? Number(entry.attributes.FontSize) : 13;
  const text = canvasText(entry);
  const lines = text.split('\n');
  const styles = canvasStyles(document, entry.id);
  // Without a faithful rendering of retained values, publishing a simplified
  // screenshot would hide source information. Leave the previous manual intact.
  const refuse = () =>
    new StorageError(
      `画面「${procedureIOName(entry)}」のサイズ・文字・書式に未対応の値があります。公開していません。`,
      422,
    );
  if (
    !size ||
    !isIOColor(background) ||
    !/^[0-9]{1,2}$/.test(entry.attributes.FontSize || '13') ||
    font < 8 ||
    font > 48 ||
    /[\r\t]/.test(text) ||
    text.length > maxCanvasText ||
    !isNativeXmlText(text) ||
    lines.length > 300 ||
    styles.length > maxCanvasStyles
  )
    throw refuse();
  const formats = styles.map((style) => {
    const format = parseIOStyle(style.attributes.Value ?? '', text.length);
    if (
      !format ||
      [format.start, format.end].some((offset) => /[\uDC00-\uDFFF]/.test(text[offset] ?? ''))
    )
      throw refuse();
    return format;
  });
  const cols = Math.max(size[0], ...lines.map((line) => [...line].length));
  if (cols > 400) throw refuse();
  const rowHeight = Math.ceil(font * 1.35),
    cellWidth = Math.ceil(font * 0.62);
  const width = cols * cellWidth + 16,
    height = Math.max(size[1], lines.length) * rowHeight + 16;
  const normal = ['BLACK', 'BLUE', 'GRAY'].includes(background) ? '#ffffff' : '#000000';
  const output: string[] = [];
  let offset = 0;
  for (const [index, line] of lines.entries()) {
    const end = offset + line.length;
    // Ends are clipped to the text on this row; native format offsets include newlines.
    const touches = formats.filter((format) => format.start < end && format.end > offset);
    const edges = [
      ...new Set([
        offset,
        end,
        ...touches.flatMap((format) => [Math.max(offset, format.start), Math.min(end, format.end)]),
      ]),
    ].sort((a, b) => a - b);
    const top = 8 + rowHeight * index;
    let x = 8;
    for (let i = 0; i + 1 < edges.length; i++) {
      const start = edges[i]!,
        value = text.slice(start, edges[i + 1]!);
      const runWidth = [...value].length * cellWidth;
      let fg = normal,
        bg: string | undefined,
        underline = false;
      for (const format of touches) {
        if (format.start > start || format.end <= start) continue;
        if (format.type === 'UL') underline = true;
        else if (format.type === 'FG') fg = ioColors[format.color];
        else bg = ioColors[format.color];
      }
      if (bg)
        output.push(
          `<rect x="${x}" y="${top}" width="${runWidth}" height="${rowHeight}" fill="${bg}"/>`,
        );
      output.push(
        `<text x="${x}" y="${top + font}" fill="${fg}"${underline ? ' text-decoration="underline"' : ''} textLength="${runWidth}" lengthAdjust="spacingAndGlyphs">${escape(value)}</text>`,
      );
      x += runWidth;
    }
    offset = end + 1;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${ioColors[background]}"/><g font-family="monospace" font-size="${font}" xml:space="preserve">${output.join('')}</g></svg>`;
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

function screen(
  store: ProjectStore,
  project: string,
  document: ModelDocument,
  fn: ModelFunction,
  entry: ProcedureIO,
  assets: () => ReturnType<ProjectStore['modelerOutputAssets']>,
) {
  const keys = ioImageKeys(fn, entry);
  const capture = keys && modelerIOImage(keys, '', assets());
  if (capture) return `data:${capture.asset.mime};base64,${capture.asset.base64}`;
  if (entry.kind === 'IOWebPage' && entry.attributes.FileName) {
    try {
      const asset = readProjectResource(store, project, entry.attributes.FileName);
      if (asset.kind === 'image' && raster.has(asset.mime))
        return `data:${asset.mime};base64,${asset.base64}`;
      return '参照先は対応する画像（PNG/JPEG/GIF/WebP）ではありません。';
    } catch (error) {
      if (error instanceof StorageError && [404, 422].includes(error.status)) return error.message;
      throw error;
    }
  }
  if (entry.kind === 'IOPanel' || entry.kind === 'IOSpool') return renderCanvas(document, entry);
  return '画面画像が定義されていません。';
}

export function buildManual(store: ProjectStore, project: string, document: ModelDocument) {
  const entries = nativeDefinitionsOf(document).entries;
  // The ordinary editor resolvers scan the projected collections on a lookup.
  // Bound repeated work before generating HTML or publishing any bytes.
  if (
    entries.length > 12_000 ||
    entries.filter((entry) => entry.kind === 'TaskAction').length > 1500 ||
    entries.filter((entry) => entry.kind === 'TaskFunctionIO').length > 3000
  )
    throw new StorageError('マニュアルの定義件数が上限を超えています。公開していません。', 422);
  const ordered = <T extends { attributes: { SortKey?: string } }>(items: T[]) =>
    items.sort((a, b) =>
      (a.attributes.SortKey ?? '') < (b.attributes.SortKey ?? '')
        ? -1
        : (a.attributes.SortKey ?? '') > (b.attributes.SortKey ?? '')
          ? 1
          : 0,
    );
  const roles = ordered(entries.filter((entry) => entry.kind === 'Role'));
  const tasks = ordered(entries.filter((entry) => entry.kind === 'Task'));
  const roleIds = new Set(roles.map((entry) => entry.attributes.ID));
  if (
    !roles.length ||
    roleIds.has('') ||
    roleIds.has(undefined) ||
    roleIds.size !== roles.length ||
    tasks.some((task) => !roleIds.has(task.attributes.RoleID))
  )
    throw new StorageError(
      '職種が未定義・重複、または業務の所属が不明です。公開していません。',
      422,
    );
  const parts: string[] = [];
  let bytes = 0;
  function add(html: string) {
    bytes += Buffer.byteLength(html);
    if (bytes > ASSET_MAX_BYTES)
      throw new StorageError('マニュアルが8MBを超えています。公開していません。', 422);
    parts.push(html);
  }
  const screens = new Map<
    string,
    { id: string; entry: ProcedureIO; fn: ModelFunction; callers: Map<string, string> }
  >();
  add(`${pageStart}${offlinePolicy}<meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(document.name)} — 業務マニュアル</title><style>
    body{font:1rem/1.6 system-ui;margin:1.5rem auto;padding:0 1rem;max-width:76rem;color:#172638;background:#f5f7fa}
    body{overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere}
    main{background:white;border:1px solid #aab9cc;border-radius:.4rem;padding:clamp(.6rem,3vw,2rem)}
    p{white-space:pre-wrap;overflow-wrap:anywhere}img{max-width:100%;height:auto;border:1px solid #99a9bd}
    section{margin:1.7rem 0;scroll-margin:1rem}a{color:#125282}a:focus-visible,:target:focus{outline:3px solid #125282;outline-offset:3px}
    nav,.role h2,.task h3{background:#ebf0f6;padding:.5rem 1rem;border-left:4px solid #325e85}
    article{padding:.5rem .7rem;border-left:3px solid #9eb4cb;margin-block:.75rem}
    article h4{margin:.15rem 0}figure{margin:.5rem 0}figcaption{font-size:.9rem} :target{outline:2px solid #728fab;outline-offset:3px}
    @media (max-width:38rem){article{margin-left:0!important}main{overflow-wrap:anywhere}}
    @media print{body,main{background:white;border:0;margin:0;padding:0}article,figure{break-inside:avoid} :target{outline:0}}
    </style><main><h1 id="top" tabindex="-1">${escape(document.name)} — 業務マニュアル</h1>${document.system?.version ? paragraph(`版: ${document.system.version}`) : ''}${paragraph(document.system?.description)}<nav aria-label="職種"><h2>職種一覧</h2><ul>${roles.map((role, i) => `<li><a href="#role-${i}">${escape(role.attributes.Name || role.attributes.ID)}</a></li>`).join('')}</ul></nav>`);
  for (const [i, role] of roles.entries()) {
    const owned = tasks.filter((task) => task.attributes.RoleID === role.attributes.ID);
    add(
      `<section id="role-${i}" class="role" tabindex="-1" aria-labelledby="role-title-${i}"><h2 id="role-title-${i}">${escape(role.attributes.Name || role.attributes.ID)}</h2>${paragraph(role.attributes.Descriptions)}<p><a href="#top">職種一覧へ</a></p><ul>${owned.map((task, j) => `<li><a href="#task-${i}-${j}">${escape(task.attributes.Name || task.attributes.ID)}</a></li>`).join('')}</ul>`,
    );
    for (const [j, task] of owned.entries()) {
      const protocol = protocolOf(document, task.id);
      if (protocol.diagnostics.length)
        throw new StorageError(
          `業務 ${task.attributes.ID}: ${protocol.diagnostics.join('、')}。公開していません。`,
          422,
        );
      add(
        `<section id="task-${i}-${j}" class="task" tabindex="-1" aria-labelledby="task-title-${i}-${j}"><h3 id="task-title-${i}-${j}">${escape(task.attributes.Name || task.attributes.ID)}</h3><p><a href="#role-${i}">担当職種へ</a></p>${paragraph(task.attributes.Event && `開始イベント: ${task.attributes.Event}`)}${paragraph(task.attributes.Descriptions)}${protocol.rows.length ? `<nav aria-label="業務の手順"><ol>${protocol.rows.map(({ action }, k) => `<li><a href="#step-${i}-${j}-${k}">手順 ${k + 1}: ${escape(action.attributes.Label || '手順')}</a></li>`).join('')}</ol></nav>` : '<p>手順なし</p>'}`,
      );
      for (const [k, row] of protocol.rows.entries()) {
        const { Label, Descriptions, ExecuteIf } = row.action.attributes;
        add(
          `<article id="step-${i}-${j}-${k}" tabindex="-1" aria-labelledby="step-title-${i}-${j}-${k}" style="margin-left:${Math.min(12, row.level) * 0.8}rem"><h4 id="step-title-${i}-${j}-${k}">${k + 1}. ${escape(Label || '手順')}</h4>${paragraph(ExecuteIf && `実行条件: ${ExecuteIf}`)}${paragraph(Descriptions)}`,
        );
        for (const { entry, target } of procedureAssociations(document, task.id, row.action.id)) {
          add(paragraph(entry.attributes.Operations));
          if (
            target.function.status !== 'found' ||
            target.io.status === 'missing' ||
            target.io.status === 'ambiguous'
          ) {
            add(
              `<p>機能・入出力を解決できません: ${escape(entry.attributes.FunctionID)} / ${escape(entry.attributes.IOID)}</p>`,
            );
            continue;
          }
          if (target.io.status === 'function') {
            add(`<p>${escape(document.functions[target.function.index]!.name)}</p>`);
            continue;
          }
          if (target.io.status !== 'found') continue;
          const io = target.io.entry;
          if (!screens.has(io.id))
            screens.set(io.id, {
              id: `screen-${screens.size}`,
              entry: io,
              fn: document.functions[target.function.index]!,
              callers: new Map(),
            });
          const view = screens.get(io.id)!;
          view.callers.set(
            `step-${i}-${j}-${k}`,
            `${task.attributes.Name || task.attributes.ID || ''} — ${k + 1}. ${Label || '手順'}`,
          );
          add(
            `<p>${escape(document.functions[target.function.index]!.name)} — <a href="#${view.id}">${escape(procedureIOName(io))}</a></p>`,
          );
        }
        add('</article>');
      }
      add('</section>');
    }
    add('</section>');
  }
  if (screens.size) add('<h2>手順で使う画面・入出力</h2>');
  let assets: ReturnType<ProjectStore['modelerOutputAssets']> | undefined;
  for (const { id, entry, fn, callers } of screens.values()) {
    const name = escape(procedureIOName(entry));
    const image = screen(
      store,
      project,
      document,
      fn,
      entry,
      () => (assets ??= store.modelerOutputAssets(project)),
    );
    const caption = image.startsWith('data:image/svg+xml;')
      ? '設計キャンバスから生成（実行画面のキャプチャではありません）。'
      : 'プロジェクト資料に保存された画像。';
    const text = entry.kind === 'IOPanel' || entry.kind === 'IOSpool' ? canvasText(entry) : '';
    const transcript = text
      ? `<details><summary>画面のテキスト</summary><pre>${escape(text)}</pre></details>`
      : '';
    add(
      `<section id="${id}" tabindex="-1" aria-labelledby="${id}-title"><h3 id="${id}-title">${name}</h3>${paragraph(ioDescription(entry.attributes.Descriptions ?? '').description)}${image.startsWith('data:') ? `<figure><img alt="${name}" src="${image}"><figcaption>${caption}</figcaption></figure>` : paragraph(image)}${transcript}<h4>使用する手順に戻る</h4><ul>${[...callers].map(([step, label]) => `<li><a href="#${step}">${escape(label)}</a></li>`).join('')}</ul><p><a href="#top">職種一覧へ</a></p></section>`,
    );
  }
  add('</main></html>');
  return Buffer.from(parts.join(''));
}

export function publishManual(
  store: ProjectStore,
  project: string,
  documentId: string,
  revision: number,
) {
  const state = store.application(project);
  if (!revision || state.revision !== revision)
    throw new StorageError('保存版を再読込してください。', 409);
  const document = state.definition.documents.find(
    (item) => item.id === documentId && item.kind === 'design',
  );
  if (!document) throw new StorageError('保存した設計モデルが見つかりません。', 404);
  const bytes = buildManual(store, project, document);
  const digest = hash(bytes),
    path = pathFor(digest);
  const workspace = store.workspaceFiles(project);
  const previous = workspace.files.find((file) => file.path === path);
  if (previous && previous.sha256 !== digest)
    throw new StorageError('マニュアルの公開先は既に別のファイルが使用しています。', 409);
  if (!previous)
    store.putWorkspaceFile(project, workspace.revision, path, bytes.toString('base64'));
  return { digest, path };
}

export function readManual(store: ProjectStore, project: string, digest: string) {
  const file = store.readWorkspaceFile(project, pathFor(digest));
  if (hash(file.bytes) !== digest) throw new StorageError('公開ファイルが変更されています。', 409);
  const html = Buffer.from(file.bytes).toString('utf8');
  if (!html.startsWith(pageStart)) throw new StorageError('未対応のマニュアル形式です。', 422);
  return html;
}
