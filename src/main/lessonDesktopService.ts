import { isNativeProjectFilename } from '../shared/nativeProjectFile'
import { fileCapabilities } from '../shared/workbench/sourceFileKind'
import { authorizeWorkspaceFilesRoot, operateWorkspaceFiles } from './workbench/workspaceFilesDesktopService'
import { app, dialog, shell, type BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lessonDesktopRequestSchema, type LessonDesktopResult } from '../shared/lessonDesktopContract'
import { LessonWorkspaceService } from './lessonWorkspace'
import { LessonProjectRegistry } from './lessonProjects'
import { openSelectedProjectFile } from './fileDialogs'
import { createBlankOfficeFile } from './workbench/office/createBlankOfficeFile'
import { FileAccessQueue } from './workbench/FileAccessQueue'

let workspaces: LessonWorkspaceService | undefined
let projects: LessonProjectRegistry | undefined
const workspacePicks = new WeakMap<BrowserWindow, Promise<LessonDesktopResult>>()
const recentWorkspaceWrites = new FileAccessQueue()
const recentSchema = z.object({ version: z.literal(1), directories: z.array(z.string().min(1)).max(20) }).strict()
const recentWorkspacesPath = () => path.join(app.getPath('userData'), 'lesson-workspaces-v1.json')
function workspacePathKey(directory: string): string {
  const resolved = path.resolve(directory)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}
async function recentWorkspaces(): Promise<string[]> {
  try { return recentSchema.parse(JSON.parse(await fs.readFile(recentWorkspacesPath(), 'utf8'))).directories }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw new Error('最近工作空间记录不可用，请重新打开工作空间') }
}
async function writeRecentWorkspaces(directories: string[]): Promise<void> {
  const destination = recentWorkspacesPath(), temporary = `${destination}.${randomUUID()}.tmp`
  try { await fs.writeFile(temporary, JSON.stringify({ version: 1, directories }), { flag: 'wx' }); await fs.rename(temporary, destination) }
  finally { await fs.rm(temporary, { force: true }) }
}
async function openWorkspace(directory: string, fromRecent: boolean): Promise<LessonDesktopResult> {
  const real = await fs.realpath(directory)
  if (!(await fs.stat(real)).isDirectory()) throw new Error('请选择工作空间目录')
  return recentWorkspaceWrites.run(true, async () => {
    const key = workspacePathKey(real)
    const previous = await recentWorkspaces()
    const remaining = previous.filter(value => workspacePathKey(value) !== key)
    if (fromRecent && remaining.length === previous.length) throw new Error('请通过工作空间选择器授权新的目录')
    const recent = [real, ...remaining].slice(0, 20)
    await authorizeWorkspaceFilesRoot(real)
    await writeRecentWorkspaces(recent)
    return { directory: real, recent }
  })
}
export async function operateLessonDesktop(window: BrowserWindow, request: unknown): Promise<LessonDesktopResult> {
  const input = lessonDesktopRequestSchema.parse(request)
  workspaces ??= new LessonWorkspaceService(app.getPath('userData'))
  projects ??= new LessonProjectRegistry(app.getPath('userData'))
  switch (input.operation) {
    case 'open-link': {
      let url: URL
      try { url = new URL(input.url) }
      catch { return { opened: false, openError: '链接地址不完整，请复制链接后检查。' } }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return { opened: false, openError: '仅支持打开网页链接。' }
      try { await shell.openExternal(url.href); return { opened: true } }
      catch { return { opened: false, openError: '浏览器未能打开该链接，请复制链接后重试。' } }
    }
    case 'open-external': {
      // F06：失败始终返回明确回执，且此入口不执行程序或系统快捷方式。
      try {
        const filename = await fs.realpath(input.path)
        if (!fileCapabilities(input.path).externalOpenAllowed || !fileCapabilities(filename).externalOpenAllowed) {
          return { opened: false, openError: '不能从果铃运行可执行文件或系统快捷方式' }
        }
        const error = await shell.openPath(filename)
        return error ? { opened: false, openError: error } : { opened: true }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        return { opened: false, openError: code === 'ENOENT' ? '文件不存在，可能已被移动或删除' : error instanceof Error ? error.message : '系统应用未能打开该文件' }
      }
    }
    case 'create-office': return createBlankOfficeFile(window, input)
    case 'list-projects': return { projects: await projects.list(input.directory) }
    case 'create-project': return { project: await projects.designate(input.directory, input.name, input.path) }
    case 'remove-project': return { projects: await projects.remove(input.directory, input.path) }
    case 'open-project': {
      const filename = await fs.realpath(input.path)
      if (!isNativeProjectFilename(filename)) throw new Error('请选择 果铃工程文件（.glx）')
      return { projectFile: await openSelectedProjectFile(filename) }
    }
    case 'recent-workspaces': return { recent: await recentWorkspaces() }
    case 'remove-workspace': return recentWorkspaceWrites.run(true, async () => {
      const key = workspacePathKey(input.directory)
      const previous = await recentWorkspaces()
      const recent = previous.filter(value => workspacePathKey(value) !== key)
      if (recent.length !== previous.length) await writeRecentWorkspaces(recent)
      return { recent }
    })
    case 'choose-workspace': {
      const existing = workspacePicks.get(window)
      if (existing) return existing
      const pick = Promise.resolve().then(async (): Promise<LessonDesktopResult> => {
        const result = await dialog.showOpenDialog(window, { title: input.create ? '新建工作空间：选择或创建目录' : '打开工作空间', properties: ['openDirectory', 'createDirectory'] })
        if (result.canceled || !result.filePaths[0]) return { cancelled: true }
        return openWorkspace(result.filePaths[0], false)
      }).finally(() => { if (workspacePicks.get(window) === pick) workspacePicks.delete(window) })
      workspacePicks.set(window, pick)
      return pick
    }
    case 'choose-project-directory': {
      // V3.1：新建项目先弹系统选择文件夹位置；对话框内可直接新建文件夹。
      const result = await dialog.showOpenDialog(window, { title: '选择项目文件夹（可在对话框中新建文件夹）', defaultPath: input.directory, properties: ['openDirectory', 'createDirectory'] })
      if (result.canceled || !result.filePaths[0]) return { cancelled: true }
      return { directory: await fs.realpath(result.filePaths[0]) }
    }
    case 'open-workspace': return openWorkspace(input.directory, true)
    case 'open-workspace-folder': {
      const entry = await operateWorkspaceFiles({ type: 'resolve', workspaceId: input.workspaceId, entryId: input.entryId })
      if (entry.kind !== 'directory') throw new Error('请选择工作空间目录')
      return openWorkspace(entry.resolvedPath, false)
    }
    case 'list-directory': {
      const directory = await fs.realpath(input.directory)
      const entries = await fs.readdir(directory, { withFileTypes: true })
      return { directory, entries: entries.filter(entry => entry.isDirectory() || entry.isFile()).map(entry => ({ name: entry.name, path: path.join(directory, entry.name), kind: entry.isDirectory() ? 'directory' as const : 'file' as const })).sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name, 'zh-CN') : a.kind === 'directory' ? -1 : 1) }
    }
    case 'create-lesson': {
      const lesson = await workspaces.create(input.directory, input.name)
      return { lesson }
    }
    case 'open-lesson': {
      let directory = input.directory
      if (!directory) {
        const result = await dialog.showOpenDialog(window, { title: '打开课例目录', properties: ['openDirectory'] })
        if (result.canceled || !result.filePaths[0]) return { cancelled: true }
        directory = result.filePaths[0]
      }
      const lesson = await workspaces.open(directory, { asCopy: input.asCopy })
      return { lesson }
    }
    case 'list-lessons': return { lessons: await workspaces.list(input.directory) }
    case 'register-document': return { lesson: await workspaces.registerDocument(input.lesson, input.role, input.relativePath) }
  }
}
