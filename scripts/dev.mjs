// Starts the backend API and the frontend dev server side by side.
// Runs Node and each tool's JS entry point directly (no cmd.exe / shell),
// so it works even when cmd.exe is not on PATH (common in Windows sandboxes).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function resolveBin(pkgDir, pkgName, binName) {
  const req = createRequire(path.join(pkgDir, 'package.json'));
  const pkgJsonPath = req.resolve(`${pkgName}/package.json`);
  const pkg = req(pkgJsonPath);
  const binRel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin[binName];
  return path.join(path.dirname(pkgJsonPath), binRel);
}

const backendDir = path.join(root, 'packages', 'backend');
const frontendDir = path.join(root, 'packages', 'frontend');

const tasks = [
  {
    name: 'api',
    color: '\x1b[34m',
    cwd: backendDir,
    args: [resolveBin(backendDir, 'tsx', 'tsx'), 'watch', 'src/dev-server.ts'],
  },
  {
    name: 'web',
    color: '\x1b[32m',
    cwd: frontendDir,
    args: [resolveBin(frontendDir, 'vite', 'vite')],
  },
];

const children = [];
let exiting = false;

for (const task of tasks) {
  const child = spawn(process.execPath, task.args, {
    cwd: task.cwd,
    stdio: ['inherit', 'pipe', 'pipe'],
    env: process.env,
  });
  const prefix = `${task.color}[${task.name}]\x1b[0m `;
  const pipeOut = (stream, target) => {
    let buf = '';
    stream.on('data', (chunk) => {
      buf += chunk.toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const line of lines) target.write(`${prefix}${line}\n`);
    });
  };
  pipeOut(child.stdout, process.stdout);
  pipeOut(child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (!exiting) {
      console.error(`${prefix}exited with code ${code}. Stopping the other process.`);
      shutdown(code ?? 1);
    }
  });
  children.push(child);
}

function shutdown(code) {
  exiting = true;
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
