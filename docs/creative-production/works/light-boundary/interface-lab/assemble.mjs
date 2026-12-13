import assert from 'node:assert/strict';
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withOfficialHost } from '../../earthrise/src/gateway.mjs';

const [inputPath, directory] = process.argv.slice(2);
if (!inputPath || !directory) {
  throw new Error('Usage: node assemble.mjs <standalone.html> <new-output-directory>');
}

const title = '玻璃里的闪电·界面实验室';
const workspace = path.resolve(directory);
const evidence = path.join(workspace, '.assembly-evidence');
const stagedInput = path.join(workspace, '.assembly-input', 'stage.html');
const glxName = `${title}.glx`;
const htmlName = `${title}.html`;
const port = Number(process.env.GUOLING_INTERFACE_LAB_GATEWAY_PORT || 45361);

await mkdir(path.dirname(stagedInput), { recursive: true });
if (path.resolve(inputPath) !== stagedInput) {
  await copyFile(inputPath, stagedInput);
}

await withOfficialHost({ workspace, evidence, port }, async call => {
  const { data: created } = await call('file.create', { name: glxName, kind: 'course-v10' });
  const target = created.target;
  // Keep the continuous instrument, its transitions, and the field record in the same program root.
  const { data: program } = await call('project.apply', {
    project: target,
    path: 'entry.html',
    intent: 'program.set',
    from: stagedInput,
  });
  assert.equal(program.rootCount, 1);
  assert.equal(program.containerCount, 0);
  await call('course.configure', {
    target,
    settings: {
      title,
      background: { color: '#0a0e12' },
      playback: { controls: 'none', keyboardNavigation: false, hostNavigation: 'intentionally-hidden' },
    },
  });

  const { data: saved } = await call('file.save', { target });
  assert.equal(saved.dirty, false);
  await call('document.export', { target, format: 'html-offline', destination: htmlName });

  const glx = path.join(workspace, glxName);
  const html = path.join(workspace, htmlName);
  const [glxFile, htmlFile] = await Promise.all([stat(glx), stat(html)]);
  const result = {
    glx,
    html,
    glxBytes: glxFile.size,
    htmlBytes: htmlFile.size,
    authoringPath: 'entry.html',
    rootCount: program.rootCount,
    savedRevision: saved.savedRevision,
  };
  await writeFile(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
  console.log('GLX:', glx);
  console.log('HTML:', html);
});
