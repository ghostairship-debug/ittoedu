import { UserFacingError } from '../../../shared/errors'

/** Expected editing refusals must retain their actionable text across Worker and IPC. */
export function docxEditError(message: string): UserFacingError {
  return new UserFacingError('无法完成文档编辑', message, '请按提示调整当前选择或设置后重试。')
}
