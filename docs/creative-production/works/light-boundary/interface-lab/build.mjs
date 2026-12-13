import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = import.meta.dirname;
const destination = path.resolve(process.argv[2] ?? 'output/commercial-works-20261121/glass-source/interface-lab.html');
const [template, styles, optics, renderer, lab, hero] = await Promise.all([
  readFile(path.join(root, 'stage.html'), 'utf8'),
  readFile(path.join(root, 'style.css'), 'utf8'),
  readFile(path.join(root, '../src/optics.js'), 'utf8'),
  readFile(path.join(root, 'renderer.js'), 'utf8'),
  readFile(path.join(root, 'lab.js'), 'utf8'),
  readFile(path.join(root, 'assets/hero.webp')),
]);
const page = template
  .replace('/* __STYLES__ */', () => styles)
  .replace('/* __OPTICS__ */', () => optics)
  .replace('/* __RENDERER__ */', () => renderer)
  .replace('/* __LAB__ */', () => lab)
  .replace('__HERO__', () => `data:image/webp;base64,${hero.toString('base64')}`);
await mkdir(path.dirname(destination), { recursive: true });
await writeFile(destination, page, 'utf8');
console.log(destination);
