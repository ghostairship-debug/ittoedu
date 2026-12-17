import type { OpenProjectFileResult } from './ipcTypes'
import { z } from 'zod'
import { lessonIdentitySchema, lessonDocumentRoleSchema, lessonRelativePathSchema, type LessonWorkspace, type LessonProject } from './lessonWorkspace'

const directory = z.string().min(1).max(32767)
export const lessonDesktopRequestSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('choose-workspace'), create: z.boolean().optional() }).strict(),
  z.object({ operation: z.literal('create-office'), directory, format: z.enum(['docx', 'xlsx', 'pptx']),
    name: z.string().trim().max(255).optional(), openPaths: z.array(directory) }).strict(),
  z.object({ operation: z.literal('choose-project-directory'), directory }).strict(),
  z.object({ operation: z.literal('recent-workspaces') }).strict(),
  z.object({ operation: z.literal('open-workspace'), directory }).strict(),
  z.object({ operation: z.literal('open-workspace-folder'), workspaceId: z.string().min(1).max(256), entryId: z.string().min(1).max(256) }).strict(),
  z.object({ operation: z.literal('remove-workspace'), directory }).strict(),
  z.object({ operation: z.literal('list-directory'), directory }).strict(),
  z.object({ operation: z.literal('open-project'), path: directory }).strict(),
  z.object({ operation: z.literal('open-external'), path: directory }).strict(),
  z.object({ operation: z.literal('open-link'), url: z.string().min(1) }).strict(),
  z.object({ operation: z.literal('create-lesson'), directory, name: z.string().min(1).max(200) }).strict(),
  z.object({ operation: z.literal('open-lesson'), directory: directory.optional(), asCopy: z.boolean().optional() }).strict(),
  z.object({ operation: z.literal('list-lessons'), directory }).strict(),
  z.object({ operation: z.literal('list-projects'), directory }).strict(),
  z.object({ operation: z.literal('create-project'), directory, name: z.string().trim().min(1).max(200), path: directory.optional() }).strict(),
  z.object({ operation: z.literal('remove-project'), directory, path: directory }).strict(),
  z.object({ operation: z.literal('register-document'), lesson: lessonIdentitySchema, role: lessonDocumentRoleSchema, relativePath: lessonRelativePathSchema }).strict(),
])
export type LessonDesktopRequest = z.infer<typeof lessonDesktopRequestSchema>
export type WorkspaceFolderSelection = Pick<Extract<LessonDesktopRequest, { operation: 'open-workspace-folder' }>, 'workspaceId' | 'entryId'>
export interface LessonDirectoryEntry { name: string; path: string; kind: 'directory' | 'file' }
export interface LessonDesktopResult {
  projectFile?: OpenProjectFileResult
  createdFile?: LessonDirectoryEntry
  cancelled?: boolean
  directory?: string
  recent?: string[]
  entries?: LessonDirectoryEntry[]
  lesson?: LessonWorkspace
  lessons?: LessonWorkspace[]
  project?: LessonProject
  projects?: LessonProject[]
  opened?: boolean
  openError?: string
}
