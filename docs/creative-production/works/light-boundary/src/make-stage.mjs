import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const sourceRoot = import.meta.dirname;
const output = path.resolve(process.argv[2] ?? 'output/light-boundary-20261119/stage.html');
const modules = {
  OPTICS: 'optics.js',
  ART: 'stage-art.js',
  MOTION: 'light-motion.js',
  EXPERIMENT: 'experiment.js',
};

let html = await readFile(path.join(sourceRoot, 'stage.html'), 'utf8');
for (const [marker, filename] of Object.entries(modules)) {
  const source = await readFile(path.join(sourceRoot, filename), 'utf8');
  html = html.replace(`/* __${marker}__ */`, () => source);
}
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, html, 'utf8');
console.log(output);
