// Build-time CSS provenance, not runtime application behavior. Vite emits the
// exact CSS output names/hashes and its real chunk CSS-module/import graph.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import postcss from 'postcss';
import { parseSync } from 'vite';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const slash = (path) => path.replaceAll('\\', '/');
const fail = (message) => {
  throw new Error(message);
};
const sorted = (values) => [...new Set(values)].sort();

function sourcePath(root, id, catalog) {
  const normalized = slash(id);
  if (/[?#]/.test(normalized) || normalized.includes('\0'))
    fail(`Unsupported CSS provenance source: ${id}`);
  const position = normalized.indexOf('node_modules/');
  const path =
    position >= 0
      ? normalized.slice(position)
      : isAbsolute(id)
        ? slash(relative(root, id))
        : normalized;
  if (path.split('/').some((part) => !part || part === '.' || part === '..'))
    fail(`Unknown CSS import source: ${id}`);
  if (position >= 0) {
    const owner = Object.keys(catalog.dependencies)
      .sort((a, b) => b.length - a.length)
      .find((p) => path.startsWith(p + '/'));
    if (
      !owner ||
      catalog.dependencies[owner].classification !== 'bundled' ||
      !catalog.dependencies[owner].treeSha256
    )
      fail(`Unreviewed CSS import source: ${id}`);
  } else if (!catalog.modifications[path]) fail(`Unknown CSS import source: ${id}`);
  if (isAbsolute(id)) {
    const canonical = (p) =>
      process.platform === 'win32' ? realpathSync(p).toLowerCase() : realpathSync(p);
    if (canonical(id) !== canonical(resolve(root, path)))
      fail(`CSS source outside reviewed install/checkout: ${id}`);
  }
  return path;
}
// Resource URLs are not yet part of the import graph. Reject them rather than
// allow Vite to inline an excluded/uninventoried font/image into reviewed CSS.
// Tokenize values conservatively: comments/strings cannot hide function names,
// escapes outside strings are unsupported, and nested functions are inspected.
function noCssResources(value, from) {
  const text = value;
  const commentEnd = (i) => {
    const end = text.indexOf('*/', i + 2);
    if (end < 0) fail(`Unsupported CSS value comment: ${from}`);
    return end + 2;
  };
  for (let i = 0; i < text.length;) {
    const char = text[i];
    if (text.startsWith('/*', i)) i = commentEnd(i);
    else if (char === '"' || char === "'") {
      const quote = char;
      for (i++; i < text.length; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === quote) {
          i++;
          break;
        }
      }
    } else if (char === '\\') fail(`Unsupported escaped CSS value: ${from}`);
    else if (/[a-z_-]/i.test(char)) {
      let name = '';
      while (i < text.length) {
        if (/[a-z\d_-]/i.test(text[i])) name += text[i++].toLowerCase();
        else if (text.startsWith('/*', i)) i = commentEnd(i);
        else break;
      }
      while (i < text.length) {
        if (/\s/.test(text[i])) i++;
        else if (text.startsWith('/*', i)) i = commentEnd(i);
        else break;
      }
      if (
        text[i] === '(' &&
        ['url', 'src', 'image', 'image-set', '-webkit-image-set'].includes(name)
      )
        fail(`Unsupported CSS resource reference: ${from}: ${name}()`);
    } else i++;
  }
}
// Parse real CSS, not a scan that can miss escaped/commented @imports. The
// bounded profile supports literal local/package CSS imports, not resource
// URLs (including data/fragment/public/query URLs or quoted image-set images).
export function cssImports(bytes, from) {
  const imports = [];
  let ast;
  try {
    ast = postcss.parse(bytes.toString(), { from });
  } catch (error) {
    fail(`Unsupported CSS syntax/provenance: ${from}: ${error.reason}`);
  }
  ast.walkAtRules((rule) => {
    if (rule.name.includes('\\')) fail(`Unsupported escaped CSS at-rule: ${from}`);
    if (rule.name.toLowerCase() !== 'import') {
      noCssResources(rule.params, from);
      return;
    }
    const match = rule.params.match(
      /^(?:"([^"\\]+)"|'([^'\\]+)'|url\(\s*(?:"([^"\\]+)"|'([^'\\]+)'|([^\\\s"'()]+))\s*\))(?=\s|$)/i,
    );
    const specifier = match?.slice(1).find(Boolean);
    if (!specifier || /^(?:[a-z]+:|\/|#|\\)|[?#]/i.test(specifier))
      fail(`Unsupported CSS import: ${from}: ${rule.params}`);
    noCssResources(rule.params.slice(match[0].length), from);
    imports.push(specifier);
  });
  ast.walkDecls((decl) => noCssResources(decl.raws.value?.raw ?? decl.value, from));
  return sorted(imports);
}
// Vite's new URL(..., import.meta.url) can inline assets without a module or
// source-map contributor. This profile does not support that asset path either.
// Run before Vite's rewriting, using its JS/TS/JSX parser (not a source regex).
export function distributionAssetGuardPlugin() {
  return {
    name: 'xtea-asset-url-guard',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (id.startsWith('\0') || !code.includes('import')) return;
      if (!/\.[cm]?[jt]sx?(?:[?#]|$)/.test(id)) return;
      const parsed = parseSync(id.split(/[?#]/)[0], code);
      if (parsed.errors.length) fail(`Unsupported asset URL source syntax: ${id}`);
      const visit = (node) => {
        if (!node || typeof node !== 'object') return;
        if (
          node.type === 'MemberExpression' &&
          node.object?.type === 'MetaProperty' &&
          node.object.meta.name === 'import' &&
          node.object.property.name === 'meta' &&
          (node.computed ? node.property.value : node.property.name) === 'url'
        )
          fail(`Unsupported browser import.meta.url asset provenance: ${id}`);
        for (const value of Object.values(node)) {
          if (Array.isArray(value)) value.forEach(visit);
          else if (value && typeof value === 'object') visit(value);
        }
      };
      visit(parsed.program);
    },
  };
}
export function distributionCssPlugin(root = process.cwd()) {
  return {
    name: 'xtea-css-provenance',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const catalog = JSON.parse(readFileSync(resolve(root, 'docs/distribution/materials.json')));
        const inputs = new Map();
        const addInput = async (id, importer) => {
          const path = sourcePath(root, id, catalog);
          if (!path.endsWith('.css')) fail(`Unsupported CSS input type: ${path}`);
          if (inputs.has(path)) {
            if (importer)
              inputs.get(path).importers = sorted([...inputs.get(path).importers, importer]);
            return path;
          }
          const bytes = readFileSync(resolve(root, path));
          const info = this.getModuleInfo(id);
          const record = {
            path,
            sha256: hash(bytes),
            imports: [],
            importers: sorted([
              ...(info?.importers ?? []).map((p) => sourcePath(root, p, catalog)),
              ...(importer ? [importer] : []),
            ]),
          };
          inputs.set(path, record);
          for (const specifier of cssImports(bytes, path)) {
            const resolved = await this.resolve(specifier, id);
            if (!resolved || resolved.external)
              fail(`Unresolved/external CSS import: ${path}: ${specifier}`);
            const imported = await addInput(resolved.id, path);
            record.imports.push({ specifier, path: imported });
          }
          return path;
        };
        const outputs = [];
        for (const asset of Object.values(bundle).filter(
          (o) => o.type === 'asset' && o.fileName.endsWith('.css'),
        )) {
          const chunks = Object.values(bundle).filter(
            (o) => o.type === 'chunk' && o.viteMetadata?.importedCss?.has(asset.fileName),
          );
          if (!chunks.length) fail(`CSS output without chunk import provenance: ${asset.fileName}`);
          const roots = new Set();
          const seen = new Set();
          const addChunk = async (chunk) => {
            if (seen.has(chunk.fileName)) return;
            seen.add(chunk.fileName);
            for (const id of Object.keys(chunk.modules))
              if (id.endsWith('.css')) roots.add(await addInput(id));
            for (const path of chunk.imports)
              if (bundle[path]?.type === 'chunk') await addChunk(bundle[path]);
          };
          for (const chunk of chunks) await addChunk(chunk);
          const selected = new Set();
          const select = (path) => {
            if (selected.has(path)) return;
            selected.add(path);
            for (const imported of inputs.get(path).imports) select(imported.path);
          };
          for (const path of roots) select(path);
          if (!selected.size) fail(`CSS output without real CSS inputs: ${asset.fileName}`);
          const bytes = Buffer.from(asset.source);
          // Also reject resources introduced by a transform, not just sources.
          if (cssImports(bytes, asset.fileName).length)
            fail(`Unresolved CSS output import: ${asset.fileName}`);
          outputs.push({
            path: 'web/' + asset.fileName,
            sha256: hash(bytes),
            bytes: bytes.length,
            inputs: [...selected].sort().map((p) => inputs.get(p)),
            chunks: chunks
              .map((c) => ({ path: 'web/' + c.fileName, sha256: hash(c.code) }))
              .sort((a, b) => a.path.localeCompare(b.path, 'en')),
          });
        }
        const path = resolve(root, '.scratch/distribution/css-build.json');
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(
          path,
          JSON.stringify(
            { version: 1, outputs: outputs.sort((a, b) => a.path.localeCompare(b.path, 'en')) },
            null,
            2,
          ) + '\n',
        );
      },
    },
  };
}
export function validateCssBuild(root, catalog, paths) {
  if (!paths.length) return new Map();
  let metadata;
  try {
    metadata = JSON.parse(readFileSync(resolve(root, '.scratch/distribution/css-build.json')));
  } catch {
    fail('Unclassified shipped CSS: missing/invalid build provenance');
  }
  if (
    metadata.version !== 1 ||
    !Array.isArray(metadata.outputs) ||
    JSON.stringify(metadata.outputs.map((o) => o.path).sort()) !== JSON.stringify([...paths].sort())
  )
    fail('Unclassified shipped CSS: output coverage differs from build provenance');
  const result = new Map();
  for (const output of metadata.outputs) {
    const bytes = readFileSync(resolve(root, 'dist', output.path));
    if (bytes.length !== output.bytes || hash(bytes) !== output.sha256)
      fail(`Stale CSS output hash: ${output.path}`);
    if (cssImports(bytes, output.path).length) fail(`Unresolved CSS output import: ${output.path}`);
    if (!output.inputs?.length || !output.chunks?.length)
      fail(`Missing CSS import provenance: ${output.path}`);
    const inputPaths = new Set(output.inputs.map((input) => input.path));
    if (inputPaths.size !== output.inputs.length) fail('Duplicate CSS provenance input');
    for (const input of output.inputs) {
      const path = sourcePath(root, input.path, catalog);
      if (!path.endsWith('.css')) fail(`Unsupported CSS input type: ${path}`);
      const bytes = readFileSync(resolve(root, path));
      if (hash(bytes) !== input.sha256) fail(`Stale CSS input hash: ${path}`);
      const specifiers = cssImports(bytes, path);
      if (
        JSON.stringify(specifiers) !==
          JSON.stringify(input.imports.map((i) => i.specifier).sort()) ||
        input.imports.some((i) => !inputPaths.has(i.path))
      )
        fail(`Missing CSS import source: ${path}`);
      if (!input.importers?.length) fail(`Missing CSS importer: ${path}`);
      for (const importer of input.importers) sourcePath(root, importer, catalog);
    }
    for (const chunk of output.chunks) {
      if (
        !/^web\/[^\\:]+\.js$/.test(chunk.path) ||
        chunk.path.split('/').includes('..') ||
        hash(readFileSync(resolve(root, 'dist', chunk.path))) !== chunk.sha256
      )
        fail(`Stale CSS importing chunk: ${chunk.path}`);
    }
    result.set(output.path, output);
  }
  return result;
}
