import { test, expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'
import { expectXlsxPreservedParts } from './helpers/xlsxPreservation'

test('saved actual-model Excel result preserves native content and restores its shared History in a new process', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(120000)
  const priorPath = resolve('output/office-complete-20261104/actual-model/xlsx-COstVS/model-evidence.json')
  const priorBytes = readFileSync(priorPath), prior = JSON.parse(priorBytes.toString('utf8'))
  expect(prior.status).toBe('failed'); expect(prior.phase).toBe('explicit-save'); expect(prior.failure).toMatch(/^\[Content_Types\]\.xml/)
  expect(prior.runs).toHaveLength(2); expect(prior.runs.map((run: any) => run.status)).toEqual(['completed', 'completed'])
  expect(prior.runs[1].tools.some((tool: any) => tool.name === 'office.acceptCandidate' && tool.result?.kind === 'read' && tool.result.data.saved === false)).toBe(true)
  const root = resolve('output/office-complete-20261104/actual-model-recovery'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), f = { directory, workspace: prior.workspace, profile: join(prior.directory, 'profile') }
  const file = prior.file as string, savedBytes = readFileSync(file), hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
  const facts: Record<string, any> = { directory, file, workspace: prior.workspace, format: 'xlsx', status: 'running', phase: 'preservation-and-cold-process',
    priorFailedEvidence: { path: priorPath, sha256: hash(priorBytes), jobId: '1793767323796-1221e42e' }, originalFailure: prior.failure,
    recoveryReason: 'The previous run completed both real model turns, shared undo/redo and explicit save. Its byte oracle incorrectly rejected removal of the invalid calculation chain before cold-open; this run checks the exact allowed metadata change and completes the missing cold process step.',
    sourceSha256: hash(savedBytes), sourceBuildIdentity: 'output/office-complete-20261104/source-build-third-identity.json', runs: prior.runs }
  const saved = inspectOfficeContent(savedBytes, 'xlsx'); if (saved.format !== 'xlsx') throw new Error('Expected workbook')
  const data = saved.sheets.find(sheet => sheet.name === 'Data')!, finalParts = unzipSync(savedBytes)
  expect(data.cells.find(cell => cell.cell === 'B2')?.value).toBe(31)
  expect(data.cells.find(cell => cell.cell === 'B3')).toMatchObject({ formula: 'SUM(B2,5)', value: 36 })
  expect(saved.sheets.find(sheet => sheet.name === 'Unchanged')!.cells.find(cell => cell.cell === 'B1')).toMatchObject({ formula: 'Data!B2*2', value: 62 })
  expect(strFromU8(finalParts['xl/workbook.xml'])).toContain('ReviewBudget')
  expect(strFromU8(finalParts[data.part!])).toContain('F5:F10')
  expectXlsxPreservedParts(unzipSync(readFileSync(resolve(prior.nativeOriginal))), finalParts, ['xl/workbook.xml', data.part!])
  const { app, page } = await launchM20(f, { visible: true }), errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  try {
    expect(app.process().pid).not.toBe(prior.runtime.pid)
    facts.runtime = await app.evaluate(({ app }) => ({ pid: process.pid, appPath: app.getAppPath(), packaged: app.isPackaged, userData: app.getPath('userData') }))
    await chooseM20Workspace(app, page, f.workspace); await m20Row(page, '项目预算.xlsx').dblclick()
    const editor = page.locator('.office-sheet-editor').filter({ visible: true })
    await editor.getByRole('button', { name: 'Data', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Data!B2', exact: true })).toHaveValue('31.00', { timeout: 45000 })
    await expect(page.getByRole('textbox', { name: 'Data!B3', exact: true })).toHaveValue('36')
    const current = await page.evaluate(async path => window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true }), file)
    expect(current?.inspection).toEqual(saved); expect(current?.history.undoDepth).toBeGreaterThan(0)
    expect(current?.draftDirty).toBe(false); expect(readFileSync(file)).toEqual(savedBytes); expect(readFileSync(priorPath)).toEqual(priorBytes)
    expect(errors).toEqual([]); facts.savedInspection = saved; facts.history = current?.history; facts.errors = errors; facts.status = 'passed'; facts.phase = 'complete'
    writeFileSync(join(directory, 'recovered-model-evidence.json'), JSON.stringify(facts, null, 2))
    await m20Evidence(info, f, page, facts)
  } catch (error) { facts.status = 'failed'; facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})
