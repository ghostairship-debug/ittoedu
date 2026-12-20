import { resourceContentSha256 } from '../../../shared/resourceContent'
import { UserFacingError } from '../../../shared/errors'
import type { EmbeddedOfficeRequest, EmbeddedOfficeSnapshot } from '../../../shared/workbench/embeddedOffice'
import { blankOfficeContent } from './blankOfficeContent'
import { applyOfficeContent } from './OfficeContentService'
import { inspectDocx } from './docxContent'
import { inspectPptx } from './pptxContent'
import { validateOfficeCandidate } from './officeCandidate'
import { OfficePackage } from './officePackage'
import { projectEmbeddedFields } from './workspaceFields'
import { mergeOfficeContent, mergeReturnedPptx } from './officeDraftMerge'
import { OfficeDraftMergeConflict } from './officeDraftMergeError'

/** A pure projection of an adopted asset. FileArtifactBinding here is an editor
 * revision token, never a path to open or a second Office history. */
export async function projectEmbeddedOffice(input: EmbeddedOfficeRequest): Promise<EmbeddedOfficeSnapshot> {
  const { id, format, name, bytes, content, replacement, expectedVersion, fieldEdit } = input
  if (content && content.format !== format) throw new Error('编辑类型与内嵌原件不一致。')
  if ((content || replacement || fieldEdit) && !bytes) throw new Error('内嵌文档缺少待编辑的原件。')
  if (fieldEdit && (content || replacement)) throw new Error('请先完成文档编辑，再修改关联。')
  const previous = bytes && resourceContentSha256(bytes)
  if (expectedVersion !== undefined && expectedVersion !== previous)
    throw new Error('内嵌文档已改变，请重新读取后再编辑。')
  if (replacement) {
    if (format !== 'pptx' || content) throw new Error('演示画布的完整文件提交不能与其他操作混用。')
    validateOfficeCandidate(bytes!, replacement, format)
  }
  const paragraphOrders: Record<number, number[]> = {}
  const prepared = content ? await applyOfficeContent(bytes, { ...content, operation: 'edit' }, paragraphOrders)
    : bytes === undefined ? await applyOfficeContent(undefined, blankOfficeContent(format)) : undefined
  let current = prepared?.bytes ?? replacement ?? bytes!
  if (input.mergeOffice) {
    const { base, version, incoming } = input.mergeOffice
    const name = format === 'pptx' ? 'PPT' : 'Word'
    if (!bytes || content || replacement || fieldEdit || resourceContentSha256(base) !== version)
      throw new Error('无法确认 ' + name + ' 共同基稿，已保留工程内修改。')
    try {
      current = format === 'pptx' ? mergeReturnedPptx(base, bytes, incoming)
        : (await mergeOfficeContent(base, { format, bytes: incoming, changedParts: [], diagnostics: [] }, bytes)).bytes
    } catch (error) {
      if (!(error instanceof OfficeDraftMergeConflict)) throw error
      throw new UserFacingError('文档未合并', name + ' 修改冲突：' + error.reason + '。', '已保留工程稿，请查看来源差异。')
    }
  }
  const pkg = new OfficePackage(current)
  const fieldInfo = projectEmbeddedFields(pkg, fieldEdit)
  // Flush updated XML before inspecting it so PPT part revisions match the bytes.
  const source = pkg.changed.size ? pkg.save() : current
  const inspection = format === 'docx' ? inspectDocx(pkg) : inspectPptx(pkg)
  if (inspection.format !== format) throw new Error('读取的专业文档格式不一致。')
  const filename = name?.trim().split(/[\\/]/).pop() || (format === 'docx' ? '文档' : '演示文稿')
  const extension = '.' + format
  const path = 'glx:' + encodeURIComponent(id) + '/' + filename + (filename.toLowerCase().endsWith(extension) ? '' : extension)
  return {
    binding: { path, fileVersion: source === bytes ? previous! : resourceContentSha256(source), bindingVersion: 1 },
    bytes: source, inspection, fieldInfo, history: { undoDepth: 0, redoDepth: 0, entries: [] },
    ...(Object.keys(paragraphOrders).length && { paragraphOrders }),
    ...(prepared?.diagnostics.length ? { diagnostics: prepared.diagnostics } : {}),
  }
}
