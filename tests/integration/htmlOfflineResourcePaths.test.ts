// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { captureHtmlClosure } from '../../src/main/workbench/htmlImport/readHtmlClosure'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

vi.mock('electron', () => ({ app: undefined }))
const svg = (label: string) => '<svg xmlns="http://www.w3.org/2000/svg"><text>' + label + '</text></svg>'
const url = (label: string) => 'data:image/svg+xml;base64,' + Buffer.from(svg(label)).toString('base64')

it('keeps the authored base and target for links and forms when embedding an image', async () => {
  const text = `<base target="answers"><base href="parts/lesson.html?edition=2">
    <a href="">start</a><a href="#quiz">quiz</a><map><area href="map.html?x=1#topic"></map>
    <form action="collect.html"><button formaction="../check.html">submit</button></form>
    <img src="card.svg">`
  const closure = await captureHtmlClosure({ html: text, portableData: true,
    siblingFiles: new Map([['parts/card.svg', Buffer.from(svg('card'))]]) })
  const bytes = await preparePortableHtml({ filename: 'index.html', text, closure })
  const { window } = new JSDOM(bytes, { url: 'file:///offline/index.html' })
  try {
    const doc = window.document
    expect(doc.images[0].src).toBe(url('card'))
    expect(doc.baseURI).toBe('file:///offline/parts/lesson.html?edition=2')
    expect(doc.querySelector('base[target]')?.getAttribute('target')).toBe('answers')
    expect([...doc.links].map(link => link.href)).toEqual([
      doc.baseURI, doc.baseURI + '#quiz', 'file:///offline/parts/map.html?x=1#topic',
    ])
    expect(doc.forms[0].action).toBe('file:///offline/parts/collect.html')
    expect(new URL(doc.querySelector('button')!.getAttribute('formaction')!, doc.baseURI).href).toBe('file:///offline/check.html')
  } finally { window.close() }
})

it('keeps a self-referencing base on the renamed reader without losing the window or query', async () => {
  const text = `<base target="answers" href="./index.html?lang=en&amp;n=2">
    <form action="#answer"><button>submit</button></form><img src="card.svg">`
  const closure = await captureHtmlClosure({ html: text, portableData: true,
    siblingFiles: new Map([['card.svg', Buffer.from(svg('card'))]]) })
  const bytes = await preparePortableHtml({ filename: 'index.html', text, closure })
  const { window } = new JSDOM(bytes, { url: 'file:///offline/lesson.html' })
  try {
    const doc = window.document
    expect(doc.forms[0].action).toBe('file:///offline/lesson.html?lang=en&n=2#answer')
    expect(doc.querySelector('base')!.target).toBe('answers')
    expect(doc.images[0].src).toBe(url('card'))
  } finally { window.close() }
})

it('uses the open SVG when a new picture joins a dynamic directory during editing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dynamic-svg-'))
  const host = new DocumentHostService(join(root, 'journal'))
  try {
    const dir = join(root, 'paint'), file = join(dir, 'Red.svg'), entry = join(root, 'index.html')
    const text = '<script>window.pic=name=>{const img=new Image();img.src="paint/"+name+".svg";return img.getAttribute("src")}</script>'
    await mkdir(dir)
    await writeFile(join(dir, 'old.svg'), svg('old'))
    await writeFile(entry, text)
    const page = await host.open(entry)
    await writeFile(file, svg('disk'))
    const image = await host.open(file)
    const changed = await host.internalAPI.dispatch({ documentId: image.documentId, epoch: image.epoch, baseRevision: image.revision,
      actor: 'human', operationId: 'fill-red', mutation: { type: 'command', command: { type: 'markdown.replace', source: svg('draft') } } })
    expect(changed.status).toBe('applied')
    const captured = await host.captureHtmlExport({ type: 'html-document', documentId: page.documentId, epoch: page.epoch,
      revision: page.revision, bindingVersion: page.binding.kind === 'file' ? page.binding.bindingVersion : null })
    const bytes = await preparePortableHtml(captured)
    const { window } = new JSDOM(bytes, { runScripts: 'dangerously' })
    try {
      expect.soft(window.pic('Red')).toBe(url('draft'))
      if (process.platform === 'win32') expect(window.pic('red')).toBe(url('draft'))
    } finally { window.close() }
    expect(await readFile(file, 'utf8')).toBe(svg('disk'))
  } finally { await closeTestDocuments(host); await rm(root, { recursive: true, force: true }) }
})

it('resolves image filenames on existing DOM nodes without opening unrelated script folders', async () => {
  const text = `<body><img id="a"><img id="b"><script src="scripts/paint.js"></script>`
  const script = `window.paint = name => {
    document.querySelector("img").src = "./paint%20cards/" + name + ".svg?sheet=1#quiz";
    document.getElementById("b").src = "./paint%20cards/" + name + ".svg";
  };
  window.revise = (name, version) => {
    document.querySelector("img").src = "./paint%20cards/" + name + ".svg?sheet=" + version + "#quiz";
    document.getElementById("b").src = "./paint%20cards/" + name + ".svg#" + version;
  };
  window.load = name => {document.getElementById("lib").src = "vendor/" + name + ".js"}`
  const directories: string[] = []
  const closure = await captureHtmlClosure({ html: text, portableData: true,
    siblingFiles: new Map([['scripts/paint.js', Buffer.from(script)]]),
    readRelativeDirectory: async path => {
      directories.push(path)
      return new Map([['paint cards/C#4.svg', Buffer.from(svg('blue'))]])
    } })
  expect(directories).toEqual(['paint cards'])
  const bytes = await preparePortableHtml({ filename: 'index.html', text, closure })
  const { window } = new JSDOM(bytes, { runScripts: 'dangerously' })
  try {
    window.paint('C%234')
    expect([...window.document.images].map(img => img.src)).toEqual([url('blue') + '#quiz', url('blue')])
    window.revise('C%234', '2')
    expect([...window.document.images].map(img => img.src)).toEqual([url('blue') + '#quiz', url('blue') + '#2'])
  } finally { window.close() }
})

it.each(['parts/', 'parts/?v=1', 'parts/.', 'parts/sub/..', '/parts/'])('resolves page-owned images under %s without changing authored names', async base => {
  const text = `<base href="${base}"><img id="target"><script src="js/choose.js"></script>`
  const code = `window.choose = key => {
    const p = new Image(), target = document.getElementById("target");
    p.src = key ? "a.svg" : "b.svg";
    target.setAttribute("src",key ? "b.svg" : "a.svg");
    return [p.getAttribute("src"),target.getAttribute("src")]
  };
  window.pick = file => { const p = new Image();p.src="paint/"+file+".svg?v=1#icon";return p.getAttribute("src") }`
  const siblingFiles = new Map([['parts/js/choose.js', Buffer.from(code)]])
  for (const name of ['a', 'b', 'js/a', 'js/b', 'paint/C#4', 'paint/C%234', 'paint/蓝 色'])
    siblingFiles.set('parts/' + name + '.svg', Buffer.from(svg(name)))
  const closure = await captureHtmlClosure({ html: text, portableData: true, siblingFiles,
    readRelativeDirectory: async () => siblingFiles })
  const bytes = await preparePortableHtml({ filename: 'index.html', text, closure })
  const { window } = new JSDOM(bytes, { runScripts: 'dangerously' })
  try {
    expect.soft(window.choose(true)).toEqual([url('a'), url('b')])
    expect.soft(window.choose(false)).toEqual([url('b'), url('a')])
    for (const name of ['C#4', 'C%234', '蓝 色'])
      expect.soft(window.pick(encodeURIComponent(name))).toBe(url('paint/' + name) + '#icon')
  } finally { window.close() }
})
