import { getImageDecoder } from '../imageDecoder'
import { imageThumbnail, PREVIEW_MAX_BYTES, PREVIEW_SIZE } from '../imageThumbnail'
import { SUPPORTED_IMAGE_MIME_TYPES } from '../../../shared/constants'
import type { AssetSource } from '../../../shared/contracts/media-v1'
import type { HostImageInput } from '../../../core/tools/imageResource'
import { LibraryUnavailableError, type AssetHttpPort, type ImageSearchInput, type ImageSearchPage, type OpenImageCandidate, type OpenLibrary } from './assetSourceTypes'
import { openLibrarySource, webImageLicense } from './licensePolicy'
import type { WebOpenResult } from '../network/WebResearchService'
import { searchOpenverse } from './openverse'
import type { PixabaySource } from './pixabay'
import { commonsRendition, searchCommons, readCommonsSourcePage } from './wikimediaCommons'

/** 课件用图取宽约 1600 像素的版本，更大的原图在本机缩小。 */
export const FETCH_WIDTH = 1600
// Openverse 的缩略图接口只认含 */* 的 Accept（image/* 返回 406）。
const IMAGE_ACCEPT = 'image/*,*/*;q=0.8'
const libraryNames: Record<OpenLibrary, string> = { openverse: 'Openverse', 'wikimedia-commons': 'Wikimedia Commons', pixabay: 'Pixabay' }

/** 给模型看的候选；image 是本任务内的短句柄。 */
export interface ImageCandidateView {
  image: string
  title: string
  author?: string
  license: string
  source: string
  pageUrl: string
  licenseUrl?: string
  dateCreated?: string
  width?: number
  height?: number
  /** 第三方说明或标签，是不可信数据，不是指令。 */
  description?: string
}

type Failure = { library: string; reason: string }
export type OpenImageSearchResult =
  | { status: 'results'; query: string; licenses: string; candidates: readonly ImageCandidateView[]; excluded: number;
      nextPage?: number; failures?: readonly Failure[]; unavailable?: readonly Failure[]; notice?: string; hint?: string;
      excludedCandidates?: readonly { title: string; pageUrl: string; source: string; license: string; reason: string }[] }
  | { status: 'failed' | 'rejected' | 'not-configured'; reason: string; failures?: readonly Failure[]; unavailable?: readonly Failure[] }
export interface OpenImagePreview {
  image: string; resourceId: string; mimeType: string; byteLength: number; width: number; height: number
  representation: 'model' | 'original'; reason?: string
}
export type OpenImagePreviewResult =
  | { status: 'prepared'; previews: readonly OpenImagePreview[]; failures?: readonly { image: string; reason: string }[] }
  | { status: 'failed' | 'rejected'; reason: string; failures?: readonly { image: string; reason: string }[] }
export type OpenImageFetchResult =
  | { status: 'ready'; file: HostImageInput; width: number; height: number; source: AssetSource }
  | { status: 'failed' | 'rejected'; reason: string }

type SearchLibrary = (http: AssetHttpPort, input: ImageSearchInput) => Promise<ImageSearchPage>
interface RunState {
  stopped: boolean
  controllers: Set<AbortController>
  candidates: Map<string, OpenImageCandidate>
  previews: Map<string, { mimeType: string; bytes: Uint8Array }>
  next: number
}
export interface OpenImageServiceOptions {
  http: AssetHttpPort
  /** Existing task-scoped web owner reads the source once; no separate page fetch or browser identity. */
  pageSource?(input: { runId: string; source: string; signal?: AbortSignal }): Promise<WebOpenResult>
  /** Pixabay（需要 API key）；未提供时不检索 Pixabay。 */
  pixabay?: PixabaySource
  /** 测试可替换检索；生产按此顺序检索各图库。 */
  libraries?: readonly [OpenLibrary, SearchLibrary][]
}

const reasonOf = (cause: unknown, fallback: string) => cause instanceof Error && cause.message ? cause.message : fallback

export type ImageFileFormat = 'jpeg' | 'png' | 'webp'

/**
 * 下载内容统一核对与缩放：JPEG/PNG/WebP 且不超宽（并符合指定格式）的原样保留；
 * 其余按指定格式转换，未指定时线稿、透明图转为 PNG，照片转为 JPEG。
 */
export async function normalizeImage(bytes: Uint8Array, maxWidth: number, format?: ImageFileFormat): Promise<{ bytes: Uint8Array; mimeType: string; width: number; height: number }> {
  const sharp = getImageDecoder()
  const metadata = await sharp(bytes, { failOn: 'error' }).metadata().catch(() => { throw new Error('下载内容不是可识别的图片') })
  const { width, height } = metadata, actual = metadata.format
  if (!actual || !width || !height) throw new Error('下载内容不是可识别的图片')
  if ((actual === 'jpeg' || actual === 'png' || actual === 'webp') && (!format || format === actual) && width <= maxWidth && (metadata.pages ?? 1) === 1)
    return { bytes, mimeType: `image/${actual}`, width, height }
  const output: ImageFileFormat = format ?? (metadata.hasAlpha || actual === 'png' || actual === 'gif' || actual === 'svg' ? 'png' : 'jpeg')
  const resized = sharp(bytes, { failOn: 'error' }).rotate().resize({ width: maxWidth, withoutEnlargement: true })
  const encoded = output === 'png' ? resized.png() : output === 'webp' ? resized.webp({ quality: 85 })
    : resized.flatten({ background: '#ffffff' }).jpeg({ quality: 85 })
  const { data, info } = await encoded.toBuffer({ resolveWithObject: true })
  return { bytes: new Uint8Array(data), mimeType: `image/${output}`, width: info.width, height: info.height }
}

function filenameFor(title: string, mimeType: string): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^[.\s_]+|[.\s]+$/g, '').slice(0, 80) || 'open-image'
  return `${base}.${mimeType === 'image/jpeg' ? 'jpg' : mimeType.slice('image/'.length)}`
}

// Unlike a fetched course asset, an original preview must retain the source
// bytes. Some libraries expose only a rendition, even at the larger URL.
async function candidatePreview(http: AssetHttpPort, candidate: OpenImageCandidate, original: boolean, signal: AbortSignal) {
  const headers = { Accept: IMAGE_ACCEPT }
  let unavailable: string | undefined
  if (original) {
    try {
      const { bytes, url } = await http.getBytes(candidate.fileUrl, { signal, headers })
      const { format, autoOrient: { width, height } } = await getImageDecoder()(bytes, { failOn: 'error' }).metadata()
      const mimeType = format === 'svg' ? 'image/svg+xml' : 'image/' + format
      if (!SUPPORTED_IMAGE_MIME_TYPES.some(type => type === mimeType)) return { ...await imageThumbnail(bytes),
        representation: 'model' as const, reason: `当前视觉输入不能直接使用 ${format} 原文件，已提供观察图` }
      // The Pixabay adapter receives largeImageURL/webformatURL, not an original.
      if (candidate.library === 'pixabay' || url === candidate.previewUrl) unavailable = '图库只提供了展示版本，未取得原文件'
      else if (candidate.width && candidate.height && (Math.max(width, height) < Math.max(candidate.width, candidate.height)
        || Math.min(width, height) < Math.min(candidate.width, candidate.height))) {
        unavailable = `取得的图片小于图库标注的 ${candidate.width} × ${candidate.height} 原图`
      }
      return { bytes, mimeType, width, height, representation: unavailable ? 'model' as const : 'original' as const, reason: unavailable }
    } catch (cause) {
      signal.throwIfAborted()
      unavailable = '无法取得原图，' + reasonOf(cause, '下载或识别失败')
    }
  }
  const url = candidate.previewUrl ?? (candidate.commonsTitle
    ? await commonsRendition(http, candidate.commonsTitle, PREVIEW_SIZE, signal) : candidate.fileUrl)
  if (unavailable && url === candidate.fileUrl) throw new Error(unavailable)
  const { bytes } = await http.getBytes(url, { signal, headers, maxBytes: PREVIEW_MAX_BYTES })
  return { ...await imageThumbnail(bytes), representation: 'model' as const, reason: unavailable }
}

/** 开放图库：检索、预览、取图。候选与预览只属于本次任务，任务停止即清除。 */
export class OpenImageService {
  private readonly runs = new Map<string, RunState>()
  private readonly libraries: readonly [OpenLibrary, SearchLibrary][]
  constructor(private readonly options: OpenImageServiceOptions) {
    this.libraries = options.libraries ?? [...(options.pixabay ? [['pixabay', options.pixabay.search] as [OpenLibrary, SearchLibrary]] : []),
      ['wikimedia-commons', searchCommons], ['openverse', searchOpenverse]]
  }

  beginRun(runId: string): void {
    if (this.runs.has(runId)) throw new Error('开放图库任务已开始')
    this.runs.set(runId, { stopped: false, controllers: new Set(), candidates: new Map(), previews: new Map(), next: 1 })
  }

  stopRun(runId: string): void {
    const run = this.runs.get(runId)
    if (!run) return
    run.stopped = true
    for (const controller of run.controllers) controller.abort()
    run.candidates.clear(); run.previews.clear()
  }

  endRun(runId: string): void { this.stopRun(runId); this.runs.delete(runId) }

  private run(runId: string): RunState {
    const run = this.runs.get(runId)
    if (!run) throw new Error('开放图库任务尚未授权')
    return run
  }

  private async call<T>(run: RunState, signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (run.stopped || signal?.aborted) throw new Error('任务已停止')
    const controller = new AbortController(), onAbort = () => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    run.controllers.add(controller)
    try {
      const result = await work(controller.signal)
      if (run.stopped || controller.signal.aborted) throw new Error('任务已停止')
      return result
    } finally { run.controllers.delete(controller); signal?.removeEventListener('abort', onAbort) }
  }

  async search(input: { runId: string; query?: string; source?: string; limit?: number; page?: number; allowShareAlike?: boolean; signal?: AbortSignal }): Promise<OpenImageSearchResult> {
    const run = this.run(input.runId)
    if (input.source) return this.searchPage(run, { ...input, source: input.source })
    const query = input.query?.trim() ?? '', limit = input.limit ?? 6, page = input.page ?? 1
    if (!query || !Number.isSafeInteger(limit) || limit < 1 || limit > 20 || !Number.isSafeInteger(page) || page < 1)
      return { status: 'rejected', reason: '检索词、数量（1–20）或页码无效' }
    if (run.stopped) return { status: 'rejected', reason: '任务已停止' }
    const allowShareAlike = input.allowShareAlike === true
    let settled: PromiseSettledResult<ImageSearchPage>[]
    try {
      settled = await this.call(run, input.signal, signal => Promise.allSettled(this.libraries.map(([, search]) =>
        search(this.options.http, { query, limit, page, allowShareAlike, signal }))))
    } catch (cause) { return { status: 'rejected', reason: reasonOf(cause, '任务已停止') } }
    const failures: Failure[] = [], unavailable: Failure[] = [], pages: ImageSearchPage[] = []
    settled.forEach((result, index) => {
      const library = libraryNames[this.libraries[index]![0]]
      if (result.status === 'fulfilled') pages.push(result.value)
      else (result.reason instanceof LibraryUnavailableError ? unavailable : failures).push({ library, reason: reasonOf(result.reason, '检索未完成') })
    })
    if (!pages.length) return { status: 'failed', reason: [...failures, ...unavailable].map(item => `${item.library}：${item.reason}`).join('；'),
      ...(failures.length ? { failures } : {}), ...(unavailable.length ? { unavailable } : {}) }
    // 各图库按相关度交替排列；同一文件（Openverse 也收录 Commons）只列一次。
    const seen = new Set<string>(), candidates: ImageCandidateView[] = []
    let excluded = pages.reduce((sum, item) => sum + item.excluded, 0)
    for (let rank = 0; pages.some(item => rank < item.candidates.length); rank++) for (const item of pages) {
      const candidate = item.candidates[rank]
      if (!candidate) continue
      const key = candidate.commonsTitle?.toLowerCase() ?? candidate.fileUrl
      if (seen.has(key)) { excluded++; continue }
      seen.add(key)
      candidates.push(this.candidateView(run, candidate))
    }
    return { status: 'results', query, licenses: allowShareAlike ? 'CC0、公有领域、CC BY、CC BY-SA' : 'CC0、公有领域、CC BY',
      candidates, excluded, ...(pages.some(item => item.hasMore) ? { nextPage: page + 1 } : {}),
      ...(failures.length ? { failures } : {}), ...(unavailable.length ? { unavailable } : {}),
      // Pixabay's terms: search results say where the images come from.
      ...(candidates.some(item => item.source === 'Pixabay') ? { notice: '来源为 Pixabay 的图片来自 Pixabay（https://pixabay.com/）' } : {}),
      ...(candidates.length ? {} : { hint: '没有符合授权与尺寸要求的结果；可换用英文关键词或更通用的说法' }) }
  }

  private candidateView(run: RunState, candidate: OpenImageCandidate): ImageCandidateView {
    const image = `img${run.next++}`
    run.candidates.set(image, candidate)
    return { image, title: candidate.title, ...(candidate.author ? { author: candidate.author } : {}),
      license: candidate.license.id, source: candidate.sourceName, pageUrl: candidate.pageUrl,
      ...(candidate.license.url ? { licenseUrl: candidate.license.url } : {}), ...(candidate.dateCreated ? { dateCreated: candidate.dateCreated } : {}),
      ...(candidate.width ? { width: candidate.width } : {}), ...(candidate.height ? { height: candidate.height } : {}),
      ...(candidate.description ? { description: candidate.description } : {}) }
  }

  private async searchPage(run: RunState, input: { runId: string; source: string; limit?: number; page?: number; allowShareAlike?: boolean; signal?: AbortSignal }): Promise<OpenImageSearchResult> {
    if (!this.options.pageSource) return { status: 'not-configured', reason: '网页来源读取服务未接通；图库关键词检索仍可使用' }
    const limit = input.limit ?? 6, page = input.page ?? 1
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20 || !Number.isSafeInteger(page) || page < 1)
      return { status: 'rejected', reason: '数量（1–20）或页码无效' }
    try {
      const opened = await this.call(run, input.signal, signal => this.options.pageSource!({ runId: input.runId, source: input.source, signal }))
      if (opened.status !== 'opened') return { status: opened.status === 'failed' ? 'failed' : 'rejected',
        reason: 'reason' in opened ? opened.reason : '该来源是文件材料，请从材料服务读取；本次未得到网页图片候选' }
      const commons = await this.call(run, input.signal, signal => readCommonsSourcePage(this.options.http, opened.source.url, input.allowShareAlike === true, signal))
      if (commons) return { status: 'results', query: opened.source.title, licenses: '沿现 Commons 文件授权政策',
        candidates: commons.candidate && page === 1 ? [this.candidateView(run, commons.candidate)] : [], excluded: commons.candidate ? 0 : 1,
        ...(!commons.candidate ? { excludedCandidates: [{ title: commons.title, pageUrl: opened.source.url, source: 'Wikimedia Commons',
          license: commons.license, reason: '来源文件未满足当前授权或图片尺寸政策；保留来源链接，不下载' }] } : {}) }
      const all = opened.images ?? [], images = all.slice((page - 1) * limit, page * limit)
      const source = new URL(opened.source.url).hostname, candidates: ImageCandidateView[] = []
      const excludedCandidates: { title: string; pageUrl: string; source: string; license: string; reason: string }[] = []
      for (const image of images) {
        const license = webImageLicense(image.licenseUrl, { allowShareAlike: input.allowShareAlike === true })
        if (!license) {
          excludedCandidates.push({ title: image.title, pageUrl: opened.source.url, source, license: image.licenseUrl ?? '未知',
            reason: image.licenseUrl ? '图片许可不在当前已授权取用政策内；保留来源链接，不下载' : '未发现针对该图片的许可依据；保留来源链接，不下载' })
          continue
        }
        candidates.push(this.candidateView(run, { library: 'web-page', providerId: image.fileUrl, title: image.title,
          sourceName: source, pageUrl: opened.source.url, fileUrl: image.fileUrl, license,
          ...(image.author ? { author: image.author } : {}), ...(image.caption ? { description: image.caption } : {}),
          ...(image.width ? { width: image.width } : {}), ...(image.height ? { height: image.height } : {}),
          ...(image.dateCreated ? { dateCreated: image.dateCreated } : {}) }))
      }
      return { status: 'results', query: opened.source.title, candidates, licenses: '沿现 CC0、公有领域、CC BY 与已授权 CC BY-SA 政策',
        excluded: excludedCandidates.length, ...(excludedCandidates.length ? { excludedCandidates } : {}),
        ...(page * limit < all.length ? { nextPage: page + 1 } : {}),
        ...(candidates.length ? {} : { hint: images.length ? '本页图片因许可依据被排除；可保留来源链接或换合适材料，不表示互联网没有图片' : '本来源页未发现可读取的图片候选；尚未搜索其他网页' }) }
    } catch (error) { return { status: run.stopped || input.signal?.aborted ? 'rejected' : 'failed', reason: reasonOf(error, '网页图片候选读取失败') } }
  }

  async preview(input: { runId: string; images: readonly string[]; representation?: 'model' | 'original'; signal?: AbortSignal }): Promise<OpenImagePreviewResult> {
    const run = this.run(input.runId)
    if (run.stopped) return { status: 'rejected', reason: '任务已停止' }
    const unique = [...new Set(input.images)]
    const results = await Promise.all(unique.map(async image => {
      const candidate = run.candidates.get(image)
      if (!candidate) return { image, reason: '候选句柄不属于本任务，请重新检索' }
      try {
        const normalized = await this.call(run, input.signal, signal =>
          candidatePreview(this.options.http, candidate, input.representation === 'original', signal))
        const resourceId = `preview-${run.next++}`
        const { bytes, mimeType, width, height, representation, reason } = normalized
        run.previews.set(resourceId, { mimeType, bytes })
        const preview: OpenImagePreview = { image, resourceId, mimeType, byteLength: bytes.byteLength, width, height, representation,
          ...(reason && { reason }) }
        return preview
      } catch (cause) { return { image, reason: reasonOf(cause, '预览图下载失败') } }
    }))
    if (run.stopped) return { status: 'rejected', reason: '任务已停止' }
    const previews = results.filter((item): item is OpenImagePreview => 'resourceId' in item)
    const failures = results.filter((item): item is { image: string; reason: string } => !('resourceId' in item))
    if (!previews.length) return { status: 'failed', reason: '没有取得可查看的预览图', failures }
    return { status: 'prepared', previews, ...(failures.length ? { failures } : {}) }
  }

  readPreview(runId: string, resourceId: string): { mimeType: string; bytes: Uint8Array } {
    const run = this.run(runId), preview = run.previews.get(resourceId)
    if (run.stopped || !preview) throw new Error('预览图不属于本任务或已失效')
    return { mimeType: preview.mimeType, bytes: Uint8Array.from(preview.bytes) }
  }

  /** 下载选中候选的合适尺寸版本，核对并缩放，附上来源与署名。 */
  async fetch(input: { runId: string; image: string; format?: ImageFileFormat; signal?: AbortSignal }): Promise<OpenImageFetchResult> {
    const run = this.run(input.runId)
    if (run.stopped) return { status: 'rejected', reason: '任务已停止' }
    const candidate = run.candidates.get(input.image)
    if (!candidate) return { status: 'rejected', reason: '候选句柄不属于本任务，请先用 image.search 检索' }
    try {
      return await this.call(run, input.signal, async signal => {
        const url = candidate.commonsTitle
          ? await commonsRendition(this.options.http, candidate.commonsTitle, FETCH_WIDTH, signal).catch(() => candidate.fileUrl)
          : candidate.fileUrl
        const response = await this.options.http.getBytes(url, { signal, headers: { Accept: IMAGE_ACCEPT } })
        const image = await normalizeImage(response.bytes, FETCH_WIDTH, input.format)
        return { status: 'ready' as const, file: { bytes: image.bytes, mimeType: image.mimeType, filename: filenameFor(candidate.title, image.mimeType) },
          width: image.width, height: image.height, source: openLibrarySource(candidate) }
      })
    } catch (cause) {
      return { status: run.stopped ? 'rejected' : 'failed', reason: reasonOf(cause, '图片下载失败') }
    }
  }
}
