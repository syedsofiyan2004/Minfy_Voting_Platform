/* global document, sessionStorage, getComputedStyle, CSS -- used inside page.evaluate() (browser context) */
// Drives the running local app (dev auth, in-memory fictional seed data) through the full
// event-handler and employee-voting journeys, asserts key behaviours, audits mobile layouts and
// writes screenshots to docs/screenshots/.
//
// Usage:   npm run dev            (in another terminal; backend :3001, frontend :5173)
//          npm run screenshots
//
// Requires a locally installed Chromium-based browser (Microsoft Edge or Google Chrome).
// Override with BROWSER_CHANNEL=chrome|msedge or BROWSER_PATH=<executable>.
// Only fictional seed data is used. Never point this at a real environment.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'docs', 'screenshots');
const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:3001';

const cliArgs = new Set(process.argv.slice(2));
const skipScreenshots = cliArgs.has('--no-screenshots') || cliArgs.has('--check-only');
const manageServers = cliArgs.has('--with-servers');

for (const url of [APP, API]) {
  if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url)) {
    throw new Error(`Refusing to run against non-local URL: ${url}`);
  }
}

if (!skipScreenshots) {
  mkdirSync(OUT, { recursive: true });
}

const failures = [];
const notes = [];
const check = (ok, message) => {
  if (ok) notes.push(`PASS ${message}`);
  else {
    failures.push(message);
    notes.push(`FAIL ${message}`);
  }
};

const apiGet = async (path, persona = 'handler-1') => {
  const res = await fetch(`${API}${path}`, { headers: { 'X-Dev-User': persona } });
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}`);
  return res.json();
};

async function launch() {
  const executablePath = process.env.BROWSER_PATH;
  if (executablePath) {
    return chromium.launch({ executablePath });
  }
  const channel = process.env.BROWSER_CHANNEL;
  if (channel) {
    return chromium.launch(channel === 'chromium' ? {} : { channel });
  }
  if (process.env.CI === 'true') {
    return chromium.launch();
  }
  return chromium.launch({ channel: 'msedge' });
}

function resolveBin(pkgDir, pkgName, binName) {
  const req = createRequire(join(pkgDir, 'package.json'));
  const pkgJsonPath = req.resolve(`${pkgName}/package.json`);
  const pkg = req(pkgJsonPath);
  const binRel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin[binName];
  return join(dirname(pkgJsonPath), binRel);
}

async function waitForUrl(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* still starting */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for local server at ${url}`);
}

async function startLocalServers() {
  const backendDir = join(ROOT, 'packages', 'backend');
  const frontendDir = join(ROOT, 'packages', 'frontend');
  const children = [
    spawn(process.execPath, [resolveBin(backendDir, 'tsx', 'tsx'), 'src/dev-server.ts'], {
      cwd: backendDir,
      stdio: 'ignore',
      env: { ...process.env, APP_ENV: 'development', AUTH_MODE: 'dev', MESSAGING_MODE: 'fake' },
    }),
    spawn(process.execPath, [resolveBin(frontendDir, 'vite', 'vite'), '--port', '5173', '--strictPort'], {
      cwd: frontendDir,
      stdio: 'ignore',
      env: process.env,
    }),
  ];

  const stop = () => {
    for (const child of children) {
      if (!child.killed) {
        child.kill();
      }
    }
  };

  try {
    await Promise.all([waitForUrl(`${API}/api/health`), waitForUrl(`${APP}/`)]);
    return stop;
  } catch (err) {
    stop();
    throw err;
  }
}

async function newContext(browser, kind, persona) {
  const context = await browser.newContext(
    kind === 'mobile'
      ? {
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 2,
          isMobile: true,
          hasTouch: true,
          reducedMotion: 'reduce',
        }
      : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' }
  );
  // Note: the function is serialised into the page, so it must not close over outer variables.
  await context.addInitScript(({ key, value }) => {
    try {
      if (value) sessionStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
  }, { key: 'eventvote.devPersona', value: persona });
  return context;
}

async function shot(page, name, { fullPage = false } = {}) {
  if (skipScreenshots) return;
  await page.waitForTimeout(250);
  if (fullPage) {
    // Grow the viewport instead of using Playwright's stitched full-page capture, which repeats
    // sticky headers/footers in the middle of the image.
    const original = page.viewportSize();
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: original.width, height: Math.min(Math.max(height, original.height), 2600) });
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(OUT, `${name}.png`) });
    await page.setViewportSize(original);
  } else {
    await page.screenshot({ path: join(OUT, `${name}.png`) });
  }
  console.log(`  captured ${name}.png`);
}
/** Returns overflowing elements wider than the viewport (a common mobile layout bug). */
async function horizontalOverflow(page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const bad = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > vw + 1 && getComputedStyle(el).position !== 'fixed') {
        // ignore elements inside an intentionally scrollable container
        let p = el.parentElement;
        let scrollable = false;
        while (p && p !== document.body) {
          const o = getComputedStyle(p).overflowX;
          if (o === 'auto' || o === 'scroll' || o === 'hidden') {
            scrollable = true;
            break;
          }
          p = p.parentElement;
        }
        if (!scrollable) bad.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)}`);
      }
    }
    return { scrollWidth: document.documentElement.scrollWidth, viewport: vw, offenders: bad.slice(0, 5) };
  });
}

/** Basic accessibility audit: names for controls/images, label wiring, heading structure, tap targets. */
async function a11yAudit(page, label, { checkTargets = 0 } = {}) {
  const result = await page.evaluate((minTarget) => {
    const issues = [];
    const accName = (el) =>
      (
        el.getAttribute('aria-label') ||
        el.getAttribute('aria-labelledby') && el.getAttribute('aria-labelledby').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ') ||
        el.textContent ||
        el.getAttribute('title') ||
        ''
      ).trim();
    for (const el of document.querySelectorAll('button, [role=button], a[href]')) {
      if (el.closest('[aria-hidden=true]') || el.hasAttribute('disabled') && !accName(el)) continue;
      if (!accName(el)) issues.push(`unnamed ${el.tagName.toLowerCase()}: ${el.outerHTML.slice(0, 90)}`);
    }
    for (const el of document.querySelectorAll('input:not([type=hidden]), select, textarea')) {
      const id = el.id;
      const hasLabel =
        el.getAttribute('aria-label') ||
        el.getAttribute('aria-labelledby') ||
        (id && document.querySelector(`label[for="${CSS.escape(id)}"]`)) ||
        el.closest('label');
      if (!hasLabel) issues.push(`unlabelled field: ${el.outerHTML.slice(0, 90)}`);
    }
    for (const img of document.querySelectorAll('img')) {
      if (!img.hasAttribute('alt')) issues.push(`img without alt: ${img.src.slice(0, 60)}`);
    }
    const h1s = document.querySelectorAll('h1').length;
    if (h1s !== 1) issues.push(`expected exactly one h1, found ${h1s}`);
    if (!document.title || document.title === 'Vite App') issues.push(`weak document title: "${document.title}"`);
    if (minTarget) {
      for (const el of document.querySelectorAll('button, a[href], input[type=checkbox], input[type=radio], [role=tab]')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (el.classList.contains('sr-only') || el.closest('.sr-only')) continue; // skip link: visible on focus only
        const target = el.closest('label') ?? el;
        const t = target.getBoundingClientRect();
        if (t.height < minTarget || t.width < minTarget) {
          issues.push(`small tap target (${Math.round(t.width)}x${Math.round(t.height)}): ${accName(el).slice(0, 40) || el.tagName}`);
        }
      }
    }
    return issues;
  }, checkTargets);
  check(result.length === 0, `a11y audit: ${label}${result.length ? ` -> ${result.slice(0, 4).join(' | ')}` : ''}`);
}

/** Resolves true if the element receives focus within a short window (focus moves are async). */
async function becomesFocused(locator, timeout = 2000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const focused = await locator
      .first()
      .evaluate((el) => el === document.activeElement)
      .catch(() => false);
    if (focused) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}
async function auditMobile(page, label) {
  const o = await horizontalOverflow(page);
  check(o.scrollWidth <= o.viewport + 1, `no horizontal overflow @390px: ${label}${o.offenders.length ? ` -> ${o.offenders.join(', ')}` : ''}`);
}

async function main() {
  const stopServers = manageServers ? await startLocalServers() : undefined;
  try {
    const events = (await apiGet('/api/events')).events;
    const townHall = events.find((e) => e.title === 'Annual Town Hall');
    if (!townHall) throw new Error('Seed data not found. Restart the dev servers to re-seed.');
    const polls = (await apiGet(`/api/events/${townHall.id}/polls`)).polls;
    const eoy = polls.find((p) => p.title === 'Employee of the Year');
    if (!eoy) throw new Error('Seed poll not found.');

    const browser = await launch();
    try {
      await journeys(browser, { townHall, eoy });
    } catch (err) {
      try {
        const { tmpdir } = await import('node:os');
        const file = join(tmpdir(), 'eventvote-capture-failure.png');
        await globalThis.__page?.screenshot({ path: file });
        console.error('Failure screenshot:', file);
      } catch {
        /* page already closed */
      }
      throw err;
    } finally {
      await browser.close();
    }
  } finally {
    stopServers?.();
  }

  console.log('\n' + notes.join('\n'));
  if (failures.length) {
    console.error(`\n${failures.length} check(s) failed.`);
    process.exit(1);
  }
  console.log(`\nAll ${notes.length} checks passed.`);
}

/* ------------------------------------------------------------------------------------------ */
/* Journeys                                                                                    */
/* ------------------------------------------------------------------------------------------ */

const NEW_EVENT_TITLE = 'Q1 Offsite 2027';
// Fictional roster: 3 valid rows (one without email but with an ID, one without a country code),
// 1 duplicate identity and 1 invalid phone number.
const ROSTER_CSV = [
  'employee_name,mobile_number,corporate_email,employee_id',
  'Sample Person One,+12025550111,sample.one@example.com,S-001',
  'Sample Person Two,2025550112,sample.two@example.com,S-002',
  'Sample Person Three,+12025550113,,S-003',
  'Duplicate Person,+12025550114,sample.one@example.com,S-004',
  'Invalid Phone,12,sample.five@example.com,S-005',
].join('\n');

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${new URL(r.url()).pathname}`));
  page.on('console', (m) => {
    // Resource-load console lines duplicate the response event above (which carries the URL).
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  return errors;
}

async function journeys(browser, ctx) {
  await handlerDesktop(browser, ctx);
  await voterMobile(browser, ctx);
  await handlerMobile(browser, ctx);
}

async function handlerDesktop(browser, { townHall, eoy }) {
  const context = await newContext(browser, 'desktop', 'handler-1');
  const page = await context.newPage();
  globalThis.__page = page;
  const errors = watchErrors(page);

  console.log('Desktop: events list');
  await page.goto(`${APP}/events`);
  await page.getByRole('heading', { level: 1, name: 'Events' }).waitFor();
  await page.locator('table').getByText('Annual Town Hall').waitFor();
  await shot(page, '01-events-list');
  await a11yAudit(page, 'events list');

  console.log('Desktop: create event');
  await page.getByRole('button', { name: 'Create event' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await dialog.getByRole('button', { name: 'Create event' }).click();
  await dialog.getByText(/enter an event title/i).waitFor();
  check(
    (await dialog.getByLabel(/^Event title/).getAttribute('aria-invalid')) === 'true',
    'create event: empty submit flags the title field (aria-invalid)'
  );
  check(
    await becomesFocused(dialog.getByLabel(/^Event title/)),
    'create event: focus moves to the first invalid field'
  );
  await shot(page, '19-create-event-validation');

  await dialog.getByLabel(/^Event title/).fill(NEW_EVENT_TITLE);
  await dialog.getByLabel(/^Description/).fill('Planning offsite for the platform group.');
  await dialog.getByLabel(/^Event date/).fill('2027-02-10T10:00');
  await dialog.getByLabel(/^Closing time/).fill('2027-02-12T18:00');
  await shot(page, '02-create-event-dialog');
  await dialog.getByRole('button', { name: 'Create event' }).click();
  await dialog.waitFor({ state: 'hidden' });

  const created = (await apiGet('/api/events')).events.find((e) => e.title === NEW_EVENT_TITLE);
  check(Boolean(created), 'create event: event persisted');
  if (!created) throw new Error('Event was not created.');
  const eventId = created.id;
  check(created.status === 'draft', 'create event: starts as draft');

  console.log('Desktop: event overview');
  await page.goto(`${APP}/events/${eventId}?tab=overview`);
  await page.getByRole('heading', { level: 1, name: NEW_EVENT_TITLE }).waitFor();
  await shot(page, '03-event-overview');
  await a11yAudit(page, 'event overview');

  console.log('Desktop: CSV import');
  await page.goto(`${APP}/events/${eventId}?tab=employees`);
  await page.getByRole('button', { name: 'Import CSV' }).first().click();
  const csv = page.getByRole('dialog');
  await csv.waitFor();
  await csv.getByLabel('CSV file').setInputFiles({
    name: 'roster.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(ROSTER_CSV),
  });
  const preview = csv.getByRole('region', { name: 'Import preview' });
  await preview.waitFor();
  await shot(page, '05-csv-import-preview');
  const importBtn = csv.getByRole('button', { name: /^Import 3 employees$/ });
  check(await importBtn.isVisible(), 'csv import: preview reports 3 valid rows (duplicate + invalid phone excluded)');
  await importBtn.click();
  await csv.waitFor({ state: 'hidden' });
  const roster = (await apiGet(`/api/events/${eventId}/employees`)).employees;
  check(roster.length === 3, `csv import: 3 employees stored (got ${roster.length})`);
  check(
    roster.some((e) => e.mobileNumber === '+12025550112'),
    'csv import: bare 10-digit number normalised with default country code'
  );

  await page.getByRole('searchbox').or(page.getByLabel('Search employees')).first().waitFor();
  await page.getByText('Sample Person One').first().waitFor();
  await shot(page, '04-employees-roster');
  await a11yAudit(page, 'employee roster');

  await page.getByRole('button', { name: 'Add employee' }).first().click();
  const addDialog = page.getByRole('dialog');
  await addDialog.waitFor();
  await addDialog.getByRole('button', { name: /^Add employee$/ }).click();
  check(
    (await addDialog.locator('[aria-invalid=true]').count()) > 0,
    'add employee: empty submit shows inline validation'
  );
  await page.keyboard.press('Escape');
  await addDialog.waitFor({ state: 'hidden' });

  console.log('Desktop: poll builder');
  await page.goto(`${APP}/events/${eventId}/polls/new`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByText(/enter the question voters will see/i).first().waitFor();
  check(
    (await page.getByRole('button', { name: 'Publish' }).count()) === 1,
    'poll builder: publishing an empty poll is blocked with inline errors'
  );
  await shot(page, '20-poll-builder-validation');

  await page.getByPlaceholder('Who should receive the Employee of the Year award?').fill('Where should we hold the offsite?');
  await page.getByLabel('Option 1', { exact: true }).fill('Lisbon');
  await page.getByLabel('Option 2', { exact: true }).fill('Prague');
  await page.getByLabel(/^Voting deadline/).fill('2027-02-11T12:00');
  await shot(page, '07-poll-builder', { fullPage: true });
  await a11yAudit(page, 'poll builder');

  await page.getByRole('button', { name: 'Preview' }).click();
  const previewDialog = page.getByRole('dialog');
  await previewDialog.getByText('Lisbon').waitFor();
  await shot(page, '08-poll-mobile-preview');
  await page.keyboard.press('Escape');
  await previewDialog.waitFor({ state: 'hidden' });

  await page.getByRole('button', { name: 'Publish' }).click();
  const confirm = page.getByRole('dialog');
  await confirm.getByText('Publish this poll?').waitFor();
  await shot(page, '21-publish-confirmation');
  await confirm.getByRole('button', { name: /^Publish/ }).click();
  await confirm.waitFor({ state: 'hidden' });

  const newPolls = (await apiGet(`/api/events/${eventId}/polls`)).polls;
  check(newPolls.length === 1, `publish: exactly one poll created (no duplicates), got ${newPolls.length}`);
  const newPoll = newPolls[0];
  check(newPoll?.status === 'active', 'publish: poll is active');
  const evAfter = (await apiGet(`/api/events/${eventId}`)).event;
  check(evAfter.status === 'active', 'publish: draft event activated by publishing');

  await page.goto(`${APP}/events/${eventId}/polls/${newPoll.id}/edit`);
  await page.getByText(/questions are locked after publishing/i).waitFor();
  await shot(page, '09-published-poll-settings', { fullPage: true });

  console.log('Desktop: results + reminders');
  await page.goto(`${APP}/events/${townHall.id}/polls/${eoy.id}/results`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await page.getByText(/Aggregate results only/i).waitFor();
  await shot(page, '10-poll-results');
  await a11yAudit(page, 'poll results');
  await page.getByRole('button', { name: 'Remind pending voters' }).first().click();
  const remind = page.getByRole('dialog');
  await remind.getByText(/pending/i).first().waitFor();
  await shot(page, '11-remind-pending-dialog');
  await page.keyboard.press('Escape');
  await remind.waitFor({ state: 'hidden' });

  console.log('Desktop: close event (auto-closes polls)');
  await page.goto(`${APP}/events`);
  await page.locator('table').getByText(NEW_EVENT_TITLE).waitFor();
  await page.getByRole('button', { name: `Actions for ${NEW_EVENT_TITLE}` }).click();
  await page.getByRole('menuitem', { name: 'Close event' }).click();
  const closeDialog = page.getByRole('dialog');
  await closeDialog.waitFor();
  await closeDialog.getByRole('button', { name: 'Close event' }).click();
  await closeDialog.waitFor({ state: 'hidden' });
  const closedEvent = (await apiGet(`/api/events/${eventId}`)).event;
  check(closedEvent.status === 'closed', 'close event: event is closed');
  const closedPolls = (await apiGet(`/api/events/${eventId}/polls`)).polls;
  check(closedPolls.every((p) => p.status === 'closed'), 'close event: active polls are closed automatically');

  check(errors.length === 0, `no console/page/API errors on handler desktop pages${errors.length ? `: ${[...new Set(errors)].join(' | ')}` : ''}`);
  await context.close();

  console.log('Desktop: employee blocked from management portal');
  const blockedCtx = await newContext(browser, 'desktop', 'emp-a');
  const blocked = await blockedCtx.newPage();
  globalThis.__page = blocked;
  await blocked.goto(`${APP}/events`);
  await blocked.getByText(/Signed in as/).waitFor();
  await shot(blocked, '18-employee-blocked-from-portal');
  await blockedCtx.close();
}

async function voterMobile(browser, { townHall, eoy }) {
  console.log('Mobile: employee voting');
  const pending = (await apiGet(`/api/events/${townHall.id}/polls/${eoy.id}/results`)).report.pendingVoters.map(
    (v) => v.employeeName
  );
  if (!pending.includes('Example Employee A') || !pending.includes('Example Employee B')) {
    throw new Error('Seed poll already has votes from Employee A/B. Restart the dev servers to re-seed, then re-run.');
  }

  const context = await newContext(browser, 'mobile', null);
  const page = await context.newPage();
  globalThis.__page = page;
  const errors = watchErrors(page);

  await page.goto(`${APP}/vote/${eoy.id}`);
  await page.getByRole('heading', { level: 1, name: 'Sign in to vote' }).waitFor();
  await shot(page, '12-vote-identity-picker');
  await auditMobile(page, 'vote: sign in');
  await a11yAudit(page, 'vote: sign in', { checkTargets: 32 });

  await page.getByRole('button', { name: 'Unlisted Employee' }).click();
  await page.getByRole('heading', { level: 1, name: 'Not eligible for this event' }).waitFor();
  await shot(page, '13-vote-not-eligible');
  await auditMobile(page, 'vote: not eligible');

  // Employee A is the nominee: their own option must be disabled.
  await page.getByRole('button', { name: 'Example Employee A' }).click();
  const selfRadio = page.getByRole('radio', { name: /Example Employee A/ });
  await selfRadio.waitFor();
  check(await selfRadio.isDisabled(), 'vote: the voter cannot select their own option');
  await shot(page, '14-vote-self-option-disabled');
  await auditMobile(page, 'vote: ballot');
  await a11yAudit(page, 'vote: ballot', { checkTargets: 32 });

  // Employee B votes: validation first, then a real ballot.
  await page.getByRole('button', { name: 'Example Employee B' }).click();
  await page.getByRole('radio', { name: /Example Employee A/ }).waitFor();
  await page.getByRole('button', { name: 'Submit vote' }).click();
  await page.getByText(/choose an option to continue/i).waitFor();
  check(
    await becomesFocused(page.getByRole('radio').first()),
    'vote: submitting an unanswered ballot focuses the first unanswered question'
  );
  await shot(page, '22-vote-validation-error');

  await page.getByRole('radio', { name: /Example Employee A/ }).check();
  await page.getByLabel(/^Reason/).fill('Always willing to help the team.');
  await shot(page, '15-vote-option-selected');
  await auditMobile(page, 'vote: option selected');

  await page.getByRole('button', { name: 'Submit vote' }).click();
  await page.getByRole('heading', { level: 1, name: 'Vote recorded' }).waitFor();
  check(
    await becomesFocused(page.getByRole('heading', { level: 1, name: 'Vote recorded' })),
    'vote: focus moves to the confirmation heading for screen readers'
  );
  await shot(page, '16-vote-recorded');
  await auditMobile(page, 'vote: recorded');

  const after = (await apiGet(`/api/events/${townHall.id}/polls/${eoy.id}/results`)).report;
  check(after.ballotCount === 2, `vote: ballot count incremented to 2 (got ${after.ballotCount})`);

  // Employee C voted in the seed data: a repeat vote is prevented.
  await page.getByRole('button', { name: 'Example Employee C' }).click();
  await page.getByRole('heading', { level: 1, name: 'You have already voted' }).waitFor();
  await shot(page, '17-vote-already-recorded');
  await auditMobile(page, 'vote: already voted');

  check(errors.length === 0, `no console/page/API errors on the voter flow${errors.length ? `: ${[...new Set(errors)].join(' | ')}` : ''}`);
  await context.close();
}

async function handlerMobile(browser, { townHall, eoy }) {
  console.log('Mobile: handler pages');
  const context = await newContext(browser, 'mobile', 'handler-1');
  const page = await context.newPage();
  globalThis.__page = page;
  const errors = watchErrors(page);

  await page.goto(`${APP}/events`);
  await page.getByRole('heading', { level: 1, name: 'Events' }).waitFor();
  await page.getByRole('link', { name: 'Annual Town Hall' }).waitFor();
  await shot(page, '23-mobile-events-list');
  await auditMobile(page, 'events list');
  await a11yAudit(page, 'mobile events list', { checkTargets: 24 });

  await page.getByRole('button', { name: 'Open navigation menu' }).click();
  await page.getByRole('link', { name: 'Settings' }).waitFor();
  await shot(page, '24-mobile-navigation');
  await page.keyboard.press('Escape');

  await page.goto(`${APP}/events/${townHall.id}?tab=employees`);
  await page.getByRole('heading', { level: 1, name: 'Annual Town Hall' }).waitFor();
  await page.getByText('Example Employee A').and(page.locator(':visible')).first().waitFor();
  await shot(page, '25-mobile-event-employees');
  await auditMobile(page, 'event employees');

  await page.goto(`${APP}/events/${townHall.id}?tab=polls`);
  await page.getByRole('heading', { level: 1, name: 'Annual Town Hall' }).waitFor();
  await auditMobile(page, 'event polls');

  await page.goto(`${APP}/events/${townHall.id}/polls/new`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await shot(page, '26-mobile-poll-builder');
  await auditMobile(page, 'poll builder');
  await a11yAudit(page, 'mobile poll builder', { checkTargets: 24 });

  await page.goto(`${APP}/events/${townHall.id}/polls/${eoy.id}/results`);
  await page.getByText(/Aggregate results only/i).waitFor();
  await shot(page, '27-mobile-results');
  await auditMobile(page, 'poll results');

  check(errors.length === 0, `no console/page/API errors on handler mobile pages${errors.length ? `: ${[...new Set(errors)].join(' | ')}` : ''}`);
  await context.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
