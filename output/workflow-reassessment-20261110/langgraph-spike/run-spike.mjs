import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const directory = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(directory, '../../..');
async function run(args) {
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error('Prototype command exit ' + code)));
  });
}
try {
  await run([path.join(directory, 'spike.mjs')]);
  await run([path.join(root, 'node_modules/tsx/dist/cli.mjs'), path.join(directory, 'real-engine-fixture.ts')]);
} catch (error) { console.error(error); process.exitCode = 1; }
