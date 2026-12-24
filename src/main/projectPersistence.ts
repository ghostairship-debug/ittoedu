import { isNativeProjectFilename } from '../shared/nativeProjectFile'
import crypto from 'node:crypto'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { app } from 'electron'
import type { RecentProjectEntry } from '../shared/ipcTypes'
import type { DocumentSaveFact } from '../shared/workbench/documentSave'

const MAX_RECENT_PROJECTS = 12
const RECENT_FILE_VERSION = 1

interface RecentProjectsFile {
  version: typeof RECENT_FILE_VERSION
  projects: RecentProjectEntry[]
}

let persistenceQueue: Promise<void> = Promise.resolve()

function withPersistenceLock<T>(operation: () => Promise<T>): Promise<T> {
  const result = persistenceQueue.then(operation, operation)
  persistenceQueue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

function persistenceDirectory(): string {
  return path.join(app.getPath('userData'), 'project-data')
}

function recentProjectsPath(): string {
  return path.join(persistenceDirectory(), 'recent-projects.json')
}

function canonicalPath(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLocaleLowerCase('en-US') : resolved
}

function hasProjectExtension(value: string): boolean {
  return isNativeProjectFilename(value)
}

function isFiniteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function parseRecentProject(value: unknown): RecentProjectEntry | null {
  if (typeof value !== 'object' || value === null) return null
  const candidate = value as Record<string, unknown>
  if (
    typeof candidate.path !== 'string' ||
    candidate.path.length === 0 ||
    !path.isAbsolute(candidate.path) ||
    !hasProjectExtension(candidate.path) ||
    typeof candidate.name !== 'string' ||
    candidate.name.length === 0 ||
    !isFiniteTimestamp(candidate.lastOpenedAt)
  ) {
    return null
  }
  return {
    path: path.resolve(candidate.path),
    name: path.basename(candidate.path),
    lastOpenedAt: candidate.lastOpenedAt,
  }
}

async function atomicWrite(filePath: string, data: Uint8Array | string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const temporaryPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${crypto.randomUUID()}.tmp`,
  )
  try {
    await fs.writeFile(temporaryPath, data, { flag: 'wx' })
    await fs.rename(temporaryPath, filePath)
  } catch (error) {
    await fs.unlink(temporaryPath).catch(() => undefined)
    throw error
  }
}

async function readJsonFile(filePath: string): Promise<unknown> {
  try {
    const stats = await fs.stat(filePath)
    if (!stats.isFile() || stats.size <= 0) return null
    return JSON.parse(await fs.readFile(filePath, 'utf8')) as unknown
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    return null
  }
}

async function readRecentProjectsUnsafe(): Promise<RecentProjectEntry[]> {
  const raw = await readJsonFile(recentProjectsPath())
  if (typeof raw !== 'object' || raw === null) return []
  const file = raw as Record<string, unknown>
  if (file.version !== RECENT_FILE_VERSION || !Array.isArray(file.projects)) return []

  const unique = new Map<string, RecentProjectEntry>()
  for (const item of file.projects) {
    const parsed = parseRecentProject(item)
    if (!parsed) continue
    const key = canonicalPath(parsed.path)
    const existing = unique.get(key)
    if (!existing || parsed.lastOpenedAt > existing.lastOpenedAt) unique.set(key, parsed)
  }
  return [...unique.values()]
    .sort((left, right) => right.lastOpenedAt - left.lastOpenedAt)
    .slice(0, MAX_RECENT_PROJECTS)
}

async function filterExistingProjects(
  projects: RecentProjectEntry[],
): Promise<RecentProjectEntry[]> {
  const checked = await Promise.all(
    projects.map(async (project) => {
      try {
        const stats = await fs.stat(project.path)
        return stats.isFile() && hasProjectExtension(project.path) ? project : null
      } catch {
        return null
      }
    }),
  )
  return checked.filter((project): project is RecentProjectEntry => project !== null)
}

async function writeRecentProjectsUnsafe(projects: RecentProjectEntry[]): Promise<void> {
  const file: RecentProjectsFile = {
    version: RECENT_FILE_VERSION,
    projects: projects.slice(0, MAX_RECENT_PROJECTS),
  }
  await atomicWrite(recentProjectsPath(), `${JSON.stringify(file, null, 2)}\n`)
}

async function readAndPruneRecentProjectsUnsafe(): Promise<RecentProjectEntry[]> {
  const stored = await readRecentProjectsUnsafe()
  const existing = await filterExistingProjects(stored)
  if (existing.length !== stored.length) await writeRecentProjectsUnsafe(existing)
  return existing
}

export function listRecentProjects(): Promise<RecentProjectEntry[]> {
  return withPersistenceLock(() => readAndPruneRecentProjectsUnsafe())
}

export function forgetRecentProject(filePath: string): Promise<RecentProjectEntry[]> {
  return withPersistenceLock(async () => {
    const key = canonicalPath(filePath)
    const projects = (await readRecentProjectsUnsafe()).filter(item => canonicalPath(item.path) !== key)
    await writeRecentProjectsUnsafe(projects)
    return projects
  })
}

// Recent history is best-effort and must never turn a successful save into a failure.
export function rememberRecentProject(path: string) {
  void recordRecentProject(path).catch(error => console.error('更新最近工程列表失败', error))
}

export function rememberSavedProject(fact: DocumentSaveFact) {
  if (fact.status === 'saved' && fact.savedBinding) rememberRecentProject(fact.savedBinding.path)
}

export function recordRecentProject(filePath: string): Promise<void> {
  return withPersistenceLock(async () => {
    const resolved = path.resolve(filePath)
    if (!path.isAbsolute(resolved) || !hasProjectExtension(resolved)) return
    try {
      const stats = await fs.stat(resolved)
      if (!stats.isFile()) return
    } catch {
      return
    }

    // Stat the whole list on demand only, not on every document save.
    const existing = await readRecentProjectsUnsafe()
    const key = canonicalPath(resolved)
    const next: RecentProjectEntry[] = [
      {
        path: resolved,
        name: path.basename(resolved),
        lastOpenedAt: Date.now(),
      },
      ...existing.filter((project) => canonicalPath(project.path) !== key),
    ]
    await writeRecentProjectsUnsafe(next)
  })
}
