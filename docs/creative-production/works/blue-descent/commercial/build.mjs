import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parse } from 'parse5';
import { withOfficialHost } from '../src/gateway.mjs';

// Run from the repository root. Each saved workbench revision gets an isolated host workspace.
const { values } = parseArgs({ options: {
  source: { type: 'string' }, out: { type: 'string' }, port: { type: 'string' },
} });
const here = import.meta.dirname;
const source = path.resolve(values.source ?? here);
const delivery = path.resolve(values.out ?? path.join(here, 'delivery'));
const evidenceRoot = path.resolve('output/blue-descent-commercial');
await mkdir(evidenceRoot, { recursive: true });
const run = await mkdtemp(path.join(evidenceRoot, 'assembly-'));
const workspace = path.join(run, 'workspace');
const input = path.join(workspace, 'source');
const media = path.join(input, 'media');
await mkdir(media, { recursive: true });

const title = '深蓝之下';
const mime = new Map(Object.entries({
  avif: 'image/avif', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  mp4: 'video/mp4', webm: 'video/webm', ogg: 'audio/ogg', mp3: 'audio/mpeg',
  ttf: 'font/ttf', woff: 'font/woff', woff2: 'font/woff2',
}));
const mediaReference = /(?<![\w/])(?:\.\/)?media\/([\w.-]+\.(?:avif|jpe?g|png|webp|mp4|webm|ogg|mp3|ttf|woff2?))(?![\w.-])/gi;
const index = await readFile(path.join(source, 'index.html'), 'utf8');

function elements(node) {
  return [node, ...(node.childNodes ?? []).flatMap(elements)];
}

const document = parse(index, { sourceCodeLocationInfo: true });
const nodes = elements(document);
const body = nodes.find(node => node.tagName === 'body');
assert(body?.sourceCodeLocation?.endTag, 'The experience needs a complete HTML body.');

const entryFiles = [];
for (const node of nodes) {
  const attrs = Object.fromEntries((node.attrs ?? []).map(({ name, value }) => [name, value]));
  const stylesheet = node.tagName === 'link' && attrs.rel === 'stylesheet';
  const script = node.tagName === 'script' && attrs.src;
  if (!stylesheet && !script) continue;
  const reference = stylesheet ? attrs.href : attrs.src;
  const name = /^(?:\.\/)?([a-zA-Z0-9_.-]+)$/.exec(reference)?.[1];
  assert(name && (stylesheet ? name.endsWith('.css') : name.endsWith('.js')),
    `Offline entry expects a local stylesheet or script, got ${reference}.`);
  assert(stylesheet || Object.hasOwn(attrs, 'defer') && !attrs.type && !Object.hasOwn(attrs, 'async'),
    `Offline entry expects a classic deferred script, got ${reference}.`);
  const { startOffset, endOffset } = node.sourceCodeLocation;
  const contents = await readFile(path.join(source, name), 'utf8');
  entryFiles.push({ name, stylesheet, contents, startOffset, endOffset });
}

const mediaNames = new Set([index, ...entryFiles.map(file => file.contents)]
  .flatMap(content => [...content.matchAll(mediaReference)].map(match => match[1])));
const mediaAssets = new Map();
for (const name of mediaNames) {
  const local = path.join(source, 'media', name);
  const filename = await stat(local).then(() => local, error => {
    if (error.code !== 'ENOENT') throw error;
    return path.join(here, '../media', name);
  });
  const bytes = await readFile(filename).catch(error => {
    throw new Error(`Cannot read experience media: ${name}`, { cause: error });
  });
  const mediaType = mime.get(path.extname(name).slice(1).toLowerCase());
  mediaAssets.set(name, { bytes: bytes.length, url: `data:${mediaType};base64,${bytes.toString('base64')}` });
  await writeFile(path.join(media, name), bytes);
}

await writeFile(path.join(input, 'index.html'), index);
for (const { name, contents } of entryFiles) await writeFile(path.join(input, name), contents);

let standalone = index;
const bodyEnd = body.sourceCodeLocation.endTag.startOffset;
// End-of-body execution retains the order of the source's deferred classic scripts.
const scripts = entryFiles.filter(file => !file.stylesheet).map(({ contents }) =>
  `<script>\n${contents.replace(/<\/script/gi, '<\\/script')}\n</script>`).join('\n');
const edits = [{ startOffset: bodyEnd, endOffset: bodyEnd, replacement: '\n' + scripts + '\n' },
  ...entryFiles.map(({ stylesheet, contents, startOffset, endOffset }) => ({ startOffset, endOffset,
    replacement: stylesheet ? `<style>\n${contents.replace(/<\/style/gi, '<\\/style')}\n</style>` : '',
  }))];
for (const { startOffset, endOffset, replacement } of edits.sort((a, b) => b.startOffset - a.startOffset)) {
  standalone = standalone.slice(0, startOffset) + replacement + standalone.slice(endOffset);
}
standalone = standalone.replace(mediaReference, (_, name) => mediaAssets.get(name).url);
await mkdir(delivery, { recursive: true });
const standalonePath = path.join(delivery, `${title}.html`);
await writeFile(standalonePath, standalone);
if (mediaNames.has('font-noto-sans-sc.woff2') || mediaNames.has('font-noto-serif-sc.woff2')) {
  await copyFile(path.join(source, 'media/font-noto-OFL.txt'), path.join(delivery, 'Noto-OFL.txt'));
}

const receipt = { run, source, delivery, sourceFiles: ['index.html', ...entryFiles.map(file => file.name)],
  assets: Object.fromEntries([...mediaAssets].map(([name, { bytes }]) => [name, bytes])),
  artifacts: { standalone: { path: standalonePath, bytes: Buffer.byteLength(standalone) } } };
const saveReceipt = () => writeFile(path.join(run, 'delivery.json'), JSON.stringify(receipt, null, 2) + '\n');
await saveReceipt();
console.log('Assembly evidence:', run);

try {
  await withOfficialHost({ workspace, evidence: path.join(run, 'host'), port: Number(values.port ?? 45489) }, async call => {
    await call('tools.load', { names: ['project.apply', 'course.configure', 'file.save', 'document.export'] });
    const created = (await call('file.create', { kind: 'course-v10', name: `${title}.glx` })).data;
    const result = (await call('project.apply', {
      path: 'entry.html', intent: 'program.set', from: path.join(input, 'index.html'),
    })).data;
    assert.equal(result.commit, 'committed');
    assert.equal(result.rootCount, 1);
    assert.equal(result.containerCount, 0);
    receipt.program = result;
    await call('course.configure', { target: created.target, settings: { title,
      background: { color: '#07141b' },
      playback: { controls: 'none', keyboardNavigation: false, hostNavigation: 'intentionally-hidden' },
    } });
    const saved = (await call('file.save', { target: created.target })).data;
    assert.equal(saved.dirty, false);
    receipt.saved = saved;
    const glx = path.join(delivery, `${title}.glx`);
    await copyFile(saved.path, glx);
    receipt.artifacts.glx = { path: glx, bytes: (await stat(glx)).size };
    await saveReceipt();

    const exported = (await call('document.export', { target: created.target, format: 'html-offline',
      destination: `${title}-工作台离线.html` })).data;
    assert.equal(exported.status, 'written');
    assert.equal(exported.exportedRevision, saved.savedRevision);
    const offlinePath = path.join(delivery, path.basename(exported.path));
    await copyFile(exported.path, offlinePath);
    receipt.exported = exported;
    receipt.artifacts.workbenchOffline = { path: offlinePath, bytes: (await stat(offlinePath)).size };
  });
} catch (error) {
  receipt.error = String(error);
  throw error;
} finally {
  await saveReceipt();
}

console.log(JSON.stringify(receipt.artifacts, null, 2));
