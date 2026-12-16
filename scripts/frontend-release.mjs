#!/usr/bin/env node
// Frontend release management for the S3 + CloudFront SPA origin.
//
//   node scripts/frontend-release.mjs list
//   node scripts/frontend-release.mjs rollback --release <releaseId> [--with-config] [--dry-run]
//   node scripts/frontend-release.mjs prune [--keep 10] [--apply]
//
// Common options: --stack-name <name> (default $STACK_NAME or EventVotingPlatformStagingStack),
//                 --region <region>   (default $CDK_DEFAULT_REGION / $AWS_REGION or ap-south-1)
import {
  awsCapture,
  copyObject,
  deleteObjects,
  getStackOutputs,
  invalidate,
  listObjectKeys,
  putObjectText,
  readObjectText,
} from './lib/aws-cli.mjs';
import {
  ASSETS_PREFIX,
  CURRENT_RELEASE_KEY,
  DEFAULT_RELEASES_TO_KEEP,
  RELEASES_PREFIX,
  extractAssetReferences,
  extractReleaseIds,
  findMissingAssets,
  isValidReleaseId,
  parseReleaseManifest,
  planPrune,
  releaseKey,
} from './lib/frontend-release.mjs';

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { flags: new Set() };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument "${arg}".`);
    const name = arg.slice(2);
    if (['release', 'keep', 'stack-name', 'region'].includes(name)) {
      const value = rest[++i];
      if (!value || value.startsWith('--')) throw new Error(`--${name} requires a value.`);
      options[name] = value;
    } else {
      options.flags.add(name);
    }
  }
  return { command, options };
}

function usage() {
  console.log(
    'Usage: node scripts/frontend-release.mjs <list|rollback|prune> [--release <id>] [--with-config] [--keep <n>] [--apply] [--dry-run] [--stack-name <name>] [--region <region>]'
  );
}

function resolveTarget(options) {
  const stackName = options['stack-name'] || process.env.STACK_NAME || 'EventVotingPlatformStagingStack';
  const region = options.region || process.env.CDK_DEFAULT_REGION || process.env.AWS_REGION || 'ap-south-1';
  const outputs = getStackOutputs(stackName, region);
  const bucket = outputs.FrontendBucketName;
  const distributionId = outputs.CloudFrontDistributionId;
  if (!bucket || !distributionId) {
    throw new Error(`Stack ${stackName} (${region}) has no FrontendBucketName / CloudFrontDistributionId outputs.`);
  }
  return { stackName, region, bucket, distributionId };
}

function readCurrentReleaseId(bucket, region) {
  const text = readObjectText(bucket, CURRENT_RELEASE_KEY, region);
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    return isValidReleaseId(parsed.releaseId) ? parsed.releaseId : null;
  } catch {
    return null;
  }
}

function readManifest(bucket, releaseId, region) {
  const text = readObjectText(bucket, releaseKey(releaseId, 'manifest.json'), region);
  if (!text) throw new Error(`Release ${releaseId} has no manifest in s3://${bucket}/${RELEASES_PREFIX}.`);
  return parseReleaseManifest(text, releaseId);
}

function listReleases(target) {
  const ids = extractReleaseIds(listObjectKeys(target.bucket, RELEASES_PREFIX, target.region));
  const current = readCurrentReleaseId(target.bucket, target.region);
  if (ids.length === 0) {
    console.log(`No frontend releases recorded in s3://${target.bucket}/${RELEASES_PREFIX}.`);
    return;
  }
  console.log(`Frontend releases for ${target.stackName} (newest first):`);
  for (const id of ids) {
    const manifest = readManifest(target.bucket, id, target.region);
    const marker = id === current ? ' <- live' : '';
    const dirty = manifest.gitDirty ? ' (uncommitted changes)' : '';
    console.log(`  ${id}  git ${manifest.gitSha ?? 'unknown'}${dirty}  ${manifest.assets.length} assets${marker}`);
  }
}

function rollback(target, options) {
  const releaseId = options.release;
  if (!isValidReleaseId(releaseId)) throw new Error('rollback requires --release <releaseId> (see "list").');
  const dryRun = options.flags.has('dry-run');
  const withConfig = options.flags.has('with-config');

  const manifest = readManifest(target.bucket, releaseId, target.region);
  const missing = findMissingAssets(manifest, listObjectKeys(target.bucket, ASSETS_PREFIX, target.region));
  if (missing.length > 0) {
    throw new Error(
      `Release ${releaseId} references ${missing.length} asset(s) no longer in the bucket (e.g. ${missing[0]}). Restore them from S3 noncurrent versions before rolling back.`
    );
  }
  for (const file of withConfig ? ['index.html', 'config.json'] : ['index.html']) {
    if (readObjectText(target.bucket, releaseKey(releaseId, file), target.region) === null) {
      throw new Error(`Release ${releaseId} is missing its ${file} snapshot.`);
    }
  }

  const current = readCurrentReleaseId(target.bucket, target.region);
  console.log(`Rolling back ${target.stackName} frontend: ${current ?? 'unknown'} -> ${releaseId}`);
  console.log(`  All ${manifest.assets.length} assets of ${releaseId} are present.`);
  console.log(withConfig ? '  Restoring index.html and config.json.' : '  Restoring index.html (config.json stays on the current stack outputs).');
  if (dryRun) {
    console.log('Dry run: no changes made.');
    return;
  }

  copyObject(target.bucket, releaseKey(releaseId, 'index.html'), 'index.html', {
    region: target.region,
    contentType: 'text/html; charset=utf-8',
    cacheControl: 'no-store,max-age=0',
  });
  if (withConfig) {
    copyObject(target.bucket, releaseKey(releaseId, 'config.json'), 'config.json', {
      region: target.region,
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'no-store,max-age=0',
    });
  }
  putObjectText(
    target.bucket,
    CURRENT_RELEASE_KEY,
    JSON.stringify({ releaseId, activatedAt: new Date().toISOString(), activatedBy: 'rollback', previousReleaseId: current }, null, 2) + '\n',
    { region: target.region, contentType: 'application/json; charset=utf-8', cacheControl: 'no-store,max-age=0' }
  );
  invalidate(target.distributionId, ['/index.html', '/config.json']);
  console.log(`\nFrontend rolled back to ${releaseId}. Verify the app, then record the rollback in the release log.`);
}

function prune(target, options) {
  const keep = options.keep ? Number(options.keep) : DEFAULT_RELEASES_TO_KEEP;
  const apply = options.flags.has('apply');

  const releaseIds = extractReleaseIds(listObjectKeys(target.bucket, RELEASES_PREFIX, target.region));
  const currentReleaseId = readCurrentReleaseId(target.bucket, target.region);
  const newestFirst = [...releaseIds].sort().reverse();
  const candidateKeep = new Set([...newestFirst.slice(0, keep), currentReleaseId].filter(Boolean));
  const manifests = {};
  for (const id of candidateKeep) {
    if (releaseIds.includes(id)) manifests[id] = readManifest(target.bucket, id, target.region);
  }
  const liveIndex = awsCapture(['s3', 'cp', `s3://${target.bucket}/index.html`, '-', '--region', target.region]);

  const plan = planPrune({
    releaseIds,
    currentReleaseId,
    keep,
    manifests,
    existingAssetKeys: listObjectKeys(target.bucket, ASSETS_PREFIX, target.region),
    liveIndexAssetRefs: extractAssetReferences(liveIndex),
  });

  console.log(`Keeping ${plan.keepReleaseIds.length} release(s): ${plan.keepReleaseIds.join(', ')}`);
  console.log(`Pruning ${plan.pruneReleaseIds.length} release snapshot(s) and ${plan.pruneAssetKeys.length} unreferenced asset(s).`);
  for (const id of plan.pruneReleaseIds) console.log(`  release ${id}`);
  for (const key of plan.pruneAssetKeys) console.log(`  ${key}`);

  if (!apply) {
    console.log('\nDry run (default). Re-run with --apply to delete. Deleted objects stay recoverable as S3 noncurrent versions for 90 days.');
    return;
  }

  const releaseObjectKeys = listObjectKeys(target.bucket, RELEASES_PREFIX, target.region).filter((key) =>
    plan.pruneReleaseIds.some((id) => key.startsWith(`${RELEASES_PREFIX}${id}/`))
  );
  const toDelete = [...plan.pruneAssetKeys, ...releaseObjectKeys];
  if (toDelete.length > 0) deleteObjects(target.bucket, toDelete, target.region);
  console.log(`\nDeleted ${toDelete.length} object(s).`);
}

try {
  const { command, options } = parseArgs(process.argv.slice(2));
  if (!['list', 'rollback', 'prune'].includes(command)) {
    usage();
    process.exit(command ? 1 : 0);
  }
  if (command === 'rollback' && !isValidReleaseId(options.release)) {
    throw new Error('rollback requires --release <releaseId> (see "list").');
  }
  if (command === 'prune' && options.keep !== undefined && !(Number.isInteger(Number(options.keep)) && Number(options.keep) >= 1)) {
    throw new Error('--keep must be a positive integer.');
  }
  const target = resolveTarget(options);
  if (command === 'list') listReleases(target);
  else if (command === 'rollback') rollback(target, options);
  else prune(target, options);
} catch (error) {
  console.error(`[frontend-release] ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
