import { createHash } from 'node:crypto'
import type { HostImageInput, HostImageReference } from '../../../core/tools/imageResource'
import type { ImageEditorRequest } from '../../../shared/workbench/imageResultsDesktop'
import type { ImageGenerationRequest, ImageModelSelection } from '../../../shared/workbench/images'
import { getImageDecoder } from '../imageDecoder'

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
/** Keep source and mask in memory only. The action, like a normal image job, records their identities. */
export function editorReceipt({ image, mask, ...input }: ImageEditorRequest) {
  return { ...input, imageDigest: image && hash(image), maskDigest: mask && hash(mask) }
}

const instructions = {
  retouch: '根据要求修改原图，保持构图、画幅及未提及的细节。',
  remove: '消除指定内容，依据周围的纹理、光照和透视自然补全背景。',
  style: '按要求转换画风，保持原图的主体位置、比例、构图和文字内容。',
  expand: '原图位于画布中央。将画面自然延伸到四周空白区域，保持中央原画原位，整幅输出。',
  cutout: '为第一张图生成严格对齐的灰度抠图蒙版。保留的主体纯白，去掉的背景纯黑，仅柔软边缘用灰度。只输出黑白蒙版，不要输出原图、文字、边框或透明棋盘。',
  generate: '请按教学内容绘制可用于课件的配图。',
}

type EditorJob = {
  request: ImageGenerationRequest
  admittedReferences: HostImageReference[]
  prepareResult?(image: HostImageInput): Promise<HostImageInput>
}

async function pngSize(bytes: Uint8Array) {
  const meta = await getImageDecoder()(bytes).metadata()
  if (meta.format !== 'png' || !meta.width || !meta.height) throw new Error('请从图片编辑器重新获取 PNG 画面。')
  return { width: meta.width, height: meta.height }
}

export async function prepareImageEditorJob(input: ImageEditorRequest, selection: ImageModelSelection,
  runId: string, jobId: string): Promise<EditorJob> {
  const { mode, route, prompt, documentId, quality } = input
  if (selection.imageModel !== route.model || selection.connection.id !== route.connectionId
    || selection.connection.revision !== route.connectionRevision) throw new Error('图片模型设置已变化，请核对新设置后再生成。')
  const request: ImageGenerationRequest = {
    runId, jobId, documentId, selection, operation: mode === 'generate' ? 'generate' : 'edit',
    prompt: [instructions[mode], prompt].filter(Boolean).join('\n'), output: { format: 'png', quality },
  }
  const admittedReferences: HostImageReference[] = []
  if (mode === 'generate') {
    if (!prompt) throw new Error('请描述希望生成的配图。')
    return { request, admittedReferences }
  }
  if (!input.image) throw new Error('请先选择要编辑的图片。')
  const sharp = getImageDecoder()
  let image = input.image, mask = input.mask
  let { width, height } = await pngSize(image)
  if (mode === 'expand') {
    const amount = (input.expandPercent ?? 20) / 100
    const x = Math.max(1, Math.round(width * amount)), y = Math.max(1, Math.round(height * amount))
    const margins = { left: x, right: x, top: y, bottom: y }
    image = await sharp(image).ensureAlpha().extend({ ...margins, background: '#00000000' }).png().toBuffer()
    mask = await sharp({ create: { width, height, channels: 3, background: '#000' } })
      .extend({ ...margins, background: '#fff' }).png().toBuffer()
    width += x * 2
    height += y * 2
  }
  const reference = (name: string, bytes: Uint8Array) => {
    admittedReferences.push({ referenceId: `editor-${name}:${hash(bytes)}`, bytes, mimeType: 'image/png', filename: name + '.png' })
  }
  reference('image', image)
  let weights: Buffer | undefined
  if (mask) {
    const size = await pngSize(mask)
    if (size.width !== width || size.height !== height) throw new Error('选区和图片尺寸不一致，请重新涂选。')
    weights = await sharp(mask).flatten({ background: '#000' }).greyscale().raw().toBuffer()
    if (!weights.some(weight => weight > 0)) throw new Error('选区为空，请重新涂选。')
    const normalized = await sharp(weights, { raw: { width, height, channels: 1 } }).png().toBuffer()
    reference('mask', normalized)
    request.prompt += mode === 'cutout'
      ? '\n第二张图的白色区域标出要保留的主体，请精确提取完整轮廓。'
      : '\n第二张图是选区蒙版。只编辑白色区域，黑色区域保持不变。输出第一张图的完整画幅，勿输出蒙版。'
  } else if (mode === 'remove' && !prompt) throw new Error('请涂选或说明需要消除的内容。')
  request.referenceIds = admittedReferences.map(item => item.referenceId)
  request.prompt += `\n保持原画幅比例 ${width}×${height}，像素位置对齐。`
  if (!weights && mode !== 'cutout') return { request, admittedReferences }

  // Both providers can take image guides. Pixel preservation is a host operation,
  // so a model that repaints the whole frame still cannot alter protected pixels.
  const prepareResult = async (output: HostImageInput): Promise<HostImageInput> => {
    const original = await sharp(image).toColourspace('srgb').ensureAlpha().raw().toBuffer()
    const result = sharp(output.bytes).resize(width, height, { fit: 'fill' })
    if (mode === 'cutout') {
      const matte = await result.flatten({ background: '#000' }).greyscale().raw().toBuffer()
      for (let i = 0; i < matte.length; i++) original[4 * i + 3] = Math.round(original[4 * i + 3]! * matte[i]! / 255)
    } else {
      const replacement = await result.toColourspace('srgb').ensureAlpha().raw().toBuffer()
      for (let i = 0; i < weights!.length; i++) {
        const weight = weights![i]! / 255
        if (!weight) continue
        const offset = i * 4
        const oldAlpha = (1 - weight) * original[offset + 3]!, newAlpha = weight * replacement[offset + 3]!
        const total = oldAlpha + newAlpha
        for (let j = offset; j < offset + 3; j++) {
          original[j] = total ? Math.round((oldAlpha * original[j]! + newAlpha * replacement[j]!) / total) : 0
        }
        original[offset + 3] = Math.round(total)
      }
    }
    const bytes = await sharp(original, { raw: { width, height, channels: 4 } }).png().toBuffer()
    return { bytes, filename: 'candidate.png', mimeType: 'image/png' }
  }
  return { request, admittedReferences, prepareResult }
}
