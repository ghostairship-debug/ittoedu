// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BrowserWindow } from 'electron'
import { chromium } from 'playwright'
import { expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportHtmlDocument } from '../../src/main/workbench/htmlImport/exportHtmlDocument'
import { makeGlb } from './fixtures/makeGlb'

const dialog = vi.hoisted(() => ({ showMessageBox: vi.fn(), showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog, app: undefined }))

// Only the local GLB supplies the geometry and the positions of these scene nodes.
const main = `
import { BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicMaterial, OrthographicCamera, Raycaster, Scene, Vector2, WebGLRenderer } from 'three'
const output = document.querySelector('output')
fetch(new URL('./part.glb', import.meta.url).href).then(r => r.arrayBuffer()).then(bytes => {
  const size = new DataView(bytes).getUint32(12, true)
  const model = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, size)))
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(bytes, 28 + size), 3))
  const material = new MeshBasicMaterial({ color: 0x22bb77 })
  const scene = new Scene()
  for (const node of model.nodes) {
    const mesh = new Mesh(geometry, material)
    mesh.name = node.name
    mesh.position.fromArray(node.translation)
    scene.add(mesh)
  }
  const camera = new OrthographicCamera(-5, 5, 3, -1, 0.1, 20)
  camera.position.z = 5
  const renderer = new WebGLRenderer({ canvas: document.querySelector('canvas'), preserveDrawingBuffer: true })
  renderer.setSize(500, 200)
  renderer.render(scene, camera)
  renderer.domElement.onclick = event => {
    const ray = new Raycaster()
    ray.setFromCamera(new Vector2(event.offsetX / 250 - 1, 1 - event.offsetY / 100), camera)
    output.textContent = ray.intersectObjects(scene.children).map(hit => hit.object.name + ' ' + hit.distance).join(',')
  }
  output.textContent = '已显示'
}).catch(error => output.textContent = error.message)
`

it('renders a saved GLB move through a Vite module and picks the new location on the offline page', async ({ onTestFinished }) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'html-vite-model-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }))
  vi.stubEnv('PATH', [path.resolve('node_modules/.bin'), process.env.PATH].join(path.delimiter))
  vi.stubEnv('npm_config_cache', path.join(root, 'npm-cache'))
  onTestFinished(() => { vi.unstubAllEnvs() })
  const project = path.join(root, 'project'), delivery = path.join(root, 'delivery')
  const entry = path.join(project, 'index.html'), output = path.join(delivery, 'offline.html')
  await Promise.all([fs.mkdir(delivery), fs.mkdir(path.join(project, 'node_modules'), { recursive: true })])
  await Promise.all([
    fs.symlink(path.resolve('node_modules/three'), path.join(project, 'node_modules/three'), 'junction'),
    fs.writeFile(path.join(project, 'package.json'), JSON.stringify({ private: true, scripts: { build: 'vite build' } })),
    fs.writeFile(path.join(project, 'vite.config.mjs'), 'export default { build: { assetsInlineLimit: 0 } }'),
    fs.writeFile(entry, '<!doctype html><meta charset="utf-8"><canvas></canvas><output></output><script type="module" src="/main.ts"></script>'),
    fs.writeFile(path.join(project, 'main.ts'), main),
    fs.writeFile(path.join(project, 'part.glb'), makeGlb()),
  ])
  const host = new DocumentHostService(path.join(root, 'journal'))
  const { documentId, epoch, revision, binding } = await host.open(entry)
  if (binding.kind !== 'file') throw new Error('Expected an HTML file')
  const original = await host.artifacts.media.open(await host.artifacts.bind(path.join(project, 'part.glb')))
  await host.artifacts.media.save(original.binding, [{ type: 'glb.move', node: 1, translation: [1.5, 0.25, 0.5] }])
  dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: output })
  const capture = vi.spyOn(host, 'captureHtmlExport')
  const result = await exportHtmlDocument({} as BrowserWindow, host, {
    type: 'html-document', documentId, epoch, revision, bindingVersion: binding.bindingVersion,
  })
  expect(result?.path).toBe(output)
  expect(dialog.showMessageBox).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ buttons: ['构建并导出', '取消'] }))
  const captured = await capture.mock.results.at(-1)!.value
  expect(captured.closure.localReferences).toContainEqual(expect.stringMatching(/^assets\/part-.+\.glb$/))
  expect(await fs.readdir(delivery)).toEqual(['offline.html'])

  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  onTestFinished(() => browser.close())
  const offline = await browser.newPage({ offline: true })
  const file = pathToFileURL(output).href, errors: string[] = []
  offline.on('pageerror', error => errors.push(error.message))
  offline.on('request', request => {
    if (request.url() !== file && /^(file|https?):/.test(request.url())) errors.push(request.url())
  })
  await offline.goto(file)
  expect(await offline.evaluate(() => navigator.onLine)).toBe(false)
  const label = offline.locator('output'), canvas = offline.locator('canvas')
  await expect.poll(() => label.textContent()).toBe('已显示')
  // Viewport spans (-5,3) to (5,-1). The old hit point must now be empty.
  const pixels = await canvas.evaluate((node: HTMLCanvasElement) => {
    const gl = node.getContext('webgl2')!
    return [[125, 137], [400, 75], [325, 125]].map(([x, y]) => {
      const pixel = new Uint8Array(4)
      gl.readPixels(x, node.height - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
      return Array.from(pixel)
    })
  })
  expect(pixels[1]).toEqual([0, 0, 0, 255])
  for (const [red, green, blue] of [pixels[0], pixels[2]]) {
    expect(green).toBeGreaterThan(150)
    expect(green).toBeGreaterThan(blue)
    expect(blue).toBeGreaterThan(red)
  }
  await canvas.click({ position: { x: 400, y: 75 } })
  expect(await label.textContent()).toBe('')
  await canvas.click({ position: { x: 125, y: 137 } })
  expect(await label.textContent()).toBe('左翼 4')
  await canvas.click({ position: { x: 325, y: 125 } })
  expect(await label.textContent()).toBe('右翼 4.5')
  expect(errors).toEqual([])
}, 45_000)
