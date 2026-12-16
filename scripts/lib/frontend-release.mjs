import fs from 'node:fs';
import path from 'node:path';

export const RELEASES_PREFIX = 'releases/';
export const CURRENT_RELEASE_KEY = `${RELEASES_PREFIX}current.json`;
export const ASSETS_PREFIX = 'assets/';
export const DEFAULT_RELEASES_TO_KEEP = 10;

const RELEASE_ID_PATTERN = /^\d{8}T\d{6}Z-[0-9a-z]{4,40}$/;
const ASSET_REFERENCE_PATTERN = /\/?(assets\/[A-Za-z0-9._-]+)/g;

/** Sortable, URL-safe release identifier, e.g. `20261216T171500Z-f58b118`. */
export function createReleaseId(date, gitSha) {
  const stamp = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const suffix = (gitSha || 'local').toLowerCase().replace(/[^0-9a-z]/g, '').slice(0, 12) || 'local';
  return `${stamp}-${suffix}`;
}

export function isValidReleaseId(releaseId) {
  return typeof releaseId === 'string' && RELEASE_ID_PATTERN.test(releaseId);
}

export function releaseKey(releaseId, fileName) {
  if (!isValidReleaseId(releaseId)) {
    throw new Error(`Invalid frontend release ID "${releaseId}".`);
  }
  return `${RELEASES_PREFIX}${releaseId}/${fileName}`;
}

/** Lists every file under `<distDir>/assets` as an S3 key (`assets/...`), sorted. */
export function listDistAssetKeys(distDir) {
  const assetsDir = path.join(distDir, 'assets');
  if (!fs.existsSync(assetsDir)) return [];
  const keys = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) keys.push(path.relative(distDir, full).split(path.sep).join('/'));
    }
  };
  walk(assetsDir);
  return keys.sort();
}

/** Asset keys referenced directly by an HTML entrypoint (lazy route chunks are only in the manifest). */
export function extractAssetReferences(html) {
  const refs = new Set();
  for (const match of html.matchAll(ASSET_REFERENCE_PATTERN)) refs.add(match[1]);
  return [...refs].sort();
}

export function buildReleaseManifest({ releaseId, createdAt, gitSha, gitDirty, stage, stackName, assets }) {
  if (!isValidReleaseId(releaseId)) {
    throw new Error(`Invalid frontend release ID "${releaseId}".`);
  }
  if (!Array.isArray(assets) || assets.length === 0) {
    throw new Error('A frontend release manifest must list at least one asset.');
  }
  return {
    schemaVersion: 1,
    releaseId,
    createdAt,
    gitSha: gitSha ?? null,
    gitDirty: Boolean(gitDirty),
    stage,
    stackName,
    assets: [...assets].sort(),
  };
}

export function parseReleaseManifest(json, expectedReleaseId) {
  const manifest = typeof json === 'string' ? JSON.parse(json) : json;
  if (
    !manifest ||
    manifest.schemaVersion !== 1 ||
    !isValidReleaseId(manifest.releaseId) ||
    !Array.isArray(manifest.assets) ||
    manifest.assets.length === 0 ||
    !manifest.assets.every((key) => typeof key === 'string' && key.startsWith(ASSETS_PREFIX))
  ) {
    throw new Error('Frontend release manifest is malformed.');
  }
  if (expectedReleaseId && manifest.releaseId !== expectedReleaseId) {
    throw new Error(
      `Frontend release manifest ID "${manifest.releaseId}" does not match requested release "${expectedReleaseId}".`
    );
  }
  return manifest;
}

/** Release IDs that have a manifest under `releases/<id>/manifest.json`, newest first. */
export function extractReleaseIds(objectKeys) {
  const ids = new Set();
  for (const key of objectKeys) {
    const match = /^releases\/([^/]+)\/manifest\.json$/.exec(key);
    if (match && isValidReleaseId(match[1])) ids.add(match[1]);
  }
  return [...ids].sort().reverse();
}

/** Asset keys listed by a manifest that are absent from the bucket. */
export function findMissingAssets(manifest, existingAssetKeys) {
  const existing = new Set(existingAssetKeys);
  return manifest.assets.filter((key) => !existing.has(key));
}

/**
 * Decides which releases and assets can be pruned. The live release and the newest `keep`
 * releases are always retained, together with every asset they (or the live index.html) reference.
 */
export function planPrune({ releaseIds, currentReleaseId, keep, manifests, existingAssetKeys, liveIndexAssetRefs = [] }) {
  if (!Number.isInteger(keep) || keep < 1) {
    throw new Error('--keep must be a positive integer.');
  }
  if (!currentReleaseId || !releaseIds.includes(currentReleaseId)) {
    throw new Error(
      'The live frontend release is unknown (releases/current.json missing or not in the release list); refusing to prune.'
    );
  }

  const newestFirst = [...releaseIds].sort().reverse();
  const keepIds = new Set(newestFirst.slice(0, keep));
  keepIds.add(currentReleaseId);

  const referenced = new Set(liveIndexAssetRefs);
  for (const id of keepIds) {
    const manifest = manifests[id];
    if (!manifest) {
      throw new Error(`Manifest for retained release ${id} could not be read; refusing to prune.`);
    }
    for (const key of manifest.assets) referenced.add(key);
  }

  return {
    keepReleaseIds: newestFirst.filter((id) => keepIds.has(id)),
    pruneReleaseIds: newestFirst.filter((id) => !keepIds.has(id)),
    pruneAssetKeys: existingAssetKeys.filter((key) => key.startsWith(ASSETS_PREFIX) && !referenced.has(key)).sort(),
  };
}
