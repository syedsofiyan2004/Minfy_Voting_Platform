import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildReleaseManifest,
  createReleaseId,
  extractAssetReferences,
  extractReleaseIds,
  findMissingAssets,
  isValidReleaseId,
  listDistAssetKeys,
  parseReleaseManifest,
  planPrune,
  releaseKey,
} from './frontend-release.mjs';

const R1 = '20261201T100000Z-aaaaaaa';
const R2 = '20261205T100000Z-bbbbbbb';
const R3 = '20261210T100000Z-ccccccc';

function manifest(releaseId, assets) {
  return buildReleaseManifest({ releaseId, createdAt: '2026-12-16T00:00:00.000Z', gitSha: 'abc', gitDirty: false, stage: 'staging', stackName: 'S', assets });
}

describe('release identifiers', () => {
  it('creates sortable IDs from a timestamp and Git SHA', () => {
    expect(createReleaseId(new Date('2026-12-16T17:15:00.123Z'), 'F58B118')).toBe('20261216T171500Z-f58b118');
    expect(createReleaseId(new Date('2026-12-16T17:15:00Z'), null)).toBe('20261216T171500Z-local');
  });

  it('rejects IDs that could escape the releases/ prefix', () => {
    expect(isValidReleaseId(R1)).toBe(true);
    for (const bad of ['../index.html', '20261216T171500Z-../x', 'latest', '', undefined]) {
      expect(isValidReleaseId(bad)).toBe(false);
    }
    expect(() => releaseKey('../x', 'index.html')).toThrow(/Invalid frontend release ID/);
    expect(releaseKey(R1, 'manifest.json')).toBe(`releases/${R1}/manifest.json`);
  });

  it('lists only valid release IDs that have a manifest, newest first', () => {
    expect(
      extractReleaseIds([
        `releases/${R1}/manifest.json`,
        `releases/${R3}/manifest.json`,
        `releases/${R2}/index.html`,
        'releases/current.json',
        'releases/bogus/manifest.json',
      ])
    ).toEqual([R3, R1]);
  });
});

describe('release manifests', () => {
  let tmp;
  afterEach(() => tmp && fs.rmSync(tmp, { recursive: true, force: true }));

  it('lists hashed assets from a Vite dist directory with POSIX keys', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eventvote-dist-'));
    fs.mkdirSync(path.join(tmp, 'assets', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'index.html'), '');
    fs.writeFileSync(path.join(tmp, 'assets', 'index-abc.js'), '');
    fs.writeFileSync(path.join(tmp, 'assets', 'nested', 'font-def.woff2'), '');
    expect(listDistAssetKeys(tmp)).toEqual(['assets/index-abc.js', 'assets/nested/font-def.woff2']);
  });

  it('round-trips a manifest and refuses malformed or mismatched manifests', () => {
    const m = manifest(R1, ['assets/b.js', 'assets/a.js']);
    expect(m.assets).toEqual(['assets/a.js', 'assets/b.js']);
    expect(parseReleaseManifest(JSON.stringify(m), R1)).toEqual(m);
    expect(() => parseReleaseManifest(JSON.stringify(m), R2)).toThrow(/does not match/);
    expect(() => parseReleaseManifest({ ...m, assets: ['../../index.html'] })).toThrow(/malformed/);
    expect(() => manifest(R1, [])).toThrow(/at least one asset/);
  });

  it('extracts asset references from index.html', () => {
    const html = '<script type="module" src="/assets/index-AbC.js"></script><link rel="stylesheet" href="/assets/index-XyZ.css">';
    expect(extractAssetReferences(html)).toEqual(['assets/index-AbC.js', 'assets/index-XyZ.css']);
  });

  it('detects assets missing from the bucket before a rollback', () => {
    expect(findMissingAssets(manifest(R1, ['assets/a.js', 'assets/b.js']), ['assets/a.js'])).toEqual(['assets/b.js']);
  });
});

describe('planPrune', () => {
  const manifests = {
    [R1]: manifest(R1, ['assets/old.js', 'assets/shared.css']),
    [R2]: manifest(R2, ['assets/mid.js', 'assets/shared.css']),
    [R3]: manifest(R3, ['assets/new.js', 'assets/shared.css']),
  };
  const existingAssetKeys = ['assets/old.js', 'assets/mid.js', 'assets/new.js', 'assets/shared.css', 'assets/orphan.js'];

  it('keeps the newest releases and every asset they reference', () => {
    const plan = planPrune({ releaseIds: [R1, R2, R3], currentReleaseId: R3, keep: 2, manifests, existingAssetKeys });
    expect(plan.keepReleaseIds).toEqual([R3, R2]);
    expect(plan.pruneReleaseIds).toEqual([R1]);
    expect(plan.pruneAssetKeys).toEqual(['assets/old.js', 'assets/orphan.js']);
  });

  it('always keeps the live release even after a rollback to an older one', () => {
    const plan = planPrune({ releaseIds: [R1, R2, R3], currentReleaseId: R1, keep: 1, manifests, existingAssetKeys });
    expect(plan.keepReleaseIds).toEqual([R3, R1]);
    expect(plan.pruneAssetKeys).toEqual(['assets/mid.js', 'assets/orphan.js']);
  });

  it('never prunes assets referenced by the live index.html', () => {
    const plan = planPrune({
      releaseIds: [R1, R2, R3],
      currentReleaseId: R3,
      keep: 1,
      manifests,
      existingAssetKeys,
      liveIndexAssetRefs: ['assets/orphan.js'],
    });
    expect(plan.pruneAssetKeys).toEqual(['assets/mid.js', 'assets/old.js']);
  });

  it('refuses to prune when the live release is unknown or a retained manifest is unreadable', () => {
    expect(() => planPrune({ releaseIds: [R1, R2], currentReleaseId: null, keep: 1, manifests, existingAssetKeys })).toThrow(/live frontend release is unknown/);
    expect(() => planPrune({ releaseIds: [R1, R2, R3], currentReleaseId: R3, keep: 2, manifests: { [R3]: manifests[R3] }, existingAssetKeys })).toThrow(/could not be read/);
    expect(() => planPrune({ releaseIds: [R1], currentReleaseId: R1, keep: 0, manifests, existingAssetKeys })).toThrow(/positive integer/);
  });
});
