#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { putObjectText } from './lib/aws-cli.mjs';
import {
  CURRENT_RELEASE_KEY,
  buildReleaseManifest,
  createReleaseId,
  listDistAssetKeys,
  releaseKey,
} from './lib/frontend-release.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const infraDir = path.join(repoRoot, 'packages', 'infra');
const frontendDistDir = path.join(repoRoot, 'packages', 'frontend', 'dist');

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run') || args.has('--synth-only');
const skipBuild = args.has('--skip-build');
const allowDirty = args.has('--allow-dirty');
// Only after the infrastructure diff has been reviewed (checklist gate G6); the CDK CLI cannot
// prompt for IAM-broadening approval without a TTY.
const approveReviewedDiff = args.has('--approve-reviewed-diff');

const stage = process.env.STAGE || 'staging';
const stackName = process.env.STACK_NAME || 'EventVotingPlatformStagingStack';
const region = process.env.CDK_DEFAULT_REGION || process.env.AWS_REGION || 'ap-south-1';

const isWindows = process.platform === 'win32';
const npmBin = isWindows ? 'npm.cmd' : 'npm';
const npxBin = isWindows ? 'npx.cmd' : 'npx';
const awsBin = isWindows ? 'aws.exe' : 'aws';

function run(bin, binArgs, options = {}) {
  console.log(`\n[deploy-staging] > ${bin} ${binArgs.join(' ')}`);
  execFileSync(bin, binArgs, {
    cwd: options.cwd ?? repoRoot,
    env: options.env ?? process.env,
    stdio: 'inherit',
    shell: isWindows && bin.endsWith('.cmd'),
  });
}

function readGitState() {
  try {
    const sha = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
    const dirty =
      execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: repoRoot, encoding: 'utf8' }).trim() !== '';
    return { sha, dirty };
  } catch {
    return { sha: null, dirty: true };
  }
}

function assertNonPlaceholder(name, value) {
  if (!value || /<[^>]+>/.test(value)) {
    console.error(`[deploy-staging] ERROR: Required environment variable ${name} is missing or still a placeholder.`);
    process.exit(1);
  }
}

const deployEnv = {
  ...process.env,
  STAGE: stage,
  STACK_NAME: stackName,
  CDK_DEFAULT_REGION: region,
};

const git = readGitState();

if (dryRun) {
  deployEnv.CDK_DEFAULT_ACCOUNT = deployEnv.CDK_DEFAULT_ACCOUNT || '123456789012';
  console.log(`[deploy-staging] Running DRY-RUN (build + CDK synth) for stack ${stackName} (${stage}, ${region})`);
} else {
  assertNonPlaceholder('CDK_DEFAULT_ACCOUNT', deployEnv.CDK_DEFAULT_ACCOUNT);
  assertNonPlaceholder('COGNITO_DOMAIN_PREFIX', deployEnv.COGNITO_DOMAIN_PREFIX);
  const hasAnyEntra = Boolean(deployEnv.ENTRA_TENANT_ID || deployEnv.ENTRA_CLIENT_ID || deployEnv.ENTRA_OIDC_SECRET_ARN);
  if (hasAnyEntra) {
    assertNonPlaceholder('ENTRA_TENANT_ID', deployEnv.ENTRA_TENANT_ID);
    assertNonPlaceholder('ENTRA_CLIENT_ID', deployEnv.ENTRA_CLIENT_ID);
    assertNonPlaceholder('ENTRA_OIDC_SECRET_ARN', deployEnv.ENTRA_OIDC_SECRET_ARN);
  } else {
    console.warn(
      '[deploy-staging] WARNING: Microsoft Entra ID federation is not configured. Only Cognito-native users created by an administrator will be able to sign in.'
    );
  }
  // The CDK CLI targets the account of the active AWS credentials, not CDK_DEFAULT_ACCOUNT.
  let callerAccount;
  try {
    callerAccount = execFileSync(awsBin, ['sts', 'get-caller-identity', '--query', 'Account', '--output', 'text'], {
      encoding: 'utf8',
    }).trim();
  } catch {
    console.error('[deploy-staging] ERROR: Unable to resolve the active AWS identity (aws sts get-caller-identity). Sign in to the staging account first.');
    process.exit(1);
  }
  if (callerAccount !== deployEnv.CDK_DEFAULT_ACCOUNT) {
    console.error(
      `[deploy-staging] ERROR: Active AWS credentials belong to account ${callerAccount}, but CDK_DEFAULT_ACCOUNT is ${deployEnv.CDK_DEFAULT_ACCOUNT}. Switch credentials (e.g. AWS_PROFILE) before deploying.`
    );
    process.exit(1);
  }
  if (!approveReviewedDiff && !process.stdin.isTTY) {
    console.error(
      '[deploy-staging] ERROR: No interactive terminal, so CDK cannot ask for IAM change approval. Review `npx cdk diff` first, then re-run with --approve-reviewed-diff.'
    );
    process.exit(1);
  }
  if (git.dirty && !allowDirty) {
    console.error(
      '[deploy-staging] ERROR: Tracked files have uncommitted changes. Commit them so the release is traceable to a Git revision, or pass --allow-dirty.'
    );
    process.exit(1);
  }
}

// Step 1: Build shared, backend (+ esbuild Lambda bundles), frontend, and infra
if (!skipBuild) {
  run(npmBin, ['run', 'build'], { env: deployEnv });
}

const releaseCreatedAt = new Date();
const releaseId = createReleaseId(releaseCreatedAt, git.sha);
const releaseManifest = buildReleaseManifest({
  releaseId,
  createdAt: releaseCreatedAt.toISOString(),
  gitSha: git.sha,
  gitDirty: git.dirty,
  stage,
  stackName,
  assets: listDistAssetKeys(frontendDistDir),
});
console.log(`[deploy-staging] Frontend release ${releaseId}: ${releaseManifest.assets.length} hashed assets.`);

// Step 2: Synthesize CDK stack
run(npxBin, ['cdk', 'synth', stackName], { cwd: infraDir, env: deployEnv });

if (dryRun) {
  console.log(`\n[deploy-staging] Dry-run succeeded: CloudFormation template synthesized for ${stackName}.`);
  process.exit(0);
}

// Step 3: Deploy CDK stack and capture outputs
const outputsFile = path.join(os.tmpdir(), `eventvote-${stage}-outputs-${Date.now()}.json`);
try {
  run(
    npxBin,
    ['cdk', 'deploy', stackName, '--require-approval', approveReviewedDiff ? 'never' : 'broadening', '--outputs-file', outputsFile],
    { cwd: infraDir, env: deployEnv }
  );

  const allOutputs = JSON.parse(fs.readFileSync(outputsFile, 'utf8'));
  const outputs = allOutputs[stackName];
  if (!outputs) {
    throw new Error(`Expected stack outputs for "${stackName}" in ${outputsFile}`);
  }

  const bucketName = outputs.FrontendBucketName;
  const distributionId = outputs.CloudFrontDistributionId;
  const runtimeConfigJson = outputs.FrontendRuntimeConfig;
  const cloudFrontUrl = outputs.CloudFrontUrl;

  if (!bucketName || !distributionId || !runtimeConfigJson || !cloudFrontUrl) {
    throw new Error('Missing required CDK outputs (FrontendBucketName, CloudFrontDistributionId, FrontendRuntimeConfig, CloudFrontUrl).');
  }

  // Step 4: Upload root static files (e.g. favicon.svg) excluding index.html, config.json, and assets/
  for (const entry of fs.readdirSync(frontendDistDir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name === 'index.html' || entry.name === 'config.json') continue;
    run(awsBin, [
      's3',
      'cp',
      path.join(frontendDistDir, entry.name),
      `s3://${bucketName}/${entry.name}`,
      '--cache-control',
      'public,max-age=86400',
      '--region',
      region,
    ]);
  }

  // Upload hashed frontend assets with long-lived immutable cache headers. Previous releases'
  // assets are deliberately kept (no --delete): open sessions still lazy-load their route chunks
  // and rollback only has to restore index.html. Old assets are removed by `frontend-release prune`.
  const assetsDir = path.join(frontendDistDir, 'assets');
  if (fs.existsSync(assetsDir)) {
    run(awsBin, [
      's3',
      'sync',
      assetsDir,
      `s3://${bucketName}/assets`,
      '--cache-control',
      'public,max-age=31536000,immutable',
      '--region',
      region,
    ]);
  }

  // Validate runtime /config.json generated from stack outputs before uploading anything that references it
  const configBody = JSON.stringify(JSON.parse(runtimeConfigJson), null, 2) + '\n';
  const indexBody = fs.readFileSync(path.join(frontendDistDir, 'index.html'), 'utf8');
  const noStore = { region, cacheControl: 'no-store,max-age=0' };
  const html = { ...noStore, contentType: 'text/html; charset=utf-8' };
  const json = { ...noStore, contentType: 'application/json; charset=utf-8' };

  // Step 5: Snapshot this release so it can be restored with `npm run frontend:rollback`
  putObjectText(bucketName, releaseKey(releaseId, 'index.html'), indexBody, html);
  putObjectText(bucketName, releaseKey(releaseId, 'config.json'), configBody, json);
  putObjectText(bucketName, releaseKey(releaseId, 'manifest.json'), JSON.stringify(releaseManifest, null, 2) + '\n', json);

  // Step 6: Activate the release: index.html and config.json with no-store so it takes effect immediately
  putObjectText(bucketName, 'index.html', indexBody, html);
  putObjectText(bucketName, 'config.json', configBody, json);
  putObjectText(
    bucketName,
    CURRENT_RELEASE_KEY,
    JSON.stringify({ releaseId, activatedAt: new Date().toISOString(), activatedBy: 'deploy-staging' }, null, 2) + '\n',
    json
  );

  // Step 7: Invalidate CloudFront entrypoints
  run(awsBin, [
    'cloudfront',
    'create-invalidation',
    '--distribution-id',
    distributionId,
    '--paths',
    '/index.html',
    '/config.json',
  ]);

  // Step 8: Post-deploy health verification
  const healthUrl = `${cloudFrontUrl.replace(/\/+$/, '')}/api/health`;
  console.log(`\n[deploy-staging] Checking health endpoint: ${healthUrl}`);
  const healthRes = await fetch(healthUrl);
  if (!healthRes.ok) {
    throw new Error(`Health check failed with HTTP ${healthRes.status}`);
  }
  const healthBody = await healthRes.json();
  console.log('[deploy-staging] Health check passed:', JSON.stringify(healthBody));

  console.log('\n[deploy-staging] Staging deployment complete.');
  console.log(`  App URL:                ${cloudFrontUrl}`);
  console.log(`  Frontend release:       ${releaseId}`);
  console.log(`  Cognito Callback URL:   ${outputs.CognitoCallbackUrl ?? `${cloudFrontUrl}/auth/callback`}`);
  console.log(`  Entra federation:       ${outputs.EntraFederation ?? 'unknown'}`);
  console.log(`  Entra Redirect URI:     ${outputs.EntraOidcRedirectUri}`);
  console.log(`  WhatsApp Webhook:       ${outputs.WhatsAppWebhookUrl}`);
  console.log(`  Entra Secret ARN:       ${outputs.EntraOidcSecretArn ?? '(not configured)'}`);
  console.log(`  WhatsApp Secret ARN:    ${outputs.WhatsAppSecretArn}`);
  console.log(`  Teams Secret ARN:       ${outputs.TeamsSecretArn}`);
  console.log('\n  List frontend releases:  npm run frontend:releases');
  console.log('  Roll back the frontend:  npm run frontend:rollback -- --release <previous-release-id>');
} finally {
  fs.rmSync(outputsFile, { force: true });
}
