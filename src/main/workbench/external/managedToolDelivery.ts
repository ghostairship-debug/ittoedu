import { MODEL_DELIVERY_BYTES, modelJsonBytes, modelJsonFits } from '../../../core/tools/modelDeliveryBudget'
import { projectObservationResult, viewCheckModelResult } from '../../../core/tools/modelToolResult'
import type { PreparedToolImage, ToolResult } from '../../../shared/workbench/tools'
import { prepareModelImage } from '../execution/ExecutionModelImageProjection'
import type { HtmlActionObservation } from '../observation/HtmlActionService'

export const managedOperationRead = (ticket: string, keys?: readonly (string | number)[]) =>
  ({ tool: 'file.read', input: { source: 'operation', ticket, ...(keys && { keys }) } })

/** Only managed ACP consumers use local defaults. Public MCP and complete
 * observations keep their original shape. Never reinterpret authored JSON. */
export function managedHtmlOverview(name: string, result: ToolResult) {
  if (name === 'view.check') result = viewCheckModelResult(result, true)
  else if (!/^(?:html|view)\.(?:observe|click|input|navigate)$/.test(name)) return
  if (result.kind !== 'read' || !result.data
    || 'modelDelivery' in result) return
  const page = result.data as Partial<HtmlActionObservation>
  if (!page.elementsPage || page.elementsPage.detail === 'full' || !page.identity?.url || !Array.isArray(page.elements)
    || (page.source !== 'isolated-html-preview' && page.source !== 'live-html-preview')) return
  return page
}

export function managedObservationResult(name: string, result: ToolResult, ticket: string, detail: unknown,
  previous?: ToolResult, read: { tool: string; input: Record<string, unknown> } = managedOperationRead(ticket, ['data'])) {
  return projectObservationResult(name, result, { detail, previous, read })
}

/** A dual review sends compact frames only. Original pixels stay on the operation ticket. */
export async function managedReviewPreview(image: PreparedToolImage, ticket: string, index: number) {
  const originalRead = managedOperationRead(ticket, ['images', index])
  const projected = await prepareModelImage(image.bytes, image.mimeType, undefined, 768, true).catch(() => null)
  if (!projected) return { modelImage: { originalRead, notice: '本幅预览未生成，可用 originalRead 读取原图。' } }
  const { width, height, mimeType, byteLength } = projected.facts
  const url = projected.image.image_url.url
  return { modelImage: { width, height, mimeType, byteLength, originalRead },
    content: { type: 'image' as const, data: url.slice(url.indexOf(',') + 1), mimeType } }
}

/** Keep the original metadata and a same-ticket address. A failed or larger
 * derivative must not prevent the existing authorized pixels reaching ACP. */
export async function managedObservationPreview(page: Partial<HtmlActionObservation>, image: PreparedToolImage, ticket: string, receipt?: ToolResult) {
  const viewport = page.viewport ?? page.observationScope?.viewport
  if (page.source !== 'isolated-html-preview' || !viewport || image.mimeType !== 'image/png') return
  const projected = await prepareModelImage(image.bytes, image.mimeType, undefined, undefined, true, viewport).catch(() => null)
  if (!projected?.cssOverview) return
  const { width, height, mimeType, byteLength } = projected.facts
  const modelImage = { width, height, mimeType, byteLength,
    originalRead: managedOperationRead(ticket, ['images', 0]),
    notice: '当前图按 CSS 视口缩放并有损压缩。细节按 originalRead 取同次原图，句柄仍以最新观察为准。' }
  if (receipt && (receipt.kind !== 'read' || 'modelDelivery' in receipt)) return
  const data = receipt ? receipt.data as object : page
  if (!modelJsonFits({ ...receipt, kind: 'read', data: { ...data, modelImage } }, MODEL_DELIVERY_BYTES)) return
  const url = projected.image.image_url.url
  const encoded = url.slice(url.indexOf(',') + 1)
  if (encoded.length + modelJsonBytes(modelImage) >= 4 * Math.ceil(image.bytes.byteLength / 3)) return
  return { modelImage, content: { type: 'image' as const, data: encoded, mimeType } }
}
