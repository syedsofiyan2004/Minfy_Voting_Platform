import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const awsBin = process.platform === 'win32' ? 'aws.exe' : 'aws';

/** Runs an AWS CLI command with inherited output (for long-running uploads). */
export function awsRun(args) {
  console.log(`\n> aws ${args.join(' ')}`);
  execFileSync(awsBin, args, { stdio: 'inherit' });
}

/** Runs an AWS CLI command and returns stdout. */
export function awsCapture(args) {
  return execFileSync(awsBin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 });
}

export function awsJson(args) {
  const out = awsCapture([...args, '--output', 'json']).trim();
  return out ? JSON.parse(out) : null;
}

export function getStackOutputs(stackName, region) {
  const outputs = awsJson([
    'cloudformation',
    'describe-stacks',
    '--stack-name',
    stackName,
    '--region',
    region,
    '--query',
    'Stacks[0].Outputs',
  ]);
  return Object.fromEntries((outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]));
}

export function listObjectKeys(bucket, prefix, region) {
  return (
    awsJson([
      's3api',
      'list-objects-v2',
      '--bucket',
      bucket,
      '--prefix',
      prefix,
      '--region',
      region,
      '--query',
      'Contents[].Key',
    ]) ?? []
  );
}

/** Reads an S3 object as UTF-8 text, or returns null when it does not exist. */
export function readObjectText(bucket, key, region) {
  try {
    return awsCapture(['s3', 'cp', `s3://${bucket}/${key}`, '-', '--region', region, '--only-show-errors']);
  } catch {
    return null;
  }
}

/** Uploads a UTF-8 string as an S3 object with explicit cache and content-type headers. */
export function putObjectText(bucket, key, body, { region, contentType, cacheControl }) {
  const tmp = path.join(os.tmpdir(), `eventvote-upload-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, body, 'utf8');
  try {
    awsRun([
      's3',
      'cp',
      tmp,
      `s3://${bucket}/${key}`,
      '--cache-control',
      cacheControl,
      '--content-type',
      contentType,
      '--region',
      region,
      '--only-show-errors',
    ]);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Server-side copy that replaces metadata so cache headers are always explicit. */
export function copyObject(bucket, sourceKey, targetKey, { region, contentType, cacheControl }) {
  awsRun([
    's3',
    'cp',
    `s3://${bucket}/${sourceKey}`,
    `s3://${bucket}/${targetKey}`,
    '--metadata-directive',
    'REPLACE',
    '--cache-control',
    cacheControl,
    '--content-type',
    contentType,
    '--region',
    region,
    '--only-show-errors',
  ]);
}

export function deleteObjects(bucket, keys, region) {
  for (let i = 0; i < keys.length; i += 1000) {
    const batch = keys.slice(i, i + 1000);
    const payload = path.join(os.tmpdir(), `eventvote-delete-${process.pid}-${Date.now()}.json`);
    fs.writeFileSync(payload, JSON.stringify({ Objects: batch.map((Key) => ({ Key })), Quiet: true }), 'utf8');
    try {
      awsRun(['s3api', 'delete-objects', '--bucket', bucket, '--delete', `file://${payload}`, '--region', region]);
    } finally {
      fs.rmSync(payload, { force: true });
    }
  }
}

export function invalidate(distributionId, paths) {
  awsRun(['cloudfront', 'create-invalidation', '--distribution-id', distributionId, '--paths', ...paths]);
}
