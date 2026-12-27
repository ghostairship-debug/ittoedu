import { ZodError } from 'zod'
import { UserFacingError } from '../shared/errors'
import { DocumentSaveFailure } from '../shared/workbench/documentSave'
import { diagnosticLog } from './diagnosticLog'
import { diagnosticFailureDetails } from './diagnosticPrivacy'

export interface DesktopErrorPayload {
  code: string
  title: string
  message: string
  suggestion: string
}

export class DesktopOperationError extends Error {
  constructor(
    public readonly code: string,
    public readonly title: string,
    message: string,
    public readonly suggestion: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'DesktopOperationError'
  }
}

interface ErrorWithCode {
  code?: unknown
}

function systemErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as ErrorWithCode).code
  return typeof code === 'string' ? code : undefined
}

/** Diagnostic output must never make IPC error normalization fail (for example, a closed stderr pipe). */
function recordDesktopError(error: unknown, operation?: string): void {
  try {
    void diagnosticLog.append({
      source: 'main',
      message: error instanceof Error ? error.message : 'IPC 操作失败',
      stack: error instanceof Error ? error.stack : undefined,
      details: { ...diagnosticFailureDetails(error), operation },
    }).catch(() => undefined)
  } catch { /* The IPC envelope remains available even when diagnostics cannot be written. */ }
}

export function normalizeDesktopError(
  error: unknown,
  fallback: DesktopErrorPayload,
): DesktopErrorPayload {
  // Errors written for the teacher (a damaged course file, a missing asset) keep their own words; only unexpected
  // exceptions fall back to the operation's generic message.
  if (error instanceof DesktopOperationError || error instanceof UserFacingError) {
    recordDesktopError(error, fallback.code)
    const causeCode = systemErrorCode(error.cause)
    if (causeCode === 'ENOSPC') {
      return {
        code: 'DISK_FULL',
        title: error.title,
        message: '磁盘可用空间不足，文件未能写入。',
        suggestion: '请清理磁盘空间或改存到其他磁盘后重试。',
      }
    }
    if (
      causeCode === 'EACCES' ||
      causeCode === 'EPERM' ||
      causeCode === 'EROFS'
    ) {
      return {
        code: 'FILE_PERMISSION_DENIED',
        title: error.title,
        message: '没有权限访问所选文件或目录。',
        suggestion: '请关闭占用该文件的程序，或选择有写入权限的位置后重试。',
      }
    }
    return {
      code: error instanceof DesktopOperationError ? error.code : fallback.code,
      title: error.title,
      message: error.message,
      suggestion: error.suggestion,
    }
  }

  if (error instanceof ZodError) {
    recordDesktopError(error, fallback.code)
    return {
      code: 'INVALID_ARGUMENT',
      title: '操作未完成',
      message: '收到的操作参数无效。',
      suggestion: '请重试；如果问题持续出现，请重新启动编辑器。',
    }
  }

  const code = systemErrorCode(error)
  recordDesktopError(error, fallback.code)

  if (error instanceof DocumentSaveFailure && error.publication === 'not-published') {
    const cause = error.cause as NodeJS.ErrnoException | undefined
    // Creating the output folder can fail before staging. On Windows, opening
    // the candidate under a regular file reports ENOENT instead of ENOTDIR.
    const blockedFolder = code === 'EEXIST' && cause?.syscall === 'mkdir'
    const missingFolder = (code === 'ENOTDIR' || code === 'ENOENT') && cause?.syscall === 'open'
      && cause.path?.endsWith('.tmp')
    if (blockedFolder || missingFolder) return {
      code: 'SAVE_LOCATION_UNAVAILABLE',
      title: '保存位置不可用',
      message: blockedFolder ? '要创建的文件夹与已有文件同名。' : '所选路径下找不到可用的文件夹。',
      suggestion: '请选择其他文件夹，或重新连接保存位置后重试。',
    }
  }

  if (error instanceof DocumentSaveFailure && code === 'resource-conflict' && error.publication === 'not-published') {
    return {
      code: 'DOCUMENT_RESOURCE_CONFLICT',
      title: '关联文件冲突，正文未保存',
      message: error.message,
      suggestion: '如果改过关联文件，请先保存它，再保存正文。要保留两个版本，可将正文另存到空文件夹。',
    }
  }

  if (code === 'ENOSPC') {
    return {
      code: 'DISK_FULL',
      title: '保存失败',
      message: '磁盘可用空间不足，文件未能写入。',
      suggestion: '请清理磁盘空间或改存到其他磁盘后重试。',
    }
  }

  if (code === 'EPERM' && error instanceof DocumentSaveFailure && error.publication === 'not-published'
    && (error.cause as NodeJS.ErrnoException)?.syscall === 'rename') {
    return {
      code: 'FILE_PERMISSION_DENIED',
      title: '未能替换原文件',
      message: '文件可能正被占用，或缺少替换权限。当前稿已保留。',
      suggestion: '解除占用后再保存，或将当前稿另存到新文件。',
    }
  }

  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return {
      code: 'FILE_PERMISSION_DENIED',
      title: fallback.title,
      message: '没有权限访问所选文件或目录。',
      suggestion: '请关闭占用该文件的程序，或选择有写入权限的位置后重试。',
    }
  }

  return fallback
}
