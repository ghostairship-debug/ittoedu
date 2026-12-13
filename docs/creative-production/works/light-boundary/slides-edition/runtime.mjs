import { readFile } from 'node:fs/promises';

const load = (name, binary) => readFile(new URL(name, import.meta.url), binary ? undefined : 'utf8');

export async function buildRuntime({ sceneIds, stateIds = {} }) {
  const [page, css, optics, renderer, motion, fibre, experiment, image] = await Promise.all([
    load('./runtime.html'),
    load('./runtime.css'),
    load('../src/optics.js'),
    load('../interface-lab/renderer.js'),
    load('./transition.js'),
    load('./fibre.js'),
    load('./experiment.js'),
    load('./assets/macro-edge.jpg', true),
  ]);
  return page
    .replace('/* __CSS__ */', () => css)
    .replace('/* __OPTICS__ */', () => optics)
    .replace('/* __RENDERER__ */', () => renderer)
    .replace('/* __MOTION__ */', () => motion.replace('__MACRO__', `data:image/jpeg;base64,${Buffer.from(image).toString('base64')}`))
    .replace('/* __FIBRE__ */', () => fibre)
    .replace('/* __EXPERIMENT__ */', () => experiment
      .replace('/* __SLIDES__ */ {}', () => JSON.stringify(sceneIds))
      .replace('/* __VARIANTS__ */ {}', () => JSON.stringify(stateIds)));
}
