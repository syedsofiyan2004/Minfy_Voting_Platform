#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const infraDir = path.join(repoRoot, 'packages', 'infra');
const frontendDistDir = path.join(repoRoot, 'packages', 'frontend', 'dist');

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run') || args.has('--synth-only');
const skipBuild = args.has('--skip-build');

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
  }
}

// Step 1: Build shared, backend (+ esbuild Lambda bundles), frontend, and infra
if (!skipBuild) {
  run(npmBin, ['run', 'build'], { env: deployEnv });
}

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
    ['cdk', 'deploy', stackName, '--require-approval', 'broadening', '--outputs-file', outputsFile],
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

  // Upload hashed frontend assets with long-lived immutable cache headers
  const assetsDir = path.join(frontendDistDir, 'assets');
  if (fs.existsSync(assetsDir)) {
    run(awsBin, [
      's3',
      'sync',
      assetsDir,
      `s3://${bucketName}/assets`,
      '--delete',
      '--cache-control',
      'public,max-age=31536000,immutable',
      '--region',
      region,
    ]);
  }

  // Upload index.html with no-store so new releases take effect immediately
  run(awsBin, [
    's3',
    'cp',
    path.join(frontendDistDir, 'index.html'),
    `s3://${bucketName}/index.html`,
    '--cache-control',
    'no-store,max-age=0',
    '--content-type',
    'text/html; charset=utf-8',
    '--region',
    region,
  ]);

  // Write and upload runtime /config.json generated from stack outputs
  const configFile = path.join(os.tmpdir(), `eventvote-${stage}-config-${Date.now()}.json`);
  try {
    // Validate JSON syntax before uploading
    const parsedConfig = JSON.parse(runtimeConfigJson);
    fs.writeFileSync(configFile, JSON.stringify(parsedConfig, null, 2) + '\n', 'utf8');
    run(awsBin, [
      's3',
      'cp',
      configFile,
      `s3://${bucketName}/config.json`,
      '--cache-control',
      'no-store,max-age=0',
      '--content-type',
      'application/json; charset=utf-8',
      '--region',
      region,
    ]);
  } finally {
    fs.rmSync(configFile, { force: true });
  }

  // Step 5: Invalidate CloudFront entrypoints
  run(awsBin, [
    'cloudfront',
    'create-invalidation',
    '--distribution-id',
    distributionId,
    '--paths',
    '/index.html',
    '/config.json',
  ]);

  // Step 6: Post-deploy health verification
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
  console.log(`  Cognito Callback URL:   ${outputs.CognitoCallbackUrl ?? `${cloudFrontUrl}/auth/callback`}`);
  console.log(`  Entra Redirect URI:     ${outputs.EntraOidcRedirectUri}`);
  console.log(`  WhatsApp Webhook:       ${outputs.WhatsAppWebhookUrl}`);
  console.log(`  Entra Secret ARN:       ${outputs.EntraOidcSecretArn}`);
  console.log(`  WhatsApp Secret ARN:    ${outputs.WhatsAppSecretArn}`);
  console.log(`  Teams Secret ARN:       ${outputs.TeamsSecretArn}`);
} finally {
  fs.rmSync(outputsFile, { force: true });
}
