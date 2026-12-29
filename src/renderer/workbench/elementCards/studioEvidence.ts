import { originalMedia, type InputAttachmentReference } from '../../../shared/workbench/attachments'
import type { AttachmentsDesktopAPI } from '../../../shared/workbench/attachmentsDesktop'
import { settingsAcceptAudio, type ExecutionSettingsView } from '../../../shared/workbench/executionSettings'
import type { MediaEvidence, MediaInput } from '../../editing/media/MediaEditContext'

/** Register only media that the selected model can receive. Inline references
 * use the same verified snapshots as manual attachments, never editable targets. */
export async function prepareStudioEvidence(evidence: MediaEvidence, options: {
  api?: Pick<AttachmentsDesktopAPI, 'receive'>
  settings: ExecutionSettingsView
  canReceiveImage: boolean
  manualImages: boolean
  alive(): void
}) {
  const { api, settings, alive } = options
  const attachments: InputAttachmentReference[] = [], notices: string[] = [], unavailable: string[] = []
  const attach = async (file: MediaInput, kind: 'image' | 'audio') => {
    alive()
    const snapshot = await api!.receive({ requestId: crypto.randomUUID(), source: 'file', name: file.name,
      bytes: file.bytes, mediaType: file.mimeType })
    alive()
    const representation = kind === 'image' ? snapshot.representations.find(item => item.kind === 'image') : originalMedia(snapshot)
    if (!representation || kind === 'audio' && representation.mediaType !== 'audio/wav')
      throw new Error(`无法读取“${file.name}”，请重新选择后发送。`)
    attachments.push({ attachmentId: snapshot.id, representationId: representation.id, role: 'reference', delivery: 'inline' })
  }
  if (evidence.images?.length) {
    if (api && options.canReceiveImage) {
      for (const image of evidence.images) await attach(image, 'image')
      notices.push(`附带 ${evidence.images.length} 张画面`)
    } else unavailable.push(api ? '当前模型不支持图片，未附画面' : '附件服务不可用，未附画面')
  }
  if (evidence.audio) {
    if (api && settingsAcceptAudio(settings, options.manualImages || attachments.length > 0)) {
      await attach(evidence.audio, 'audio')
      notices.push('附带选段音频')
    } else unavailable.push(api ? '当前模型未启用音频输入，未附声音' : '附件服务不可用，未附声音')
  }
  const limitation = unavailable.length ? unavailable.join('。') + '。请只依据本次实际提供的材料，勿推测缺失的画面或语音。' : ''
  return { attachments, instruction: [evidence.instruction, limitation].filter(Boolean).join('\n'),
    notice: [...notices, ...unavailable].join(' · ') }
}
