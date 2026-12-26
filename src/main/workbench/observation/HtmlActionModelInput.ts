import type { ModelChatMessage } from '../../../shared/workbench/modelProvider'
import type { PreparedToolImage } from '../../../shared/workbench/tools'
import type { ObservationResult } from '../../../shared/workbench/toolPorts'
import type { HtmlActionObservation } from './HtmlActionService'

export function observationPng(image: ObservationResult['image'], bytes: Uint8Array): string {
  if (!image || image.mimeType !== 'image/png' || bytes.byteLength !== image.byteLength
    || !Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    throw new Error('观察图像资源与回执不符')
  return `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
}

/** Only the final frame has actionable geometry. Keep the timing next to the
 * samples and the full sequence together when the conversation is archived. */
export function observationFrameMessage(text: string, input: {
  observation: Pick<ObservationResult, 'image' | 'actionReceipt'>
  bytes: Uint8Array; motion?: readonly PreparedToolImage[]; detail?: 'auto' | 'low' | 'high'
}): ModelChatMessage {
  const { image, actionReceipt } = input.observation
  const motion = actionReceipt?.motion
  const samples = motion?.frames.filter(frame => frame.image.resourceId !== image.resourceId) ?? []
  const parts = samples.flatMap(({ image }, index) => {
    const captured = input.motion?.[index]
    return captured ? [{ type: 'image_url', image_url: { url: observationPng(image, captured.bytes), detail: 'low' } }] : []
  })
  if (motion && parts.length) text += ` 输入耗时 ${motion.durationMs}ms。画面按 ${motion.frames.map(frame => frame.atMs).join('、')}ms 排列，0 为输入前，末张为输入后。`
  return { role: 'user', content: [{ type: 'text', text }, ...parts,
    { type: 'image_url', image_url: { url: observationPng(image, input.bytes), detail: input.detail ?? 'auto' } }] }
}

/** Delivers a captured HTML frame only after all receipts in that tool turn. */
export function htmlActionModelMessage(input: { toolCallId: string; target: string;
  detail?: 'auto' | 'low' | 'high'
  motion?: readonly PreparedToolImage[]
  toolName?: 'html.observe' | 'html.navigate' | 'html.click' | 'html.input' | 'view.observe' | 'view.click' | 'view.input' | 'view.check';
  observation: HtmlActionObservation; bytes: Uint8Array }): ModelChatMessage {
  const { observation } = input
  // The paired receipt owns the full version and page identity. Keep both lookup keys for historical pixels.
  return observationFrameMessage(`工具 ${input.toolName ?? 'html.observe'} 后的真实画面。toolCallId=${input.toolCallId}; resourceId=${observation.image.resourceId}; revision=${observation.identity.revision}; generation=${observation.generation}; target=${input.target}。仅用最新观察回执的句柄。`, input)
}
