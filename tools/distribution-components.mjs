// Derived reports: a catalog classification is not proof that bytes were shipped,
// and package metadata is not a license grant. All notice links use staged paths.
export const stagedNoticePath = (path) =>
  'licenses/' + path.replace(/^docs\/distribution\/licenses\//, '');

export function componentInventory(catalog, lock, buildRecords) {
  const usage = new Map();
  for (const file of buildRecords)
    for (const input of new Set(file.contributors)) {
      const outputs = usage.get(input) ?? [];
      outputs.push(file.path);
      usage.set(input, outputs);
    }
  const notice = ({ path, ...evidence }) => ({ path: stagedNoticePath(path), ...evidence });
  return {
    format: 'xtea-component-inventory',
    version: 1,
    profile: 'current-build-local',
    distributionApproved: false,
    lockSha256: catalog.lockSha256,
    packages: Object.keys(catalog.dependencies)
      .sort()
      .map((path) => {
        const entry = lock.packages[path];
        const reviewed = catalog.dependencies[path];
        return {
          path,
          name: entry.name ?? path.split('node_modules/').at(-1),
          version: entry.version,
          resolved: entry.resolved ?? null,
          integrity: entry.integrity ?? null,
          lockLicenseMetadata: entry.license ?? null,
          catalogLicenseMetadata: reviewed.licenseMetadata ?? null,
          classification: reviewed.classification,
          includedIn: (usage.get(path) ?? []).sort(),
          treeSha256: reviewed.treeSha256,
          obligations: reviewed.obligations,
          blocker: reviewed.blocker ?? null,
          notices: reviewed.notices.map(notice),
          resources: (reviewed.resources ?? []).map(({ notice, ...resource }) => ({
            ...resource,
            includedIn: (usage.get(resource.path) ?? []).sort(),
            notice: stagedNoticePath(notice),
          })),
          embeddedMaterials: reviewed.embeddedMaterials ?? [],
          embeddedVersions: reviewed.embeddedVersions ?? {},
          nativeWasmPayloads: reviewed.nativeWasmPayloads ?? [],
        };
      }),
    assets: Object.keys(catalog.assets)
      .sort()
      .map((path) => {
        const asset = catalog.assets[path];
        return {
          ...asset,
          path,
          notice: asset.notice ? notice(asset.notice) : null,
          includedIn: (usage.get(path) ?? []).sort(),
        };
      }),
  };
}

export function componentNotices(inventory) {
  const lines = [
    'THIRD-PARTY NOTICES — X-TEA Web, local inspection only (NOT APPROVED FOR DISTRIBUTION)',
    'License metadata is informational. Texts listed below are retained separately and remain subject to their own terms.',
    'Original X-TEA/XEAD references and source pins: see ATTRIBUTIONS.txt and manifest.json.',
  ];
  for (const component of inventory.packages.filter((c) => c.classification !== 'excluded')) {
    lines.push(
      '',
      `${component.name}@${component.version} [${component.classification}; ${component.includedIn.length ? 'present in current build' : 'not in current build'}]`,
      `  Terms metadata: ${component.lockLicenseMetadata ?? component.catalogLicenseMetadata ?? 'unknown'}`,
      `  Obligations: ${component.obligations}`,
    );
    for (const n of component.notices) lines.push(`  Text: ${n.path}`);
    if (!component.notices.length) lines.push('  Text: unavailable — see blocker');
    if (component.blocker) lines.push(`  Open: ${component.blocker}`);
    for (const material of component.embeddedMaterials)
      lines.push(
        `  Embedded ${material.id}: ${material.status}${material.blocker ? ' — ' + material.blocker : ''}`,
      );
    for (const payload of component.nativeWasmPayloads)
      lines.push(
        `  Native/WASM (${payload.classification}, not shipped here): ${payload.path} SHA-256 ${payload.sha256}`,
      );
    for (const [name, version] of Object.entries(component.embeddedVersions).sort())
      lines.push(`  Embedded library: ${name}@${version}`);
    const resourceGroups = Map.groupBy(component.resources, (resource) => resource.notice);
    for (const [notice, resources] of resourceGroups)
      lines.push(
        `  Static resources (${resources.length} files, see component inventory for paths): ${notice}`,
      );
  }
  lines.push('', 'ASSETS (including excluded fonts, to document their obligations)');
  for (const asset of inventory.assets) {
    lines.push(`${asset.path} [${asset.classification}]: ${asset.obligations}`);
    if (asset.notice) lines.push(`  Text: ${asset.notice.path}`);
  }
  return lines.join('\n') + '\n';
}
