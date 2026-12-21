import { app, BrowserWindow } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { editorEntryUrl, registerPrivilegedSchemes } from '../../../src/main/protocols'
import { ViewObservationDesktopService } from '../../../src/main/workbench/observation/ViewObservationDesktopService'
import { ViewObservationService } from '../../../src/main/workbench/observation/ViewObservationService'
import { ObservationImageStore } from '../../../src/main/workbench/observation/ObservationImageStore'
import { createGlxModel, isGlxV2Model } from '../../../src/core/drivers/GlxV2Driver'
import { buildToc } from '../../../src/core/v2/guolingProject'
import { createGlxProjectSession, modelToProjectData, projectDataToGlxModel } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { prepareGlxReader } from '../../../src/main/workbench/glx/GlxDelivery'
import { auditProgramActions } from './auditProgramActions'
import { createAuditOutputCaptureHost } from './auditOutputCaptureHost'

const directory = process.env.OBSERVATION_AUDIT_ROOT!
app.setPath('userData', join(directory, 'profile'))
registerPrivilegedSchemes()
// Keep CSS color measurements independent of the desktop monitor's ICC profile.
app.commandLine.appendSwitch('force-color-profile', 'srgb')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.whenReady().then(() => {
  ;(globalThis as any).__guolingAuditStartup?.('app-ready')
  const driver = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } })
  ;(globalThis as any).__guolingAuditStartup?.('driver-created')
  void driver.loadURL('data:text/html,Observation%20driver').then(() => (globalThis as any).__guolingAuditStartup?.('driver-loaded'))
  ;(globalThis as any).runObservationAudit = async () => {
    const host = new DocumentHostService(join(directory, 'recovery'))
    const desktop = new ViewObservationDesktopService({ rendererEntryUrl: editorEntryUrl() })
    const images = new ObservationImageStore()
    const service = new ViewObservationService({ snapshot: host.internalAPI.read, captureIsolated: desktop.captureIsolated, images })
    host.tools.configureHostServices({ observations: service })
    const model = createGlxModel({ title: 'Observation target proof' })
    const project = modelToProjectData(model)
    const html = (text: string, color: string) => `<!doctype html><body style="margin:0;height:100vh;display:grid;place-items:center;background:${color};color:white;font:700 64px sans-serif">${text}<button data-jump="program-root">进入实验</button></body>`
    project.deck.pages = [
      { id: 'first', title: 'FIRST RED', path: 'index.html', width: 800, height: 450 },
      { id: 'second', title: 'SECOND BLUE', path: 'second.html', width: 800, height: 450 },
      { id: 'program-root', title: 'PROGRAM ROOT', path: 'program.html', width: 1280, height: 720 },
    ]
    project.deck.toc = buildToc(project.deck.pages)
    // The program uses authored navigation and fills the entire reader viewport.
    project.deck.navigation = 'authored'
    project.files['index.html'] = html('FIRST RED', '#b91c1c')
    project.files['second.html'] = html('SECOND BLUE', '#1d4ed8')
    project.files['program.html'] = `<!doctype html><body style="margin:0"><main style="min-height:100vh;display:grid;place-items:center;background:#164e63;color:white;font:700 56px sans-serif"><button id="advance" onclick="window.count++;this.textContent='继续实验（'+window.count+'）';document.getElementById('count').textContent=String(window.count)">继续实验（0）</button><output id="count">0</output></main><script>window.count=0</script></body>`
    const opened = await host.createGlx(projectDataToGlxModel(project, model))
    const runId = 'observation-audit'
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: opened.documentId, writable: [{ kind: 'document' }] }], fileAccess: { permission: 'workspace', workspaceRoot: directory } })
    const observations: unknown[] = []
    const observe = async (surfaceId: string, name: string) => {
      const snapshot = await host.internalAPI.read(opened.documentId)
      const file = modelToProjectData(snapshot.model).deck.pages.find(page => page.id === surfaceId)
      if (!file) throw new Error(`Observation path unavailable: ${surfaceId}`)
      const result = await host.tools.execute(runId, name, { name: 'view.observe', input: { path: file.path } })
      if (result.kind !== 'read') throw new Error(JSON.stringify(result))
      const data = result.data as any
      const resource = await service.readResource({ runId, resourceId: data.image.resourceId })
      await writeFile(join(directory, `${name}.png`), resource.bytes)
      observations.push({ name, path: file.path, ...data, windowCount: BrowserWindow.getAllWindows().length })
    }
    try {
      await observe('second', '01-second-blue')
      await observe('first', '02-first-red')
      const session = host.registry.get(opened.documentId)
      const working = createGlxProjectSession(session, { actor: 'human', operationId: 'change-blue' })
      const before = working.snapshot()
      before.files['second.html'] = html('SECOND GREEN UPDATED', '#15803d')
      await working.commit(before, opened.revision)
      const commit = await host.internalAPI.lookup(opened.documentId, 'change-blue')
      if (commit?.status !== 'applied') throw new Error(JSON.stringify(commit))
      await observe('second', '03-second-green-updated')
      await observe('program-root', '04-program-root')
      const final = await host.internalAPI.read(opened.documentId)
      if (!isGlxV2Model(final.model)) throw new Error('Expected a GLX document')
      const publication = await prepareGlxReader(session, final, { profile: 'safe' })
      const captureHost = createAuditOutputCaptureHost(publication.bytes)
      const captureWindow = captureHost.window
      const captureDiagnostics: unknown[] = []
      captureWindow.webContents.on('console-message', event => {
        if (captureDiagnostics.length < 50) captureDiagnostics.push({ type: 'console', level: event.level,
          message: event.message.slice(0, 1800), source: event.sourceId.slice(0, 400), line: event.lineNumber })
      })
      captureWindow.webContents.on('did-fail-load', (_event, code, message, url, mainFrame) => {
        captureDiagnostics.push({ type: 'load-failure', code, message, url: url.slice(0, 400), mainFrame })
      })
      let programOutput: { cssRect: { x: number; y: number; width: number; height: number }; devicePixelRatio: number;
        pngSize: { width: number; height: number }; resultSize: { width: number; height: number } }
      try {
        const { cssRect: region, devicePixelRatio } = await captureHost.load()
        const bitmap = await captureWindow.webContents.capturePage({ x: Math.floor(region.x), y: Math.floor(region.y),
          width: Math.ceil(region.width), height: Math.ceil(region.height) })
        if (bitmap.isEmpty()) throw new Error('Program output pixels were empty')
        // Compare the physical PNG dimensions against Chromium's native bitmap and CSS viewport.
        const png = bitmap.toPNG(), pngSize = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
        await writeFile(join(directory, '05-program-output.png'), png)
        programOutput = { cssRect: region, devicePixelRatio, pngSize, resultSize: bitmap.getSize() }
      } catch (error) {
        const renderer = await captureWindow.webContents.executeJavaScript(`({visibility:document.visibilityState,body:document.body.innerHTML.slice(0,3500),
          frames:Array.from(document.querySelectorAll('iframe')).map(frame=>({src:frame.src.slice(0,400),
            sandbox:frame.getAttribute('sandbox'),rect:frame.getBoundingClientRect().toJSON()}))})`).catch(value => ({ error: String(value) }))
        const frames = captureWindow.webContents.mainFrame.framesInSubtree.map(frame => ({ url: frame.url.slice(0, 400),
          detached: frame.detached, processId: frame.processId, frameToken: frame.frameToken }))
        await writeFile(join(directory, '05-output-diagnostics.json'), JSON.stringify({ error: String(error), renderer, frames, console: captureDiagnostics }, null, 2))
        throw error
      } finally { await captureHost.close() }
      const interactive = await auditProgramActions(directory, editorEntryUrl(), final.model)
      const result = { observations, commit, programOutput, interactive, electron: process.versions.electron, chrome: process.versions.chrome, windowCount: BrowserWindow.getAllWindows().length, modelCalls: 0 }
      await writeFile(join(directory, 'result.json'), JSON.stringify(result, null, 2))
      return result
    } finally { await host.tools.stop(runId); desktop.dispose(); await host.operate({ type: 'close', documentId: opened.documentId, discardDirty: true }) }
  }
})
