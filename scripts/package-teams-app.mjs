#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const teamsDir = path.join(repoRoot, 'teams');
const distDir = path.join(teamsDir, 'dist');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(message) {
  console.error(`[package-teams-app] ERROR: ${message}`);
  process.exit(1);
}

function validateManifestStructure(manifest) {
  if (!manifest.manifestVersion) fail('manifestVersion is required.');
  if (!manifest.id) fail('id is required.');
  if (!manifest.icons?.color || !manifest.icons?.outline) fail('icons.color and icons.outline are required.');

  const colorPath = path.join(teamsDir, manifest.icons.color);
  const outlinePath = path.join(teamsDir, manifest.icons.outline);
  if (!fs.existsSync(colorPath)) fail(`Missing icon file: ${colorPath}`);
  if (!fs.existsSync(outlinePath)) fail(`Missing icon file: ${outlinePath}`);

  const activityTypes = (manifest.activities?.activityTypes ?? []).map((a) => a.type);
  for (const requiredType of ['pollPublished', 'pollReminder']) {
    if (!activityTypes.includes(requiredType)) {
      fail(`Missing required Teams activityType "${requiredType}" in manifest.json.`);
    }
  }

  const permsPath = path.join(teamsDir, 'entra-permissions.json');
  if (!fs.existsSync(permsPath)) fail(`Missing Entra permissions spec: ${permsPath}`);
  const perms = JSON.parse(fs.readFileSync(permsPath, 'utf8'));
  const scopes = (perms.requiredResourceAccess?.[0]?.resourceAccess ?? []).map((r) => r.value);
  for (const reqPerm of ['TeamsActivity.Send', 'TeamsAppInstallation.ReadForUser.All', 'User.Read.All']) {
    if (!scopes.includes(reqPerm)) {
      fail(`Missing required Graph permission "${reqPerm}" in entra-permissions.json.`);
    }
  }
}

const args = new Set(process.argv.slice(2));
const validateTemplateOnly = args.has('--validate-template');

const templatePath = path.join(teamsDir, 'manifest.json');
if (!fs.existsSync(templatePath)) {
  fail(`Teams manifest template not found at ${templatePath}`);
}

const rawTemplate = fs.readFileSync(templatePath, 'utf8');
const templateObj = JSON.parse(rawTemplate);
validateManifestStructure(templateObj);

if (validateTemplateOnly) {
  console.log('[package-teams-app] Template manifest, icons, and Entra permissions spec are valid.');
  process.exit(0);
}

const teamsAppId = process.env.TEAMS_APP_ID?.trim();
const entraAppClientId = (process.env.TEAMS_ENTRA_CLIENT_ID ?? process.env.ENTRA_CLIENT_ID)?.trim();
const publicAppUrlRaw = process.env.PUBLIC_APP_URL?.trim();
const organizationName = process.env.ORGANIZATION_NAME?.trim() || 'Internal IT';

if (!teamsAppId || !UUID_REGEX.test(teamsAppId)) {
  fail('TEAMS_APP_ID must be set to a valid UUID.');
}
if (!entraAppClientId || !UUID_REGEX.test(entraAppClientId)) {
  fail('TEAMS_ENTRA_CLIENT_ID (or ENTRA_CLIENT_ID) must be set to a valid UUID.');
}
if (!publicAppUrlRaw) {
  fail('PUBLIC_APP_URL must be set (e.g. https://staging.example.com).');
}

let parsedUrl;
try {
  parsedUrl = new URL(publicAppUrlRaw);
} catch {
  fail(`PUBLIC_APP_URL is not a valid URL: ${publicAppUrlRaw}`);
}
if (parsedUrl.protocol !== 'https:') {
  fail(`PUBLIC_APP_URL must use https:// for Microsoft Teams manifests (got ${parsedUrl.protocol}).`);
}

const publicAppUrl = publicAppUrlRaw.replace(/\/+$/, '');
const publicAppDomain = parsedUrl.host;

const renderedText = rawTemplate
  .replaceAll('{{TEAMS_APP_ID}}', teamsAppId)
  .replaceAll('{{ENTRA_APP_CLIENT_ID}}', entraAppClientId)
  .replaceAll('{{PUBLIC_APP_URL}}', publicAppUrl)
  .replaceAll('{{PUBLIC_APP_DOMAIN}}', publicAppDomain)
  .replaceAll('{{ORGANIZATION_NAME}}', organizationName);

if (/\{\{[^}]+\}\}/.test(renderedText)) {
  fail('Rendered Teams manifest still contains unresolved placeholders.');
}

const renderedManifest = JSON.parse(renderedText);
validateManifestStructure(renderedManifest);

fs.mkdirSync(distDir, { recursive: true });
const outManifestPath = path.join(distDir, 'manifest.json');
fs.writeFileSync(outManifestPath, JSON.stringify(renderedManifest, null, 2) + '\n', 'utf8');
fs.copyFileSync(path.join(teamsDir, 'color.png'), path.join(distDir, 'color.png'));
fs.copyFileSync(path.join(teamsDir, 'outline.png'), path.join(distDir, 'outline.png'));

const zipPath = path.join(distDir, 'eventvote-teams-app.zip');
if (fs.existsSync(zipPath)) {
  fs.rmSync(zipPath, { force: true });
}

if (process.platform === 'win32') {
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${outManifestPath}','${path.join(distDir, 'color.png')}','${path.join(distDir, 'outline.png')}' -DestinationPath '${zipPath}' -Force`,
    ],
    { stdio: 'inherit' }
  );
} else {
  execFileSync('zip', ['-j', zipPath, outManifestPath, path.join(distDir, 'color.png'), path.join(distDir, 'outline.png')], {
    stdio: 'inherit',
  });
}

console.log(`[package-teams-app] Built Teams app package: ${zipPath}`);
