import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendRoot = path.resolve(__dirname, '..');
const outDir = path.join(backendRoot, 'dist-lambda');

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, 'handlers'), { recursive: true });

const entryPoints = [
  path.join(backendRoot, 'src/handlers/api-handler.ts'),
  path.join(backendRoot, 'src/handlers/notification-worker.ts'),
  path.join(backendRoot, 'src/handlers/reminder-handler.ts'),
];

await build({
  entryPoints,
  outdir: path.join(outDir, 'handlers'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outExtension: { '.js': '.mjs' },
  sourcemap: true,
  minify: false,
  metafile: true,
  banner: {
    // Provide CJS require shim for any transitive dependency using dynamic require()
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});

// Mark artifact directory as ESM so Node.js 22 Lambda loads .mjs cleanly
fs.writeFileSync(
  path.join(outDir, 'package.json'),
  JSON.stringify({ name: '@eventvote/backend-lambda', private: true, type: 'module' }, null, 2) + '\n'
);

console.log(`Bundled ${entryPoints.length} standalone Lambda artifacts into ${outDir}`);
