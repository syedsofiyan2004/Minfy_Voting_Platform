#!/usr/bin/env node
// Enforces scripts/dependency-policy.json against package-lock.json:
// approved registry, sha512 integrity, and licence allow-list with reviewed exceptions.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLockfile } from './lib/dependency-policy.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lockfile = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8'));
const policy = JSON.parse(fs.readFileSync(path.join(repoRoot, 'scripts', 'dependency-policy.json'), 'utf8'));

const result = checkLockfile(lockfile, policy);

console.log(`[deps:check] Checked ${result.packageCount} locked packages against scripts/dependency-policy.json.`);
if (result.dualLicensed.length > 0) {
  console.log('\nDual-licensed packages (permissive option elected):');
  for (const line of result.dualLicensed) console.log(`  - ${line}`);
}
if (result.exceptionsUsed.length > 0) {
  console.log('\nReviewed licence exceptions in use:');
  for (const ex of result.exceptionsUsed) {
    console.log(`  - ${ex.package} (${ex.license}, ${ex.devOnly ? 'dev-only' : 'runtime'}): ${ex.matches.length} package(s)`);
    console.log(`      ${ex.reason}`);
  }
}
if (result.unusedExceptions.length > 0) {
  console.log('\nWarning: policy exceptions no longer matching any package (remove them):');
  for (const line of result.unusedExceptions) console.log(`  - ${line}`);
}
if (result.violations.length > 0) {
  console.error(`\n[deps:check] FAILED with ${result.violations.length} violation(s):`);
  for (const line of result.violations) console.error(`  - ${line}`);
  process.exit(1);
}
console.log('\n[deps:check] Passed: all packages come from the approved registry with integrity hashes and approved licences.');
