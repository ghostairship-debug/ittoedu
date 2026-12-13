import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const modules = {
  OPTICS: 'optics.js', ART: 'stage-art.js', SPLITTER: 'splitter.js', MOTION: 'light-motion.js',
  NEGATIVE: 'negative.js', SCORE: 'score.js', VOYAGE: 'voyage.js', APPARATUS: 'apparatus.js', EXPERIMENT: 'experiment.js',
};
const location = name => path.join(import.meta.dirname, name);
const output = path.resolve(process.argv[2] ?? 'output/light-boundary-production/stage.html');
let html = await readFile(location('stage.html'), 'utf8');
for (const [marker, file] of Object.entries(modules)) {
  const script = await readFile(location(file), 'utf8');
  html = html.replace('/* __' + marker + '__ */', () => script);
}
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, html, 'utf8');
console.log(output);
