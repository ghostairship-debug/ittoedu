import path from 'node:path';
import { mkdir,readFile,writeFile } from 'node:fs/promises';

const dir = import.meta.dirname;
const previous = file => path.join(dir,'../../src',file);
const local = file => path.join(dir,file);
const sources = {
  OPTICS:previous('optics.js'), SPLITTER:previous('splitter.js'), VOYAGE:previous('voyage.js'), SCORE:previous('score.js'),
  ART:local('studio-art.js'), LIGHT:local('ink-motion.js'), PRINT:local('studio-print.js'), STUDIO:local('studio.js'),
};
const output = path.resolve(process.argv[2] ?? 'output/light-boundary-rework/studio.html');
let html = await readFile(local('studio.html'),'utf8');
for (const [marker,file] of Object.entries(sources)) {
  const script = await readFile(file,'utf8');
  html = html.replace('/* __'+marker+'__ */',()=>script);
}
await mkdir(path.dirname(output),{recursive:true});
await writeFile(output,html,'utf8');
console.log(output);
