const COPYLEFT_PATTERN = /\b(A?GPL|LGPL|SSPL|EUPL|OSL|CPAL|MPL|EPL|CDDL)\b/i;

/** Package name from a lockfile key such as `node_modules/a/node_modules/@scope/b`. */
export function packageNameFromLockKey(key) {
  const idx = key.lastIndexOf('node_modules/');
  return key.slice(idx + 'node_modules/'.length);
}

/**
 * Evaluates an SPDX expression against an allow-list. Supports OR, AND, WITH and parentheses
 * at a single nesting level, which covers every expression npm packages publish in practice.
 * Returns the satisfying licence(s) or null when the expression is not permitted.
 */
export function evaluateLicenseExpression(expression, allowed) {
  if (typeof expression !== 'string' || !expression.trim()) return null;
  const normalized = stripOuterParens(expression.trim());

  const orParts = splitTopLevel(normalized, 'OR');
  if (orParts.length > 1) {
    for (const part of orParts) {
      const result = evaluateLicenseExpression(part, allowed);
      if (result) return result;
    }
    return null;
  }

  const andParts = splitTopLevel(normalized, 'AND');
  if (andParts.length > 1) {
    const results = andParts.map((part) => evaluateLicenseExpression(part, allowed));
    return results.every(Boolean) ? results.join(' AND ') : null;
  }

  const id = normalized.split(/\s+WITH\s+/i)[0].trim();
  return allowed.has(id) ? id : null;
}

function stripOuterParens(expression) {
  if (!expression.startsWith('(') || !expression.endsWith(')')) return expression;
  let depth = 0;
  for (let i = 0; i < expression.length; i++) {
    if (expression[i] === '(') depth++;
    if (expression[i] === ')') depth--;
    if (depth === 0 && i < expression.length - 1) return expression;
  }
  return stripOuterParens(expression.slice(1, -1).trim());
}

function splitTopLevel(expression, operator) {
  const parts = [];
  let depth = 0;
  let current = '';
  const tokens = expression.split(/(\s+|\(|\))/).filter((t) => t !== '');
  for (const token of tokens) {
    if (token === '(') depth++;
    if (token === ')') depth--;
    if (depth === 0 && token.toUpperCase() === operator) {
      parts.push(current.trim());
      current = '';
    } else {
      current += token;
    }
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

function findException(policy, name, license) {
  return (policy.reviewedExceptions ?? []).find(
    (ex) => (ex.matchPrefix ? name.startsWith(ex.package) : name === ex.package) && ex.license === license
  );
}

/**
 * Checks every installed package in an npm v2/v3 lockfile for registry origin, integrity and licence.
 * Bundled packages (inBundle) are covered by their parent's integrity hash.
 */
export function checkLockfile(lockfile, policy) {
  if (!lockfile || ![2, 3].includes(lockfile.lockfileVersion) || typeof lockfile.packages !== 'object') {
    return { violations: ['package-lock.json must be lockfileVersion 2 or 3.'], exceptionsUsed: [], dualLicensed: [], packageCount: 0, unusedExceptions: [] };
  }

  const allowed = new Set(policy.allowedLicenses);
  const registries = policy.allowedRegistries ?? [];
  const violations = [];
  const exceptionsUsed = [];
  const dualLicensed = [];
  const usedExceptionKeys = new Set();
  let packageCount = 0;

  for (const [key, entry] of Object.entries(lockfile.packages)) {
    if (!key.includes('node_modules/') || entry.link) continue;
    packageCount++;
    const name = packageNameFromLockKey(key);
    const label = `${name}@${entry.version ?? 'unknown'}`;
    const prodReachable = !entry.dev;

    if (!entry.inBundle) {
      if (!entry.resolved || !registries.some((registry) => entry.resolved.startsWith(registry))) {
        violations.push(`${label}: resolved from a non-approved source (${entry.resolved ?? 'missing'}).`);
      }
      if (!entry.integrity || !/^sha512-/.test(entry.integrity)) {
        violations.push(`${label}: missing sha512 integrity hash in package-lock.json.`);
      }
    }

    const license = typeof entry.license === 'string' ? entry.license.trim() : '';
    if (!license) {
      violations.push(`${label}: licence is missing or unknown; requires IT Security review.`);
      continue;
    }

    const satisfied = evaluateLicenseExpression(license, allowed);
    if (satisfied) {
      if (satisfied !== license && /\bOR\b/i.test(license)) {
        dualLicensed.push(`${label}: "${license}" used under ${satisfied}`);
      }
      continue;
    }

    const exception = findException(policy, name, license);
    if (exception && (!exception.devOnly || !prodReachable)) {
      const exceptionKey = `${exception.package}|${exception.license}`;
      usedExceptionKeys.add(exceptionKey);
      let used = exceptionsUsed.find((item) => item.key === exceptionKey);
      if (!used) {
        used = { key: exceptionKey, package: exception.package, license, devOnly: Boolean(exception.devOnly), reason: exception.reason, matches: [] };
        exceptionsUsed.push(used);
      }
      used.matches.push(label);
      continue;
    }

    const kind = COPYLEFT_PATTERN.test(license) ? 'copyleft licence' : 'licence not on the allow-list';
    const scope = prodReachable ? 'runtime dependency' : 'dev dependency';
    const devOnlyNote = exception?.devOnly && prodReachable ? ' (approved exception is dev-only but package is now a runtime dependency)' : '';
    violations.push(`${label}: ${kind} "${license}" in ${scope}${devOnlyNote}; requires IT Security review.`);
  }

  const unusedExceptions = (policy.reviewedExceptions ?? [])
    .filter((ex) => !usedExceptionKeys.has(`${ex.package}|${ex.license}`))
    .map((ex) => `${ex.package} (${ex.license})`);

  return { violations, exceptionsUsed, dualLicensed, packageCount, unusedExceptions };
}
