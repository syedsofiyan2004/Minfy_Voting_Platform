import { describe, expect, it } from 'vitest';
import { checkLockfile, evaluateLicenseExpression, packageNameFromLockKey } from './dependency-policy.mjs';

const policy = {
  allowedRegistries: ['https://registry.npmjs.org/'],
  allowedLicenses: ['MIT', 'ISC', 'Apache-2.0', 'BSD-3-Clause'],
  reviewedExceptions: [
    { package: 'lightningcss', matchPrefix: true, license: 'MPL-2.0', devOnly: true, reason: 'build-time only' },
  ],
};

function pkg(overrides = {}) {
  return {
    version: '1.0.0',
    resolved: 'https://registry.npmjs.org/x/-/x-1.0.0.tgz',
    integrity: 'sha512-abc',
    license: 'MIT',
    ...overrides,
  };
}

function lock(packages) {
  return { lockfileVersion: 3, packages: { '': { name: 'root' }, ...packages } };
}

describe('evaluateLicenseExpression', () => {
  const allowed = new Set(policy.allowedLicenses);

  it.each([
    ['MIT', 'MIT'],
    ['(MIT OR GPL-3.0-or-later)', 'MIT'],
    ['GPL-3.0 OR Apache-2.0', 'Apache-2.0'],
    ['(MIT AND BSD-3-Clause)', 'MIT AND BSD-3-Clause'],
    ['(MIT OR GPL-2.0) AND (ISC OR AGPL-3.0)', 'MIT AND ISC'],
    ['Apache-2.0 WITH LLVM-exception', 'Apache-2.0'],
  ])('permits %s via %s', (expression, expected) => {
    expect(evaluateLicenseExpression(expression, allowed)).toBe(expected);
  });

  it.each(['GPL-3.0', 'AGPL-3.0-only', 'MIT AND GPL-2.0', 'SSPL-1.0', 'UNLICENSED', '', undefined])(
    'rejects %s',
    (expression) => {
      expect(evaluateLicenseExpression(expression, allowed)).toBeNull();
    }
  );
});

describe('checkLockfile', () => {
  it('extracts nested and scoped package names from lockfile keys', () => {
    expect(packageNameFromLockKey('node_modules/a/node_modules/@scope/b')).toBe('@scope/b');
  });

  it('passes approved packages and skips workspace links and bundled dependencies', () => {
    const result = checkLockfile(
      lock({
        'packages/backend': { name: '@eventvote/backend' },
        'node_modules/@eventvote/backend': { resolved: 'packages/backend', link: true },
        'node_modules/react': pkg(),
        'node_modules/aws-cdk-lib/node_modules/semver': { version: '7.0.0', license: 'ISC', inBundle: true },
        'node_modules/case': pkg({ license: '(MIT OR GPL-3.0-or-later)' }),
      }),
      policy
    );
    expect(result.violations).toEqual([]);
    expect(result.packageCount).toBe(3);
    expect(result.dualLicensed).toEqual(['case@1.0.0: "(MIT OR GPL-3.0-or-later)" used under MIT']);
  });

  it('applies dev-only exceptions to dev dependencies and reports unused exceptions', () => {
    const used = checkLockfile(lock({ 'node_modules/lightningcss-win32-x64-msvc': pkg({ license: 'MPL-2.0', dev: true }) }), policy);
    expect(used.violations).toEqual([]);
    expect(used.exceptionsUsed[0].matches).toEqual(['lightningcss-win32-x64-msvc@1.0.0']);

    const unused = checkLockfile(lock({ 'node_modules/react': pkg() }), policy);
    expect(unused.unusedExceptions).toEqual(['lightningcss (MPL-2.0)']);
  });

  it('fails when a dev-only exception becomes a runtime dependency', () => {
    const result = checkLockfile(lock({ 'node_modules/lightningcss': pkg({ license: 'MPL-2.0' }) }), policy);
    expect(result.violations).toEqual([
      expect.stringMatching(/copyleft licence "MPL-2.0" in runtime dependency \(approved exception is dev-only/),
    ]);
  });

  it.each([
    ['copyleft runtime licence', { license: 'GPL-3.0' }, /copyleft licence "GPL-3.0" in runtime dependency/],
    ['unknown licence', { license: 'SEE LICENSE IN LICENSE.md' }, /not on the allow-list/],
    ['missing licence', { license: undefined }, /licence is missing or unknown/],
    ['non-approved registry', { resolved: 'https://evil.example.com/x.tgz' }, /non-approved source/],
    ['git dependency', { resolved: 'git+ssh://git@github.com/x/y.git' }, /non-approved source/],
    ['missing integrity', { integrity: undefined }, /missing sha512 integrity/],
    ['weak integrity', { integrity: 'sha1-abc' }, /missing sha512 integrity/],
  ])('flags %s', (_label, overrides, expected) => {
    const result = checkLockfile(lock({ 'node_modules/x': pkg(overrides) }), policy);
    expect(result.violations).toEqual([expect.stringMatching(expected)]);
  });

  it('rejects unsupported lockfile versions', () => {
    expect(checkLockfile({ lockfileVersion: 1, dependencies: {} }, policy).violations).toHaveLength(1);
  });
});
