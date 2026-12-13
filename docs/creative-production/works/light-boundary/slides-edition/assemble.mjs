import assert from 'node:assert/strict';
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { withOfficialHost } from '../../earthrise/src/gateway.mjs';

const defaultDesignSize = { width: 1600, height: 900 };
const background = '#0a0e12';

function frame({ x, y, width, height }) {
  return { width, height, transform: [1, 0, 0, 1, x, y] };
}

function nativeObject({ type, label, text, x, y, width, height, appearance, fill, to }, pages) {
  const object = { label, x, y, width, height, appearance };
  if (to) {
    const destination = pages[to];
    assert(destination, `Unknown destination ${to}`);
    object.click = { action: 'location-go', value: destination.target };
  }
  switch (type) {
    case 'text': return { ...object, kind: 'text', text };
    case 'shape': return { ...object, kind: 'shape', shapeType: 'rectangle', appearance: {
      fillColor: fill, fillOpacity: 1, borderWidth: 0, ...appearance,
    } };
    default: throw new Error(`Unknown native object type ${type}`);
  }
}

async function prepareImages(scenes, sourceRoot, inputRoot) {
  const objects = scenes.flatMap(scene => [scene, ...(scene.states ?? [])].flatMap(part => part.objects ?? []));
  const files = [...new Set(objects.filter(object => object.type === 'image').map(object => object.from))];
  const images = new Map();
  for (const [index, file] of files.entries()) {
    const original = path.resolve(sourceRoot, file);
    const staged = path.join(inputRoot, `${index + 1}-${path.basename(original)}`);
    await copyFile(original, staged);
    images.set(file, staged);
  }
  return images;
}

async function paintObjects(call, objects, target, label, pages, images) {
  const operations = objects.map(object => object.type === 'image'
    ? { name: 'media.insert', input: { source: images.get(object.from), fit: object.fit ?? 'cover', frame: frame(object) } }
    : { name: 'object.insert', input: nativeObject(object, pages) });
  if (!operations.length) return [];
  const { products } = await call('batch', { target, operations }, `${label}-native`);
  assert.equal(products.length, operations.length, `${label} native objects`);
  for (const [index, object] of objects.entries()) {
    if (object.type !== 'image' || !object.label) continue;
    const image = products.find(product => product.operationIndex === index);
    await call('object.update', { target: image.target, properties: { label: object.label } }, `${label}-image-label`);
  }
  return products;
}

function stateLinks(objects, products, page, states) {
  return objects.flatMap((object, index) => {
    if (!object.toState) return [];
    const destination = states[object.toState];
    assert(destination?.surfaceId === page.surfaceId, `Unknown named state ${object.toState} on ${page.title}`);
    const nodeId = products.find(product => product.operationIndex === index)?.instanceId;
    assert(nodeId);
    return [{ name: 'interaction.update', input: { target: page.target, change: { kind: 'add', rule: {
      name: object.label ?? object.text ?? destination.title,
      enabled: true,
      trigger: { type: 'node.click', nodeId },
      conditions: [],
      actions: [{ start: 'after-previous', delayMs: 0, action: { type: 'presentation.set', stateId: destination.stateId } }],
    } } } }];
  });
}

export async function assembleSlides({ title, scenes, buildRuntime, runtimeFrame, designSize = defaultDesignSize }, options) {
  const workspace = path.resolve(options.directory);
  const evidence = path.join(workspace, '.assembly-evidence');
  const inputRoot = path.join(workspace, '.assembly-input');
  await mkdir(inputRoot, { recursive: true });
  const images = await prepareImages(scenes, options.sourceRoot, inputRoot);
  const glxName = `${title}.glx`;
  const exportList = [
    ['offline', 'html-offline', `${title}.html`],
    ['web', 'web-package', `${title}-网页包.zip`],
  ];

  return withOfficialHost({ workspace, evidence, port: options.port }, async call => {
    const { data: created } = await call('file.create', { kind: 'course-v10', name: glxName });
    const target = created.target;
    const { data: first } = await call('project.apply', {
      path: created.course.surfaces[0].path, intent: 'surface.title', title: scenes[0].name,
    });
    const remaining = scenes.slice(1).map(scene => ({ kind: 'slide', title: scene.name }));
    const { data: later } = await call('project.apply', { path: 'pages', intent: 'surface.add', pages: remaining });
    const surfaces = [first.targets[0], ...later.targets];
    assert.equal(surfaces.length, scenes.length);
    const pages = Object.fromEntries(scenes.map((scene, index) => [scene.key, surfaces[index]]));
    const sceneIds = Object.fromEntries(scenes.map(({ key }) => [key, pages[key].surfaceId]));

    await call('course.configure', {
      target,
      settings: {
        title,
        background: { color: background },
        playback: { controls: 'none', keyboardNavigation: false, hostNavigation: 'intentionally-hidden' },
      },
    });
    await call('surface.configure', { target: surfaces[0].target, settings: { resize: {
      designSize, mode: 'preserve', surfaceIds: Object.values(sceneIds), includeGlobal: true,
    } } });
    await call('batch', { operations: surfaces.map(surface => ({ name: 'surface.configure', input: {
      target: surface.target, settings: { background: { mode: 'inherit' } },
    } })) }, 'transparent-slides');

    const states = {};
    for (const scene of scenes) {
      for (const state of scene.states ?? []) {
        assert(!Object.hasOwn(states, state.key), `Repeated named state key ${state.key}`);
        const { states: added } = await call('presentation.update', {
          target: pages[scene.key].target, action: 'add', title: state.name,
        }, `${scene.key}-${state.key}`);
        states[state.key] = added[0];
      }
    }
    const stateIds = Object.fromEntries(Object.entries(states).map(([key, state]) => [key, state.stateId]));

    const runtimePath = path.join(inputRoot, 'glass-runtime.html');
    await writeFile(runtimePath, await buildRuntime({ sceneIds, stateIds }), 'utf8');
    const { data: runtime } = await call('project.apply', {
      path: 'global/overlay.json', intent: 'insert', from: runtimePath, region: frame(runtimeFrame),
    });
    assert.equal(runtime.insertedIds.length, 1, 'The lab must use one persistent editable runtime');
    await call('object.update', { path: runtime.path, properties: { label: runtimeFrame.label ?? '光学实验台 · 持续 Runtime' } });

    const objects = {};
    const stateObjects = {};
    for (const scene of scenes) {
      const page = pages[scene.key];
      const base = scene.objects ?? [];
      objects[scene.key] = await paintObjects(call, base, page.target, scene.key, pages, images);
      const links = stateLinks(base, objects[scene.key], page, states);
      for (const state of scene.states ?? []) {
        const entries = state.objects ?? [];
        stateObjects[state.key] = await paintObjects(call, entries, states[state.key].target, `${scene.key}-${state.key}`, pages, images);
        links.push(...stateLinks(entries, stateObjects[state.key], page, states));
      }
      if (links.length) await call('batch', { operations: links }, `${scene.key}-state-navigation`);
      if (scene.initial) {
        const initial = states[scene.initial];
        assert(initial?.surfaceId === page.surfaceId, `Unknown initial state ${scene.initial} on ${page.title}`);
        await call('presentation.update', { target: page.target, action: 'set-initial', state: initial.stateId });
        await call('presentation.update', { target: page.target, action: 'set-thumbnail', state: initial.stateId });
      }
    }

    const { data: saved } = await call('file.save', { target });
    assert.equal(saved.dirty, false);
    const result = {
      title, sceneIds, pages, objects, stateIds, states, stateObjects,
      runtime: { id: runtime.insertedIds[0], path: runtime.path, files: runtime.files, frame: runtimeFrame },
      savedRevision: saved.savedRevision,
      glx: { path: saved.path, bytes: (await stat(saved.path)).size },
    };
    for (const [key, format, destination] of exportList) {
      const { data: exported } = await call('document.export', { target, format, destination });
      assert.equal(exported.status, 'written');
      assert.equal(exported.exportedRevision, saved.savedRevision);
      result[key] = { path: exported.path, bytes: (await stat(exported.path)).size, warnings: exported.warnings };
    }
    await writeFile(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
    console.log('GLX:', result.glx.path);
    console.log('HTML:', result.offline.path);
    console.log('ZIP:', result.web.path);
    return result;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [directory, specPath = path.join(import.meta.dirname, 'scenes.mjs')] = process.argv.slice(2);
  if (!directory) throw new Error('Usage: node assemble.mjs <new-output-directory> [scene-spec.mjs]');
  const source = path.resolve(specPath);
  const specification = await import(pathToFileURL(source).href);
  const port = Number(process.env.GUOLING_GLASS_SLIDES_GATEWAY_PORT || 45603);
  await assembleSlides(specification, { directory, sourceRoot: path.dirname(source), port });
}
