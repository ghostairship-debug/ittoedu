import { test, expect, type ElectronApplication } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chooseM20Workspace, launchM20, m20Row } from './helpers/g20M20Harness'

test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })
const json = (filename: string, value: unknown) => writeFileSync(filename, JSON.stringify(value, null, 2) + '\n')
const readJson = (filename: string) => { try { return JSON.parse(readFileSync(filename, 'utf8')) } catch { return undefined } }
function inventory(scriptPaths: string[]) {
  const quote = (value: string) => "'" + value.replace(/'/g, "''") + "'"
  const script = `$ErrorActionPreference='Stop'
$scripts=@(${scriptPaths.map(quote).join(',')})
$word=@(Get-Process WINWORD -ErrorAction SilentlyContinue|ForEach-Object{[ordered]@{pid=$_.Id;startedTicks=$_.StartTime.ToUniversalTime().Ticks.ToString()}})
$preview=@(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'"|Where-Object{$line=$_.CommandLine;$line -and @($scripts|Where-Object{$line.IndexOf($_,[StringComparison]::OrdinalIgnoreCase) -ge 0}).Count -gt 0}|ForEach-Object{[ordered]@{pid=$_.ProcessId;commandLine=$_.CommandLine}})
[ordered]@{word=$word;previewPowerShell=$preview}|ConvertTo-Json -Depth 5 -Compress`
  const command = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
  const stdout = execFileSync(command, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024 })
  return { at: Date.now(), command, args, stdout, ...JSON.parse(stdout.replace(/^\ufeff/, '')) }
}

test('Word preview exit 20261108: normal window quit settles an active native preview before main exits', async ({}, info) => {
  test.skip(process.platform !== 'win32' || process.env.GUOLING_WORD_PREVIEW_EXIT_REAL !== '1', 'One explicitly requested actual Word exit case')
  test.setTimeout(240000)
  const expectedBuild = process.env.GUOLING_WORD_PREVIEW_EXIT_EXPECTED_BUILD_ID?.trim()
  if (!expectedBuild) throw new Error('Set GUOLING_WORD_PREVIEW_EXIT_EXPECTED_BUILD_ID to the fixed build')
  const manifest = JSON.parse(readFileSync(resolve('output/creation-followup-20261108/word-probe-variants-5BmcVv/word-probe-manifest.json'), 'utf8'))
  const source = resolve(manifest.source), sourceBytes = readFileSync(source)
  const base = resolve('output/creation-followup-20261108'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'word-preview-exit-')), workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace)
  const name = '中文原件版式复核.docx', filename = join(workspace, name); copyFileSync(source, filename)
  const evidence = join(directory, 'evidence.json'), observation = join(directory, 'main-observer.json')
  const facts: Record<string, any> = { status: 'running', directory, workspace, profile, filename, source, expectedBuild,
    startedAt: Date.now(), modelCalls: 0, automaticRetry: false, normalWindowClose: true, forceExitUsed: false,
    boundary: 'One actual UI preview and normal BrowserWindow.close with remembered quit. State and lifecycle observation only; no app.exit, direct shutdown invocation, global Word stop or model call.' }
  const persist = () => json(evidence, facts)
  let app: ElectronApplication | undefined
  let launchedProcess: ReturnType<ElectronApplication['process']> | undefined
  let exitPromise: Promise<{ at: number; code: number | null; signal: NodeJS.Signals | null }> | undefined
  try {
    persist(); facts.before = inventory([]); persist()
    const launched = await launchM20({ directory, workspace, profile }, { visible: true }); app = launched.app
    const page = launched.page, child = app.process()
    launchedProcess = child
    exitPromise = new Promise(resolve => child.once('exit', (code, signal) => resolve({ at: Date.now(), code, signal })))
    facts.runtime = await app.evaluate(async ({ app }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const service = await load('./dist-electron/main/workbench/external/externalDesktopService.js').externalMcpService()
      await service.configure({ closeAction: 'quit' })
      return { pid: process.pid, temp: app.getPath('temp'), packaged: app.isPackaged, appPath: app.getAppPath(), execPath: process.execPath, cwd: process.cwd(),
        buildInfo: load('./dist-electron/main/buildInfo.js').BUILD_INFO,
        closeAction: (await service.status()).settings.closeAction }
    })
    expect(facts.runtime.buildInfo.buildId).toBe(expectedBuild); expect(facts.runtime.closeAction).toBe('quit')
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    const editor = page.locator('.office-word-editor').filter({ visible: true })
    await editor.getByRole('tab', { name: '视图', exact: true }).click({ timeout: 45000 })
    await expect(editor.getByRole('button', { name: '版式预览', exact: true })).toBeEnabled({ timeout: 45000 })
    facts.initial = await page.evaluate(async path => {
      const snapshot = await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
      if (!snapshot || snapshot.inspection.format !== 'docx') throw new Error('Expected the actual DOCX source snapshot')
      return { bytes: Array.from(snapshot.bytes), binding: snapshot.binding, history: snapshot.history, dirty: snapshot.draftDirty }
    }, filename)
    expect(Buffer.from(facts.initial.bytes).equals(sourceBytes)).toBe(true)
    expect(facts.initial.dirty).toBeFalsy()
    await app.evaluate(({ app, BrowserWindow }, { observation, directory, filename }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const fs = load('node:fs'), path = load('node:path')
      const root = path.join(app.getPath('temp'), 'guoling-word-preview'); fs.mkdirSync(root, { recursive: true })
      const priorDirectories = new Set(fs.readdirSync(root)), source = fs.readFileSync(filename)
      const result: any = { installedAt: Date.now(), root, priorDirectories: [...priorDirectories], states: [], cleanups: [], events: [], errors: [], scripts: [] }
      const rawByFile = new Map<string, string>()
      let sequence = 0, watcher: any
      const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ESRCH' ? false : 'unconfirmed:' + (error as NodeJS.ErrnoException).code
      } }
      const persist = () => fs.writeFileSync(observation, JSON.stringify(result, null, 2) + '\n')
      const event = (type: string, extra: any = {}) => {
        const owners = result.states.map((entry: any) => entry.state.owner).filter((owner: any) => owner?.confirmed)
        result.events.push({ type, at: Date.now(), invocationExists: result.invocation ? fs.existsSync(result.invocation) : null,
          owners: owners.map((owner: any) => ({ ...owner, pidAlive: alive(owner.pid) })), ...extra }); persist()
      }
      const scan = () => {
        try {
          if (!result.invocation) {
            for (const name of fs.readdirSync(root)) {
              if (priorDirectories.has(name) || !name.startsWith('word-preview-')) continue
              const candidate = path.join(root, name), input = path.join(candidate, 'document.docx')
              try { if (fs.readFileSync(input).equals(source)) { result.invocation = candidate; result.invocationObservedAt = Date.now(); break } } catch {}
            }
          }
          if (!result.invocation || !fs.existsSync(result.invocation)) return
          for (const name of fs.readdirSync(result.invocation)) {
            if (!name.startsWith('native-word-')) continue
            const native = path.join(result.invocation, name), script = path.join(native, 'preview.ps1')
            if (fs.existsSync(script) && !result.scripts.includes(script)) {
              result.scripts.push(script); fs.copyFileSync(script, path.join(directory, 'native-script-' + result.scripts.length + '.ps1'))
            }
            for (const leaf of ['state.json', 'cleanup.json']) {
              const filename = path.join(native, leaf)
              let raw: string, state: any
              try { raw = fs.readFileSync(filename, 'utf8'); state = JSON.parse(raw.replace(/^\ufeff/, '')) } catch { continue }
              if (rawByFile.get(filename) === raw) continue
              rawByFile.set(filename, raw)
              const retained = path.join(directory, (++sequence) + '-' + leaf); fs.writeFileSync(retained, raw)
              const entry = { at: Date.now(), filename, retained, state }
              ;(leaf === 'state.json' ? result.states : result.cleanups).push(entry)
              persist()
              if (leaf === 'state.json' && state.owner?.confirmed === true && !result.closeRequestedAt) {
                result.closeRequestedAt = Date.now(); result.closeState = state
                result.closeStage = state.owner?.confirmed ? 'after-owner-publication' : 'before-owner-publication'
                persist()
                // Same normal window close request as the title-bar close button.
                BrowserWindow.getAllWindows().find(window => window.isVisible())?.close()
              }
            }
          }
        } catch (error) { result.errors.push({ at: Date.now(), message: String(error) }); persist() }
      }
      watcher = fs.watch(root, { recursive: true }, scan)
      watcher.on('error', (error: unknown) => { result.errors.push({ at: Date.now(), message: String(error) }); persist() })
      const window = BrowserWindow.getAllWindows().find(window => window.isVisible())
      window?.on('close', () => event('window-close'))
      window?.on('closed', () => event('window-closed'))
      app.on('before-quit', () => { scan(); event('before-quit') })
      app.on('will-quit', () => { scan(); event('will-quit'); watcher.close() })
      app.on('quit', (_event, code) => event('quit', { code }))
      process.on('exit', code => event('process-exit', { code }))
      persist()
    }, { observation, directory, filename })
    facts.previewRequestedAt = Date.now(); persist()
    await editor.getByRole('button', { name: '版式预览', exact: true }).click().catch(error => {
      if (!readJson(observation)?.closeRequestedAt) throw error
      facts.clickInterruptedByObservedNormalClose = String(error)
    })
    await expect.poll(() => Boolean(readJson(observation)?.closeRequestedAt), { timeout: 90000, intervals: [50, 100] }).toBe(true)
    await expect.poll(() => child.exitCode !== null || child.signalCode !== null, { timeout: 120000, intervals: [100, 250] }).toBe(true)
    facts.exit = await exitPromise
    facts.observation = readJson(observation)
    facts.after = inventory(facts.observation.scripts)
    facts.sourceUnchanged = readFileSync(source).equals(sourceBytes)
    facts.workspaceFileUnchanged = readFileSync(filename).equals(sourceBytes)
    facts.invocationRemoved = !existsSync(facts.observation.invocation)
    persist()
    const observed = facts.observation
    expect(observed.closeState.settled, 'An already finished preview cannot prove active-preview exit settlement').not.toBe(true)
    expect(observed.states.length).toBeGreaterThan(0)
    const owners = [...new Map(observed.states.filter((entry: any) => entry.state.owner?.confirmed)
      .map((entry: any) => [entry.state.owner.pid, entry.state.owner])).values()] as Array<{ pid: number; startedTicks: string }>
    expect(owners, 'Actual ownership must be published during cancellation/settlement').toHaveLength(1)
    expect(facts.before.word.some((entry: any) => entry.pid === owners[0].pid)).toBe(false)
    expect(facts.after.word.some((entry: any) => entry.pid === owners[0].pid && entry.startedTicks === owners[0].startedTicks)).toBe(false)
    expect(facts.after.previewPowerShell).toHaveLength(0)
    const nativeSettlement = observed.states.some((entry: any) => entry.state.owner?.pid === owners[0].pid && entry.state.settled === true)
      || observed.cleanups.some((entry: any) => entry.state.pid === owners[0].pid && entry.state.settled === true)
    expect(nativeSettlement, 'Actual native state or cleanup receipt confirms settlement').toBe(true)
    expect(observed.events.some((event: any) => event.type === 'before-quit')).toBe(true)
    const exitReceipt = observed.events.findLast((event: any) => event.type === 'process-exit')
    expect(exitReceipt, 'Main process exit is observed without forcing app.exit').toBeTruthy()
    expect(exitReceipt.invocationExists, 'Service scratch is removed before the main process exits').toBe(false)
    expect(exitReceipt.owners.every((owner: any) => owner.pidAlive === false)).toBe(true)
    expect(facts.exit.code).toBe(0); expect(facts.exit.signal).toBeNull()
    expect(facts.invocationRemoved && facts.sourceUnchanged && facts.workspaceFileUnchanged).toBe(true)
    expect(observed.errors).toEqual([])
    facts.status = 'passed'; facts.closeToMainExitMs = facts.exit.at - observed.closeRequestedAt
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    persist()
    throw error
  } finally {
    // Failure cleanup also requests only normal window close. Never force a success or kill unknown Word.
    if (app && launchedProcess && launchedProcess.exitCode === null && launchedProcess.signalCode === null) {
      facts.failureCleanup = { at: Date.now(), action: 'normal-window-close-only' }; persist()
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find(window => window.isVisible())?.close() }).catch(error => { facts.failureCleanup.error = String(error) })
      await expect.poll(() => launchedProcess!.exitCode !== null || launchedProcess!.signalCode !== null,
        { timeout: 30000, intervals: [250] }).toBe(true).catch(error => { facts.failureCleanup.waitFailure = String(error) })
    }
    facts.observation = readJson(observation)
    facts.sourceUnchanged = readFileSync(source).equals(sourceBytes)
    facts.workspaceFileUnchanged = readFileSync(filename).equals(sourceBytes)
    facts.finishedAt = Date.now(); persist()
    await info.attach('Word normal-exit preview evidence', { path: evidence, contentType: 'application/json' })
  }
})
