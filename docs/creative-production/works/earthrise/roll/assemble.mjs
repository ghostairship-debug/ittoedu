import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withOfficialHost } from '../src/gateway.mjs';

const sourceRoot = import.meta.dirname;
const archiveRoot = path.join(sourceRoot, '..', 'media');
const repoRoot = path.resolve(sourceRoot, '../../../../..');
const title = '地出 · 一扇窗之外';
const projectName = `${title}.glx`;
const standaloneName = `${title}.html`;
const exportedName = `${title} · 工作台导出.html`;
const mediaTypes = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  mp3: 'audio/mpeg', mp4: 'video/mp4', webm: 'video/webm', woff2: 'font/woff2',
};
const scriptNames = ['paper.js', 'experience.js'];
const mediaReferences = /(?<=["'(])(?:\.\/)?media\/([\w.-]+\.[\w]+)(?=[\s"')>])/g;
const mediaSrc = /(?<![\w-])src\s*=\s*(["'])(?:\.\/)?media\/([\w.-]+\.[\w]+)\1/gi;

async function readInputs() {
  const filenames = ['index.html', 'style.css', ...scriptNames];
  const [markup, css, ...scripts] = await Promise.all(
    filenames.map(name => readFile(path.join(sourceRoot, name), 'utf8')),
  );
  const stylesheet = /<link\b[^>]*\bhref\s*=\s*(["'])(?:\.\/)?style\.css\1[^>]*>/i;
  if (!stylesheet.test(markup)) throw new Error('index.html is missing its local style.css link');
  let html = markup.replace(stylesheet, () => `<style>\n${css}\n</style>`);
  const names = [...new Set([...html.matchAll(mediaReferences)].map(([, name]) => name))];
  const media = await Promise.all(names.map(async name => {
    const mime = mediaTypes[path.extname(name).slice(1).toLowerCase()];
    if (!mime) throw new Error(`Missing MIME type for offline media ${name}`);
    return { name, mime, bytes: await readFile(path.join(archiveRoot, name)) };
  }));

  // Inline classic defer scripts at the end of the body, in dependency order.
  // A classic inline script in the head would execute before the exhibit DOM exists.
  for (const name of scriptNames) {
    const script = new RegExp(`<script\\b[^>]*\\bsrc\\s*=\\s*(["'])(?:\\.\\/)?${name.replace('.', '\\.')}\\1[^>]*>\\s*<\\/script>`, 'i');
    if (!script.test(html)) throw new Error(`index.html is missing its local ${name} script`);
    html = html.replace(script, '');
  }
  if (!/<\/body>/i.test(html)) throw new Error('index.html needs a closing body tag');
  const inlineScripts = scripts.map(script => `<script>\n${script.replace(/<\/script/gi, '<\\/script')}\n</script>`).join('\n');
  return { html, media, inlineScripts };
}

function withScripts(html, inlineScripts) {
  return html.replace(/<\/body>/i, body => `${inlineScripts}\n${body}`);
}

async function makeStandalone(delivery, inputs) {
  const dataUrls = new Map(inputs.media.map(({ name, mime, bytes }) => [name, `data:${mime};base64,${bytes.toString('base64')}`]));
  const embedded = new Set();
  const html = inputs.html.replace(mediaSrc, (_, quote, name) => {
    if (embedded.has(name)) return `data-roll-copy="${name}"`;
    embedded.add(name);
    return `data-roll-media="${name}" src=${quote}${dataUrls.get(name)}${quote}`;
  }).replace(mediaReferences, (reference, name) => dataUrls.get(name) ?? reference);
  const hydrateMedia = `<script>{
    const embedded = new Map([...document.querySelectorAll('[data-roll-media]')].map(node => [node.dataset.rollMedia, node.getAttribute('src')]));
    for (const node of document.querySelectorAll('[data-roll-copy]')) node.src = embedded.get(node.dataset.rollCopy);
  }</script>`;
  const output = path.join(delivery, standaloneName);
  await writeFile(output, withScripts(html, `${hydrateMedia}\n${inputs.inlineScripts}`), { flag: 'wx' });
  console.log(`离线 HTML ${output}`);
}

async function makeProject(delivery, inputs) {
  const workspace = await mkdtemp(path.join(path.dirname(delivery), '.earthrise-assembly-'));
  const evidence = path.join(workspace, 'evidence');
  const mediaDir = path.join(workspace, 'media');
  const source = path.join(workspace, 'index.html');
  await mkdir(mediaDir);
  await Promise.all([
    writeFile(source, withScripts(inputs.html, inputs.inlineScripts), 'utf8'),
    ...inputs.media.map(({ name, bytes }) => writeFile(path.join(mediaDir, name), bytes)),
  ]);

  process.chdir(repoRoot);
  const port = Number(process.env.GUOLING_EARTHRISE_ROLL_PORT || 45512);
  const result = await withOfficialHost({ workspace, evidence, port }, async call => {
    await call('tools.load', { names: ['project.apply', 'course.configure', 'document.export'] });
    const { data: { target } } = await call('file.create', { name: projectName, kind: 'course-v10' });
    const { data: applied } = await call('project.apply', { path: 'entry.html', intent: 'program.set', from: source });
    if (applied.commit !== 'committed') throw new Error(`Program Source did not commit. See ${evidence}`);
    await call('course.configure', { target, settings: { title, background: { color: '#101014' },
      playback: { controls: 'none', keyboardNavigation: false, hostNavigation: 'intentionally-hidden' } } });
    const { data: saved } = await call('file.save', { target });
    if (saved.dirty !== false || saved.savedRevision !== saved.currentRevision) {
      throw new Error(`GLX was not saved at its current revision. See ${evidence}`);
    }
    try {
      const { data: exported } = await call('document.export', { target, format: 'html-offline', destination: exportedName });
      return { applied, saved, exported };
    } catch (error) {
      return { applied, saved, exportError: error.message };
    }
  });

  const glx = path.join(delivery, projectName);
  const exportedHtml = path.join(delivery, exportedName);
  const sameRevision = result.exported?.status === 'written' && result.exported.exportedRevision === result.saved.savedRevision;
  await copyFile(result.saved.path ?? path.join(workspace, projectName), glx, constants.COPYFILE_EXCL);
  if (sameRevision) {
    await copyFile(result.exported.path ?? path.join(workspace, exportedName), exportedHtml, constants.COPYFILE_EXCL);
    console.log(`工作台导出 ${exportedHtml}`);
  }
  await writeFile(path.join(evidence, 'result.json'), JSON.stringify({ glx, exportedHtml: sameRevision ? exportedHtml : null, ...result }, null, 2) + '\n');
  console.log(`可编辑 GLX ${glx}`);
  console.log(`工作台回执 ${evidence}`);
  if (!sameRevision) throw new Error(`WorkBench HTML export did not write the saved revision. See ${evidence}`);
  console.log(`工程大小 ${(await stat(glx)).size} 字节`);
}

const args = process.argv.slice(2);
const flags = args.filter(value => value.startsWith('--'));
const locations = args.filter(value => !value.startsWith('--'));
if (locations.length > 1 || flags.length > 1 || flags.some(value => !['--standalone', '--official'].includes(value))) {
  throw new Error('Usage: node assemble.mjs [delivery-directory] [--standalone | --official]');
}
const delivery = locations[0] ? path.resolve(locations[0]) : path.join(repoRoot, 'output', 'earthrise-roll', 'delivery');
const inputs = await readInputs();
await mkdir(delivery, { recursive: true });
if (!flags.includes('--official')) await makeStandalone(delivery, inputs);
if (!flags.includes('--standalone')) await makeProject(delivery, inputs);
