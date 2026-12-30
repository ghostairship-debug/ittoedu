import { randomUUID } from 'node:crypto'
import { on, once } from 'node:events'
import { BrowserWindow, webContents, type WebContents, type WebFrameMain } from 'electron'
import { matchesViewActionTarget, type HtmlActionRevealInput } from '../../../core/tools/ViewActionTools'
import type { HtmlPreviewAutomationContext, HtmlPreviewDiagnostic } from '../htmlPreview/HtmlPreviewService'
import type { ObservationClip, ObservationResult } from '../../../shared/workbench/toolPorts'
import type { FrozenCandidateObservationBinding, ViewActionFrames, ViewObservationIdentity } from '../../../shared/workbench/viewObservation'
import { htmlActionScript, htmlCourseNavigateScript, sameHtmlPreviewDocumentUrl,
  type HtmlFrameObservationScope, type HtmlPageActionResult, type HtmlPageInspect, type HtmlPageOperation, type HtmlPageState, type HtmlScrollCandidate } from './HtmlActionPageScript'
import { waitForCaptureFramePaint } from './captureFramePaint'
import { ObservationDeadline, OBSERVATION_TIMEOUT_MS } from './observationDeadline'
import { observeRenderedContent, type RenderedContentObservation } from '../../../shared/workbench/renderedContent'
import { runPreviewGesture, type GestureEvidence } from './previewGesture'
import { previewChangeScript } from './previewChange'
import { getImageDecoder } from '../imageDecoder'

export interface HtmlActionCapture { png: Uint8Array; width: number; height: number; capturedAt?: number; coverage?: ObservationResult['coverage'] }

// Encoding a full, textured HiDPI screenshot synchronously can block trusted
// input for seconds. Windows returns a private BGRA copy. Only the opaque,
// unscaled layout can be passed directly to our existing lossless encoder.
async function encodeCapture(bitmap: Electron.NativeImage) {
  if (process.platform !== 'win32') return bitmap.toPNG()
  const { width, height } = bitmap.getSize()
  const pixels = bitmap.toBitmap?.()
  if (pixels?.length !== width * height * 4) return bitmap.toPNG()
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] !== 255) return bitmap.toPNG()
    const blue = pixels[i]!
    pixels[i] = pixels[i + 2]!
    pixels[i + 2] = blue
  }
  try {
    return await getImageDecoder()(pixels, { raw: { width, height, channels: 4 } })
      .removeAlpha().png({ compressionLevel: 4, adaptiveFiltering: true }).toBuffer()
  } catch {
    // Preserve capture even if this installation cannot load native image tools.
    return bitmap.toPNG()
  }
}

export type HtmlActionDiagnostic = HtmlPreviewDiagnostic
/** Main-owned Published runtime target; no file binding or HTML preview lease is invented. */
export interface PublishedActionAutomationContext {
  kind: 'published'
  runId: string
  identity: ViewObservationIdentity & { projectId: string }
  frozenCandidate?: FrozenCandidateObservationBinding
  webContentsId: number
  frameProcessId: number
  frameToken: string
  url: string
}
export type PageActionAutomationContext = HtmlPreviewAutomationContext | PublishedActionAutomationContext
export const isPublishedActionContext = (context: PageActionAutomationContext): context is PublishedActionAutomationContext =>
  'kind' in context && context.kind === 'published'

interface HtmlActionOptions {
  signal?: AbortSignal
  visual?: boolean
  frames?: ViewActionFrames
  observedTarget?: Pick<ViewObservationIdentity, 'locationId' | 'stateId'>
  checkSource?(): Promise<void>
}

/** Only the desktop port can witness a same-entry reload during trusted input. */
type DesktopActionResult = HtmlPageActionResult & { motion?: GestureEvidence; reloadedFrame?: (signal: AbortSignal) => Promise<string> }

export interface HtmlActionFramePort {
  reveal?(context: HtmlPreviewAutomationContext, frameToken: string, input: HtmlActionRevealInput,
    deadline: ObservationDeadline, checkSource: () => Promise<void>): Promise<string | undefined>
  frameToken(context: PageActionAutomationContext): Promise<string>
  observe(context: PageActionAutomationContext, frameToken: string, signal?: AbortSignal, inspect?: HtmlPageInspect): Promise<HtmlPageState>
  /** A single invocation owns readiness, DOM sampling and the immediately following pixels. */
  observeAndCapture?(context: PageActionAutomationContext, frameToken: string, signal?: AbortSignal,
    clip?: ObservationClip, inspect?: HtmlPageInspect): Promise<{ state: HtmlPageState; capture: HtmlActionCapture }>
  act(context: PageActionAutomationContext, frameToken: string, input: Extract<HtmlPageOperation, { type: 'click' | 'input' }>, isCurrent?: () => boolean, options?: HtmlActionOptions): Promise<DesktopActionResult>
  navigate(context: PageActionAutomationContext, frameToken: string, index: number): Promise<void>
  reload?(context: HtmlPreviewAutomationContext, frameToken: string, signal: AbortSignal): Promise<string>
  capture(context: PageActionAutomationContext, frameToken: string, signal?: AbortSignal, sample?: ViewActionFrames): Promise<HtmlActionCapture>
  onDiagnostic(context: PageActionAutomationContext, frameToken: string, receive: (diagnostic: HtmlActionDiagnostic) => void): () => void
  onChange?(context: PageActionAutomationContext, frameToken: string, scope: HtmlPageState['observationScope'],
    receive: (text: string | null) => void): () => void
}

function contentsFor(context: PageActionAutomationContext): WebContents {
  const contents = webContents.fromId(context.webContentsId)
  if (!contents || contents.isDestroyed() || contents.mainFrame.detached)
    throw new Error('HTML 预览载体已关闭')
  return contents
}

function frameFor(context: PageActionAutomationContext, frameToken?: string): { contents: WebContents; frame: WebFrameMain } {
  const contents = contentsFor(context)
  if (isPublishedActionContext(context)) {
    const frame = contents.mainFrame
    if (frame.processId !== context.frameProcessId || frame.frameToken !== context.frameToken
      || frameToken && frameToken !== frame.frameToken || !sameHtmlPreviewDocumentUrl(frame.url, context.url))
      throw new Error('课件观察载体已重新加载或切换，请重新观察')
    return { contents, frame }
  }
  const frames = contents.mainFrame.framesInSubtree.filter(frame => frame.parent?.frameToken === contents.mainFrame.frameToken
    && frame.parent.processId === contents.mainFrame.processId && !frame.detached && !frame.isDestroyed()
    && sameHtmlPreviewDocumentUrl(frame.url, context.lease.url))
  if (frames.length !== 1 || (frameToken && frames[0]!.frameToken !== frameToken))
    throw new Error('HTML 页面已重新加载或切换，请重新开始观察')
  return { contents, frame: frames[0]! }
}

function iframeScript(url: string, operation: 'rect' | 'navigate' | 'authoring', loadId?: string, index?: number): string {
  return `(() => { const frames = Array.from(document.querySelectorAll('iframe')).filter(frame => frame.src === ${JSON.stringify(url)});
    if (frames.length !== 1 || !frames[0].contentWindow) return null;
    const frame = frames[0];
    ${operation === 'authoring'
      ? `return frame.hasAttribute('data-authoring-active') ? { width: frame.clientWidth, height: frame.clientHeight } : null;`
      : operation === 'navigate'
      ? `frame.contentWindow.postMessage({ type: 'html-preview.navigate', loadId: ${JSON.stringify(loadId)}, index: ${JSON.stringify(index)} }, '*'); return true;`
      : `const rect = frame.getBoundingClientRect(); const style = getComputedStyle(frame);
         if (style.display === 'none' || style.visibility === 'hidden') return null;
         return { x: rect.x, y: rect.y, width: rect.width, height: rect.height,
           viewportWidth: window.innerWidth, viewportHeight: window.innerHeight };`}
  })()`
}

/** The editor owns pointer input in this viewport. Measure the host iframe,
 * not the page inside it, so a scaled canvas keeps its logical size. */
export async function authoringViewport(context: HtmlPreviewAutomationContext) {
  if (context.source === 'isolated') return null
  return contentsFor(context).mainFrame.executeJavaScript(iframeScript(context.lease.url, 'authoring')) as
    Promise<{ width: number; height: number } | null>
}

/** Consume the same live readiness used by formal capture, before reading DOM and screenshot together. */
export function htmlObservationReadyScript(published = false): string {
  return `(async()=>{
    let deadline;const timeout=new Promise((_,reject)=>{deadline=setTimeout(()=>reject(new Error('HTML 运行内容尚未就绪')),15000)});
    try{await Promise.race([timeout,(async()=>{
      ${published ? '' : `const player=window.coursePlayerReady ? await window.coursePlayerReady : window.coursePlayer;
      if(player?.waitForCaptureReady) await player.waitForCaptureReady();`}
      await document.fonts?.ready;
      await Promise.all(Array.from(document.images).filter(image=>image.getBoundingClientRect().width>0).map(image=>image.decode().catch(()=>{})));
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      ${published ? 'await window.__COURSEWARE_OBSERVATION_READ__();' : ''}
    })()]);}finally{clearTimeout(deadline)}
  })()`
}

/** Wait for the page transition before trusting a handle issued by its predecessor. */
function publishedInputReadyScript(target?: HtmlActionOptions['observedTarget']): string {
  return `(async()=> {
    const active = await window.__COURSEWARE_OBSERVATION_READ__?.();
    if (!active) return 'unavailable';
    const expected = ${JSON.stringify(target ?? null)};
    if (expected && (active.locationId !== expected.locationId ||
        (expected.stateId !== undefined && active.stateId !== expected.stateId))) return 'stale';
    return 'ready';
  })()`
}

interface FrameGeometry {
  x: number; y: number; scaleX: number; scaleY: number
  clip: { x: number; y: number; width: number; height: number }
  visible: boolean
  viewportWidth: number; viewportHeight: number
  reason?: string
}
interface VisibleFrame { frame: WebFrameMain; chain: FrameGeometry[] }

async function actionRootGeometry(frame: WebFrameMain, deadline?: ObservationDeadline): Promise<FrameGeometry | null> {
  if (frame.parent) return ownerGeometry(frame, undefined, deadline)
  const read = () => frame.executeJavaScript('({width:innerWidth,height:innerHeight})') as Promise<{ width: number; height: number }>
  const viewport = await (deadline ? deadline.wait('root-geometry', read) : read())
  return { x: 0, y: 0, scaleX: 1, scaleY: 1, clip: { x: 0, y: 0, ...viewport }, visible: viewport.width > 0 && viewport.height > 0,
    viewportWidth: viewport.width, viewportHeight: viewport.height }
}

/** event.source identifies the actual owner, including repeated anonymous srcdoc/opaque frames. */
async function ownerGeometry(child: WebFrameMain, point?: { x: number; y: number }, deadline?: ObservationDeadline): Promise<FrameGeometry | null> {
  const parent = child.parent
  if (!parent || child.detached || parent.detached) return null
  const key = `__htmlOwner_${randomUUID().replaceAll('-', '')}`
  const read = <T>(stage: string, work: () => Promise<T>, discard?: () => Promise<void>) =>
    deadline ? deadline.wait(stage, work, discard) : work()
  const cleanup = async () => {
    try {
      if (!parent.detached && !parent.isDestroyed()) await parent.executeJavaScript(
        `window[${JSON.stringify(key)}]?.cancel?.();delete window[${JSON.stringify(key)}]`)
    } catch { /* Closing a parent can throw before an IPC promise is returned. */ }
  }
  try {
  await read('frame-owner-install', () => parent.executeJavaScript(`(()=>{
    const key=${JSON.stringify(key)};
    let cancel;
    window[key]=new Promise(resolve=>{
      const finish=value=>{clearTimeout(timer);removeEventListener('message',receive);resolve(value)};
      cancel=()=>finish(null);
      const timer=setTimeout(()=>finish(null),1500);
      const receive=event=>{
        if(event.data!==key)return;
        const frames=[];const visit=root=>{for(const element of root.querySelectorAll('*')){
          if(element.shadowRoot)visit(element.shadowRoot);
          if(element.localName==='iframe'&&element.contentWindow===event.source)frames.push(element);
        }};visit(document);
        if(frames.length!==1)return;
        const owner=frames[0],rect=owner.getBoundingClientRect();
        let left=Math.max(0,rect.left),top=Math.max(0,rect.top),right=Math.min(innerWidth,rect.right),bottom=Math.min(innerHeight,rect.bottom);
        let reason;
        if(getComputedStyle(owner).clipPath==='polygon(0px 0px, 0px 0px, 0px 0px)')reason='empty-paint';
        for(let node=owner;node;node=node.parentElement??node.getRootNode().host){
          const style=getComputedStyle(node),matrix=new DOMMatrixReadOnly(style.transform);
          if(style.display==='none'||style.visibility==='hidden')reason='not-visible';
          if(!matrix.is2D||Math.abs(matrix.b)>0.00001||Math.abs(matrix.c)>0.00001||matrix.a<=0||matrix.d<=0)reason='unsupported-frame-transform';
          // display:contents contributes no box: its zero rect cannot clip
          // visible descendants even if overflow computes to hidden or auto.
          if(node===owner||style.display==='contents')continue;
          const clip=node.getBoundingClientRect();
          if(/(hidden|clip|scroll|auto)/.test(style.overflowX)){left=Math.max(left,clip.left);right=Math.min(right,clip.right)}
          if(/(hidden|clip|scroll|auto)/.test(style.overflowY)){top=Math.max(top,clip.top);bottom=Math.min(bottom,clip.bottom)}
        }
        const scaleX=rect.width/owner.offsetWidth,scaleY=rect.height/owner.offsetHeight;
        const ownStyle=getComputedStyle(owner),paddingLeft=parseFloat(ownStyle.paddingLeft)||0,paddingRight=parseFloat(ownStyle.paddingRight)||0;
        const paddingTop=parseFloat(ownStyle.paddingTop)||0,paddingBottom=parseFloat(ownStyle.paddingBottom)||0;
        const x=rect.left+(owner.clientLeft+paddingLeft)*scaleX,y=rect.top+(owner.clientTop+paddingTop)*scaleY;
        left=Math.max(left,x);top=Math.max(top,y);right=Math.min(right,x+(owner.clientWidth-paddingLeft-paddingRight)*scaleX);bottom=Math.min(bottom,y+(owner.clientHeight-paddingTop-paddingBottom)*scaleY);
        const point=${JSON.stringify(point ?? null)};
        if(point){const px=x+point.x*scaleX,py=y+point.y*scaleY;
          let hit=document.elementFromPoint(px,py);while(hit?.shadowRoot){const nested=hit.shadowRoot.elementFromPoint(px,py);if(!nested||nested===hit)break;hit=nested}
          if(px<left||py<top||px>=right||py>=bottom||hit!==owner)reason='covered-frame';
        }
        finish({x,y,scaleX,scaleY,viewportWidth:owner.clientWidth-paddingLeft-paddingRight,viewportHeight:owner.clientHeight-paddingTop-paddingBottom,
          clip:{x:left,y:top,width:Math.max(0,right-left),height:Math.max(0,bottom-top)},
          visible:!reason&&right>left&&bottom>top&&scaleX>0&&scaleY>0,...(reason?{reason}:{})});
      };addEventListener('message',receive);
    });window[key].cancel=cancel;return true;
  })()`), cleanup)
    await read('frame-owner-handshake', () => child.executeJavaScript(`(()=>{
      // Compiled authored srcdoc keeps a local parent facade. The observer
      // obtains the native same-origin owner without exposing it to the program.
      const owner=window.frameElement;
      const receiver=owner&&owner.contentWindow===window?owner.ownerDocument.defaultView:window.parent;
      if(!receiver||typeof receiver.postMessage!=='function')throw new Error('Frame owner transport unavailable');
      receiver.postMessage(${JSON.stringify(key)},'*');
    })()`))
    return await read('frame-owner-geometry', () => parent.executeJavaScript(`window[${JSON.stringify(key)}]`)) as FrameGeometry | null
  } finally {
    if (deadline?.signal.aborted) void cleanup()
    else await read('frame-owner-cleanup', cleanup)
  }
}

function mapRect(rect: { x: number; y: number; width: number; height: number }, chain: FrameGeometry[]) {
  for (const geometry of chain) {
    const x = Math.max(geometry.clip.x, geometry.x + rect.x * geometry.scaleX)
    const y = Math.max(geometry.clip.y, geometry.y + rect.y * geometry.scaleY)
    const right = Math.min(geometry.clip.x + geometry.clip.width, geometry.x + (rect.x + rect.width) * geometry.scaleX)
    const bottom = Math.min(geometry.clip.y + geometry.clip.height, geometry.y + (rect.y + rect.height) * geometry.scaleY)
    rect = { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) }
  }
  return rect
}

function visibleLocalRect(entry: VisibleFrame) {
  const first = entry.chain[0]!
  const rect = mapRect({ x: 0, y: 0, width: first.viewportWidth, height: first.viewportHeight }, entry.chain)
  for (const geometry of [...entry.chain].reverse()) {
    rect.x = (rect.x - geometry.x) / geometry.scaleX; rect.y = (rect.y - geometry.y) / geometry.scaleY
    rect.width /= geometry.scaleX; rect.height /= geometry.scaleY
  }
  return rect
}

async function visibleChildFrames(root: WebFrameMain, rootClip?: { x: number; y: number; width: number; height: number }, deadline?: ObservationDeadline): Promise<{ visible: VisibleFrame[]; excluded: Array<{ frame: WebFrameMain; reason: string }> }> {
  const visible: VisibleFrame[] = [], excluded: Array<{ frame: WebFrameMain; reason: string }> = []
  const visit = async (parent: WebFrameMain, chain: FrameGeometry[]) => {
    const children = parent.frames.filter(child => !child.detached && !child.isDestroyed())
    const sampled = await Promise.all(children.map(async child => {
      let geometry: FrameGeometry | null = null
      try { geometry = await ownerGeometry(child, undefined, deadline) }
      catch (error) { if (deadline?.signal.aborted) throw error /* Other inaccessible frames are reported below. */ }
      return { child, geometry }
    }))
    // Sibling geometry reads are independent. Keep the original tree order for
    // clipping, diagnostics and depth-first recursion after those reads settle.
    for (const { child, geometry } of sampled) {
      if (child.detached || child.isDestroyed()) continue
      if (!geometry?.visible) {
        excluded.push({ frame: child, reason: geometry?.reason ?? (geometry ? 'not-visible' : 'owner-unavailable') }); continue
      }
      const next = [geometry, ...chain]
      const clip = visibleLocalRect({ frame: child, chain: next })
      if (clip.width <= 0 || clip.height <= 0) { excluded.push({ frame: child, reason: 'not-visible' }); continue }
      visible.push({ frame: child, chain: next }); await visit(child, next)
    }
  }
  await visit(root, rootClip ? [{ x: 0, y: 0, scaleX: 1, scaleY: 1, clip: rootClip, visible: true,
    viewportWidth: rootClip.width, viewportHeight: rootClip.height }] : [])
  return { visible, excluded }
}

/** Reuse the action observer's exact frame-owner geometry for required-content
 * measurements. Child viewport size alone cannot prove visibility in its parent. */
export async function captureRenderedContent(frame: WebFrameMain, signal?: AbortSignal): Promise<RenderedContentObservation> {
  const deadline = new ObservationDeadline(signal, OBSERVATION_TIMEOUT_MS)
  const result: RenderedContentObservation = { source: 'rendered-dom', complete: true, texts: [] }
  try {
    const geometry = await actionRootGeometry(frame, deadline)
    if (!geometry?.visible) return { ...result, complete: false }
    const rootClip = visibleLocalRect({ frame, chain: [geometry] })
    const descendants = await visibleChildFrames(frame, rootClip, deadline)
    if (descendants.excluded.some(entry => !['not-visible', 'empty-paint'].includes(entry.reason))) result.complete = false
    const entries = [{ frame, clip: rootClip }, ...descendants.visible.map(entry => ({ frame: entry.frame, clip: visibleLocalRect(entry) }))]
    const reads = await Promise.allSettled(entries.map(entry => deadline.wait('required-content', () => entry.frame.executeJavaScript(
      `(${observeRenderedContent.toString()})(${JSON.stringify(entry.clip)})`)) as Promise<RenderedContentObservation>))
    for (const read of reads) {
      if (read.status !== 'fulfilled' || read.value?.source !== 'rendered-dom' || !Array.isArray(read.value.texts)) result.complete = false
      else { result.texts.push(...read.value.texts); if (!read.value.complete) result.complete = false }
    }
    return result
  } finally { deadline.dispose() }
}

/** DOM sampling and bitmap capture consume the same completed visible frame tree. */
async function prepareVisibleFramePaint(contents: WebContents, frame: WebFrameMain, deadline: ObservationDeadline): Promise<void> {
  const descendants = await visibleChildFrames(frame, undefined, deadline)
  await waitForCaptureFramePaint(contents.mainFrame, randomUUID(),
    [...new Set([contents.mainFrame, frame, ...descendants.visible.map(entry => entry.frame)])], deadline)
}

/** Uses the existing sandboxed preview iframe. No page API gains host privileges. */
export class HtmlActionDesktopPort implements HtmlActionFramePort {
  constructor(private readonly observationTimeoutMs = OBSERVATION_TIMEOUT_MS) {}
  async frameToken(context: PageActionAutomationContext): Promise<string> { return frameFor(context).frame.frameToken }

  // Background HTML uses the same paint barrier as Published, even for a
  // DOM-only observation. Without a capturer each frame can take a second.
  private async whilePainting<T>(context: PageActionAutomationContext, frameToken: string, signal: AbortSignal | undefined, capture: boolean,
    sample: (deadline: ObservationDeadline) => Promise<T>): Promise<T> {
    const { contents } = frameFor(context, frameToken)
    // A background workbench can report a visible frame even while the
    // owning window is hidden. The window owns the compositor.
    // TaskHtmlPreview keeps its isolated surface active between observations.
    // A second capturer would copy large images for a DOM-only operation.
    const hidden = isPublishedActionContext(context) ? capture
      : context.source !== 'isolated' && BrowserWindow.fromWebContents(contents)?.isVisible() === false
    if (hidden) contents.beginFrameSubscription(true, () => {})
    const deadline = new ObservationDeadline(signal, this.observationTimeoutMs)
    try {
      return await sample(deadline)
    } finally {
      deadline.dispose()
      if (hidden && !contents.isDestroyed()) contents.endFrameSubscription()
    }
  }

  async observeAndCapture(context: PageActionAutomationContext, frameToken: string, signal?: AbortSignal,
    clip?: ObservationClip, inspect?: HtmlPageInspect): Promise<{ state: HtmlPageState; capture: HtmlActionCapture }> {
    return this.whilePainting(context, frameToken, signal, true, async deadline => {
      const { state, geometry } = await this.readObservation(context, frameToken, deadline, inspect)
      // The immediately preceding DOM sample already completed frame paint.
      const capture = clip ? await this.captureClip(context, frameToken, deadline, geometry, clip)
        : await this.captureReady(context, frameToken, deadline)
      deadline.check('complete')
      return { state, capture }
    })
  }

  async observe(context: PageActionAutomationContext, frameToken: string, signal?: AbortSignal, inspect?: HtmlPageInspect): Promise<HtmlPageState> {
    return this.whilePainting(context, frameToken, signal, false, async deadline => (await this.readObservation(context, frameToken, deadline, inspect)).state)
  }

  /** Resolve a single accessible control across the same preview frames.
   * Scrolling is only preparation. Normal observation and hit testing follow. */
  async reveal(context: HtmlPreviewAutomationContext, frameToken: string, input: HtmlActionRevealInput,
    deadline: ObservationDeadline, checkSource: () => Promise<void>) {
    if (context.source !== 'isolated') return
    const { frame } = frameFor(context, frameToken)
    const root = await actionRootGeometry(frame, deadline)
    if (!root?.visible) return
    const descendants = await visibleChildFrames(frame, visibleLocalRect({ frame, chain: [root] }), deadline)
    if (descendants.excluded.some(entry => !['not-visible', 'empty-paint'].includes(entry.reason))) return
    const find = htmlActionScript({ type: 'locate', action: input.action, label: input.target.label })
    let match: { owner: WebFrameMain; element: HtmlScrollCandidate } | undefined
    for (const owner of [frame, ...descendants.visible.map(entry => entry.frame)]) {
      const candidates = await deadline.wait('locate', () => owner.executeJavaScript(find)) as HtmlScrollCandidate[]
      for (const element of candidates) {
        if (!matchesViewActionTarget(element, input.target, input.action)) continue
        if (match) return
        match = { owner, element }
      }
    }
    if (!match) return
    const { owner, element } = match
    await checkSource()
    const scroll = htmlActionScript({ type: 'reveal', path: element.path, fingerprint: element.fingerprint })
    const result = await deadline.wait('scroll', () => owner.executeJavaScript(scroll)) as HtmlPageActionResult
    return result.applied ? element.nodeId : undefined
  }

  private async readObservation(context: PageActionAutomationContext, frameToken: string, deadline: ObservationDeadline, inspect?: HtmlPageInspect) {
    const { contents, frame } = frameFor(context, frameToken)
    // Let postMessage navigation from a clicked child reach the host, then
    // wait for the new originals before collecting the frame tree.
    await deadline.wait('root-ready', () => frame.executeJavaScript(htmlObservationReadyScript(isPublishedActionContext(context))))
    frameFor(context, frameToken)
    await prepareVisibleFramePaint(contents, frame, deadline)
    frameFor(context, frameToken)
    const geometry = await actionRootGeometry(frame, deadline)
    if (!geometry?.visible) throw new Error('HTML 预览当前没有可见画面')
    const rootClip = visibleLocalRect({ frame, chain: [geometry] })
    const observed = await deadline.wait('dom-root', () => frame.executeJavaScript(htmlActionScript({
      type: 'observe', clip: rootClip, inspect,
      scrollTargets: !isPublishedActionContext(context) && context.source === 'isolated' && !inspect,
    }))) as HtmlPageState
    const scope = observed.observationScope = { kind: 'visible-preview-frames' as const,
      coordinateSpace: 'preview-viewport-css-pixels' as const, viewport: observed.viewport,
      limitations: ['按当前几何可见 frame 与视口内元素观察；遮挡在动作前另做命中检查，隐藏或不可达 frame 的后代未遍历', '捕获全部可见候选；HTML 详情按当前 generation 的可续读窗口返回',
        '诊断覆盖页面加载状态和每个 frame 的前 24 张图片；运行日志仅保留最近 32 条 warning/error'],
      frames: [{ frameId: frame.frameTreeNodeId,
      url: frame.url, status: 'observed' as const, matchedElements: observed.matchedElements ?? observed.elements.length,
      returnedElements: observed.elements.length, truncatedElements: Math.max(0, (observed.matchedElements ?? observed.elements.length) - observed.elements.length) }] as HtmlFrameObservationScope[] }
    const descendants = await visibleChildFrames(frame, rootClip, deadline)
    const samples = await Promise.all(descendants.visible.map(async entry => {
      const child = entry.frame
      try {
        const state = await deadline.wait('dom-frame', () => child.executeJavaScript(htmlActionScript({ type: 'observe', clip: visibleLocalRect(entry) }))) as HtmlPageState
        const elements = state.elements.map(element => ({ ...element, frameToken: child.frameToken, frameProcessId: child.processId, rect: mapRect(element.rect, entry.chain) }))
          .filter(element => element.rect.width > 0 && element.rect.height > 0)
        return { state, elements, scope: { frameId: child.frameTreeNodeId, url: child.url, status: 'observed' as const,
          matchedElements: state.matchedElements ?? state.elements.length, returnedElements: elements.length,
          truncatedElements: Math.max(0, (state.matchedElements ?? state.elements.length) - state.elements.length) } }
      } catch (error) {
        if (deadline.signal.aborted) throw error
        return { scope: { frameId: child.frameTreeNodeId, url: child.url, status: 'unavailable' as const, matchedElements: 0,
          returnedElements: 0, truncatedElements: 0, reason: error instanceof Error ? error.message : String(error) } }
      }
    }))
    // Merge in the original frame order regardless of IPC completion order.
    for (const sample of samples) {
      if (sample.state) {
        observed.structure.push(...sample.state.structure)
        observed.diagnostics.push(...sample.state.diagnostics)
        if (sample.state.observationIssues?.length)
          (observed.observationIssues ??= []).push(...sample.state.observationIssues)
        observed.elements.push(...sample.elements)
      }
      scope.frames.push(sample.scope)
    }
    for (const entry of descendants.excluded) scope.frames.push({ frameId: entry.frame.frameTreeNodeId, url: entry.frame.url,
      status: ['not-visible', 'empty-paint'].includes(entry.reason) ? 'not-visible' : 'unavailable', matchedElements: 0,
      returnedElements: 0, truncatedElements: 0, reason: entry.reason })
    deadline.check('dom-complete')
    frameFor(context, frameToken)
    if (!observed || !sameHtmlPreviewDocumentUrl(observed.url, isPublishedActionContext(context) ? context.url : context.lease.url) || !Array.isArray(observed.elements))
      throw new Error('HTML 页面观察来源不匹配')
    return { state: observed, geometry }
  }

  async act(context: PageActionAutomationContext, frameToken: string,
    input: Extract<HtmlPageOperation, { type: 'click' | 'input' }>, isCurrent = () => true, options: HtmlActionOptions = {}): Promise<DesktopActionResult> {
    const { contents, frame } = frameFor(context, frameToken)
    const blocked = (reason: string): HtmlPageActionResult => ({ applied: false, reason, trustedInputDispatched: false })
    if (isPublishedActionContext(context)) {
      const deadline = new ObservationDeadline(options.signal)
      let ready: unknown
      try {
        ready = await deadline.wait('input-ready', () => frame.executeJavaScript(publishedInputReadyScript(options.observedTarget)))
      } catch { options.signal?.throwIfAborted() }
      finally { deadline.dispose() }
      frameFor(context, frameToken)
      if (ready !== 'ready') return blocked(ready === 'stale' ? 'stale-element' : 'input-not-ready')
    }
    const descendants = input.frameToken ? await visibleChildFrames(frame) : null
    const entry = input.frameToken ? descendants!.visible.find(child => child.frame.frameToken === input.frameToken && child.frame.processId === input.frameProcessId) : { frame, chain: [] }
    if (!entry) return blocked('stale-element')
    const preparation = new ObservationDeadline(options.signal)
    let prepared: HtmlPageActionResult & { waitedForEntry?: true }
    try {
      prepared = await preparation.wait('input-hit-test', () =>
        entry.frame.executeJavaScript(htmlActionScript(input, isPublishedActionContext(context))) as Promise<HtmlPageActionResult>)
      if (prepared.waitedForEntry && prepared.applied) {
        await options.checkSource?.()
        const ready = await preparation.wait('input-after-transition', () =>
          frame.executeJavaScript(publishedInputReadyScript(options.observedTarget)))
        if (ready !== 'ready') return blocked('stale-element')
      }
    } catch {
      options.signal?.throwIfAborted()
      return blocked('input-not-ready')
    } finally { preparation.dispose() }
    const gesture = input.type === 'click' ? input.gesture : undefined
    // A covered centre does not rule out a valid drag at its requested start.
    // The second hit test below checks that exact point and every frame owner.
    if (!prepared?.rect || !prepared.applied && !(gesture?.action === 'drag' && prepared.reason === 'covered-element'))
      return { ...prepared, applied: false, trustedInputDispatched: false }
    const rootGeometry = frame.parent && gesture?.action === 'drag' && gesture.withTouch
      ? await ownerGeometry(frame, gesture.withTouch)
      : await actionRootGeometry(frame)
    if (!rootGeometry?.visible) return blocked(rootGeometry?.reason ?? 'not-visible')
    const chain = [...entry.chain, rootGeometry]
    const rect = mapRect(prepared.rect, chain)
    if (rect.width <= 0 || rect.height <= 0) return blocked('not-visible')
    const rootPoint = (p: { x: number; y: number }) => ({
      x: rootGeometry.x + p.x * rootGeometry.scaleX, y: rootGeometry.y + p.y * rootGeometry.scaleY,
    })
    const path = gesture?.action === 'drag' ? gesture.path.map(rootPoint) : undefined
    const withTouch = gesture?.action === 'drag' && gesture.withTouch ? rootPoint(gesture.withTouch) : undefined
    const clip = rootGeometry.clip
    const outside = (p: { x: number; y: number }) =>
      p.x < clip.x || p.x >= clip.x + clip.width || p.y < clip.y || p.y >= clip.y + clip.height
    if (path?.some(outside) || withTouch && outside(withTouch))
      return blocked('not-visible')
    const point = path?.[0] ?? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    // Take the requested baseline before the final hit test. An invalid clip
    // cannot spend an input, and the screenshot cannot postpone a release.
    let start: HtmlActionCapture | undefined
    if (options.frames) {
      try { start = await this.capture(context, frameToken, options.signal, options.frames) }
      catch (error) {
        options.signal?.throwIfAborted()
        return blocked(error instanceof Error ? error.message : '无法截取操作前画面')
      }
    }
    const localPoint = { ...point }
    for (const geometry of [...chain].reverse()) { localPoint.x = (localPoint.x - geometry.x) / geometry.scaleX; localPoint.y = (localPoint.y - geometry.y) / geometry.scaleY }
    const checked = await entry.frame.executeJavaScript(htmlActionScript({ ...input, point: localPoint })) as HtmlPageActionResult
    if (!checked?.applied) return { ...checked, applied: false, trustedInputDispatched: false }
    // Subsequent focus and retention checks use the native value. Leave the
    // caller's text untouched in the operation journal.
    if (input.type === 'input' && checked.resolvedOptionValue !== undefined)
      input = { ...input, value: checked.resolvedOptionValue }
    let currentFrame = entry.frame, currentPoint = localPoint
    while (currentFrame.parent) {
      const geometry = await ownerGeometry(currentFrame, currentPoint)
      if (!geometry?.visible) return blocked(geometry?.reason ?? 'not-visible')
      currentPoint = { x: geometry.x + currentPoint.x * geometry.scaleX, y: geometry.y + currentPoint.y * geometry.scaleY }
      currentFrame = currentFrame.parent
    }
    frameFor(context, frameToken)
    if (!isCurrent()) throw new Error('HTML 观察已停止')
    if (!isPublishedActionContext(context) && await authoringViewport(context)) return blocked('authoring-active')
    const attachedHere = !contents.debugger.isAttached()
    if (attachedHere) contents.debugger.attach('1.3')
    const command = async (method: string, parameters: Record<string, unknown>, sessionId?: string) => {
      if (!isCurrent()) throw new Error('HTML 观察已停止')
      return contents.debugger.sendCommand(method, parameters, sessionId)
    }
    const selectFocusLost = new Error('下拉控件的焦点已变化，已停止发送按键')
    const checkInput = async (requireFocus = true) => {
      if (input.type !== 'input') throw new Error('HTML 输入类型不匹配')
      if (!isCurrent()) throw new Error('HTML 观察已停止')
      const focused = contents.focusedFrame
      // Tab can scroll to the next field. Verify the value on the original
      // control at its current position, keeping the hit point for dispatch.
      const target = await entry.frame.executeJavaScript(htmlActionScript({ ...input, point: requireFocus ? localPoint : undefined, requireFocus,
        expectedIdentity: prepared.identityFingerprint })) as HtmlPageActionResult
      if (checked.selectIndex !== undefined && !target.applied && target.reason === 'input-focus-changed') throw selectFocusLost
      if ((requireFocus && (focused?.processId !== entry.frame.processId || focused.frameToken !== entry.frame.frameToken)) || !target.applied)
        throw new Error('真实输入目标或焦点已变化，未继续发送文字')
      return target
    }
    const key = async (name: string, code: number, modifiers = 0) => {
      if (input.type === 'input') await checkInput()
      await command('Input.dispatchKeyEvent', { type: 'keyDown', key: name, windowsVirtualKeyCode: code, modifiers })
      // Always release an issued key, including a concurrent Stop.
      await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: name, windowsVirtualKeyCode: code, modifiers })
    }
    let mouseSession: string | undefined
    let stopWatching: (() => void) | undefined
    let navigationStarted: Promise<void> | undefined
    let reloadedFrame: DesktopActionResult['reloadedFrame']
    try {
      let inputOutcome: HtmlPageActionResult['inputOutcome']
      // After an isolated window grows, Chromium can route trusted input to the
      // empty shell instead of its cross-process iframe. Address the checked
      // preview directly, once, without replaying a click on a lost target.
      if (!isPublishedActionContext(context) && context.source === 'isolated' && frame.processId !== contents.mainFrame.processId) {
        const { targetInfo } = await command('Target.getTargetInfo', {})
        const { targetInfos } = await command('Target.getTargets', { filter: [{ type: 'iframe' }] })
        const targets = targetInfos.filter((target: { parentFrameId?: string; url: string }) =>
          target.parentFrameId === targetInfo.targetId && sameHtmlPreviewDocumentUrl(target.url, context.lease.url))
        if (targets.length !== 1) return blocked('stale-element')
        mouseSession = (await command('Target.attachToTarget', { targetId: targets[0].targetId, flatten: true })).sessionId
        frameFor(context, frameToken)
      }
      if (gesture) {
        const keyboard = gesture.action === 'holdKey'
        const focused = () => contents.focusedFrame?.frameToken === entry.frame.frameToken
          && contents.focusedFrame?.processId === entry.frame.processId
        // Keyboard input must never fall through to the editor or a sibling
        // preview. Establish frame focus without inventing a mouse click.
        if (keyboard && !focused()) {
          await entry.frame.executeJavaScript('window.focus()')
          if (!focused()) return blocked('input-focus-changed')
        }
        if (keyboard && input.type === 'click') {
          if (!isCurrent()) throw new Error('HTML 观察已停止')
          const target = await entry.frame.executeJavaScript(htmlActionScript({ ...input,
            point: localPoint, focusForKey: true })) as HtmlPageActionResult
          if (!target.applied) return { ...target, trustedInputDispatched: false }
          if (!focused()) return blocked('input-focus-changed')
        }
        const blur = new AbortController()
        const interrupt = () => blur.abort(new Error('预览焦点发生变化，已中止持续输入'))
        contents.on('blur', interrupt)
        try {
          const signal = options.signal ? AbortSignal.any([options.signal, blur.signal]) : blur.signal
          const motion = await this.whilePainting(context, frameToken, signal, true, deadline =>
            runPreviewGesture(gesture.action === 'drag' ? { ...gesture, path: path!, withTouch } : gesture, deadline.signal, {
              check: () => {
                deadline.check('gesture')
                frameFor(context, frameToken)
                if (!isCurrent() || entry.frame.detached || entry.frame.isDestroyed() || keyboard && !focused())
                  throw new Error('预览、目标或焦点发生变化，已中止持续输入')
              },
              // Release bypasses the stop check. The same session that received
              // the press must be told to lift, even on cancellation.
              send: (method, params) => contents.debugger.sendCommand(method, params, mouseSession),
              sample: async () => {
                const clip = visibleLocalRect({ frame: entry.frame, chain })
                return entry.frame.executeJavaScript(`${htmlActionScript({ type: 'observe', clip, textOnly: true })}.structure`) as Promise<string[]>
              },
              start,
              ...(options.visual !== false && { capture: () => options.frames?.clip
                ? this.captureClip(context, frameToken, deadline, rootGeometry, options.frames.clip)
                : this.captureReady(context, frameToken, deadline, 512) }),
            }))
          return { applied: true, point: checked.point, rect: checked.rect, trustedInputDispatched: true, motion }
        } finally { contents.off('blur', interrupt) }
      }
      const mouse = { x: currentPoint.x, y: currentPoint.y }
      await command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...mouse }, mouseSession)
      if (mouseSession) frameFor(context, frameToken)
      // A click can change the fragment and reload in the same handler. The
      // navigation IPC can reach Main on either side of the mouseReleased ACK.
      if (input.type === 'click' && !isPublishedActionContext(context) && context.source === 'isolated') {
        const { url, frameTreeNodeId } = frame
        let started!: () => void
        navigationStarted = new Promise<void>(resolve => { started = resolve })
        const navigation = (event: Electron.WebContentsDidStartNavigationEventParams) => {
          if (event.isSameDocument || event.frame?.frameTreeNodeId !== frameTreeNodeId || !sameHtmlPreviewDocumentUrl(event.url, url)) return
          started()
          reloadedFrame = async signal => {
            if (contents.isLoading()) await once(contents, 'did-stop-loading', { signal })
            const next = frameFor(context).frame
            if (next.frameTreeNodeId !== frameTreeNodeId || !sameHtmlPreviewDocumentUrl(next.url, url) || next.frameToken === frameToken)
              throw new Error('无法确认原预览页已重新加载，请重新观察')
            return next.frameToken
          }
        }
        contents.on('did-start-navigation', navigation)
        stopWatching = () => contents.off('did-start-navigation', navigation)
      }
      const startedAt = performance.now()
      await command('Input.dispatchMouseEvent', { type: 'mousePressed', ...mouse, button: 'left', clickCount: 1 }, mouseSession)
      await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', ...mouse, button: 'left', clickCount: 1 }, mouseSession)
      if (navigationStarted && !reloadedFrame) {
        // Drain the renderer's click handler before closing the listener. A
        // navigating realm may never answer, so the navigation itself wins.
        const deadline = new ObservationDeadline(options.signal, this.observationTimeoutMs)
        try {
          await deadline.wait('after-click', () => Promise.race([navigationStarted!, frame.executeJavaScript('true')]))
        } catch (error) {
          // Both trusted events landed. A stalled transition is a failed
          // observation, never a reason to press the button again.
          reloadedFrame = async () => { throw error }
        } finally { deadline.dispose() }
      }
      if (input.type === 'input') {
        await checkInput()
        let actual: HtmlPageActionResult | undefined
        if (checked.selectIndex !== undefined) {
          try {
            await key('Home', 36)
            for (let index = 0; index < checked.selectIndex; index++) await key('ArrowDown', 40)
            await key('Enter', 13)
            await key('Tab', 9)
          } catch (error) {
            // A native change handler can redraw the select after ArrowDown,
            // before Enter or Tab. Never send another key after focus loss.
            if (error !== selectFocusLost || checked.value === input.value) throw error
            actual = await checkInput(false)
            if (actual.value !== input.value || actual.selectIndex !== checked.selectIndex) throw error
          }
        } else if (checked.dateParts) {
          for (const [index, part] of checked.dateParts.entries()) {
            for (let step = 0; step < 6; step++) await key('ArrowLeft', 37)
            for (let step = 0; step < index; step++) await key('ArrowRight', 39)
            await key('Backspace', 8)
            for (const character of part) {
              await checkInput()
              const code = character.charCodeAt(0)
              await command('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: character, windowsVirtualKeyCode: code })
              try {
                await checkInput()
                await command('Input.dispatchKeyEvent', { type: 'char', key: character, text: character, windowsVirtualKeyCode: code })
              } finally { await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: character, windowsVirtualKeyCode: code }) }
            }
          }
        } else if (checked.range) {
          const desired = Number(input.value), range = checked.range
          await key(desired - range.min <= range.max - desired ? 'Home' : 'End', desired - range.min <= range.max - desired ? 36 : 35)
          let value = Number((await checkInput()).value)
          while (Math.abs(value - desired) > range.step / 2) {
            const up = desired > value, page = Math.abs(desired - value) >= Math.max(range.step, (range.max - range.min) / 10) + range.step
            await key(page ? up ? 'PageUp' : 'PageDown' : up ? 'ArrowUp' : 'ArrowDown', page ? up ? 33 : 34 : up ? 38 : 40)
            const next = Number((await checkInput()).value)
            if (next === value) break
            value = next
          }
        } else {
          await key('a', 65, 2)
          await key('Backspace', 8)
          if (input.value) { await checkInput(); await command('Input.insertText', { text: input.value }) }
        }
        if (checked.selectIndex === undefined) await key('Tab', 9)
        actual ??= await checkInput(false)
        if (checked.range ? Number(actual.value) !== Number(input.value) : actual.value !== input.value)
          inputOutcome = { status: 'value-mismatch', requestedValue: input.value, actualValue: actual.value ?? '' }
      }
      if (!reloadedFrame) frameFor(context, frameToken)
      return { applied: true, point: checked.point, rect: checked.rect, trustedInputDispatched: true,
        ...(checked.resolvedOptionValue !== undefined && { resolvedOptionValue: checked.resolvedOptionValue }),
        ...(start && { motion: { startedAt, durationMs: Math.round(performance.now() - startedAt), frames: [{ atMs: 0, capture: start }] } }),
        ...(reloadedFrame ? { reloadedFrame } : {}), ...(inputOutcome ? { inputOutcome } : {}) }
    } finally {
      stopWatching?.()
      if (attachedHere && contents.debugger.isAttached()) contents.debugger.detach()
      else if (mouseSession && contents.debugger.isAttached()) {
        // A navigation during the action may already have detached the child.
        await contents.debugger.sendCommand('Target.detachFromTarget', { sessionId: mouseSession }).catch(() => {})
      }
    }
  }

  async reload(context: HtmlPreviewAutomationContext, frameToken: string, signal: AbortSignal) {
    const { frame, contents } = frameFor(context, frameToken)
    const { url, frameTreeNodeId } = frame
    signal.throwIfAborted()
    // Keep the document origin, iframe and its isolated session. Recreating
    // the window would silently start the exercise with empty storage.
    if (!frame.reload()) throw new Error('当前预览无法重新加载。')
    // did-stop-loading covers the whole WebContents. Wait for this frame's
    // own document load, which can retain its current renderer identity.
    for await (const [, main, processId, routingId] of on(contents, 'did-frame-finish-load', { signal })) {
      if (main) continue
      const next = frameFor(context).frame
      if (next.frameTreeNodeId !== frameTreeNodeId || !sameHtmlPreviewDocumentUrl(next.url, url)) break
      if (next.processId === processId && next.routingId === routingId) return next.frameToken
    }
    throw new Error('无法确认原预览页已重新加载，请重新观察')
  }

  async navigate(context: PageActionAutomationContext, frameToken: string, index: number): Promise<void> {
    if (isPublishedActionContext(context)) throw new Error('请通过工程里的跳转控件切换页面')
    const { contents, frame } = frameFor(context, frameToken)
    const courseNavigated = await frame.executeJavaScript(htmlCourseNavigateScript(index))
    frameFor(context, frameToken)
    if (courseNavigated === true) return
    const posted = await contents.mainFrame.executeJavaScript(iframeScript(context.lease.url, 'navigate', context.lease.loadId, index))
    if (posted !== true) throw new Error('HTML 预览框架当前不可见或来源已变化')
    await new Promise(resolve => setTimeout(resolve, 80))
    frameFor(context, frameToken)
  }

  async capture(context: PageActionAutomationContext, frameToken: string, signal?: AbortSignal, sample?: ViewActionFrames): Promise<HtmlActionCapture> {
    if (sample) return this.whilePainting(context, frameToken, signal, true, async deadline => {
      if (!sample.clip) return this.captureReady(context, frameToken, deadline, 512)
      const geometry = await actionRootGeometry(frameFor(context, frameToken).frame, deadline)
      if (!geometry?.visible) throw new Error('预览没有可见画面')
      return this.captureClip(context, frameToken, deadline, geometry, sample.clip)
    })
    const deadline = new ObservationDeadline(signal, this.observationTimeoutMs)
    try {
      const { contents, frame } = frameFor(context, frameToken)
      await prepareVisibleFramePaint(contents, frame, deadline)
      return await this.captureReady(context, frameToken, deadline)
    } finally { deadline.dispose() }
  }

  /** Crop at capture time. The preview's CSS coordinates belong to its iframe,
   * while capturePage takes an integer rectangle in the host window. */
  private async captureClip(context: PageActionAutomationContext, frameToken: string, deadline: ObservationDeadline,
    geometry: FrameGeometry, requested: ObservationClip): Promise<HtmlActionCapture> {
    const { contents } = frameFor(context, frameToken)
    const viewport = { width: geometry.viewportWidth, height: geometry.viewportHeight }
    const visible = mapRect({ x: 0, y: 0, ...viewport }, [geometry])
    const rect = mapRect(requested, [{ ...geometry, clip: visible }])
    if (!rect.width || !rect.height) throw new Error(`局部观察 clip 不在当前可见视口内，请按预览 CSS 像素指定 0,0,${viewport.width},${viewport.height} 内的区域`)
    const zoom = contents.getZoomFactor()
    const x = Math.floor(rect.x * zoom), y = Math.floor(rect.y * zoom)
    const width = Math.ceil((rect.x + rect.width) * zoom) - x, height = Math.ceil((rect.y + rect.height) * zoom) - y
    const bitmap = await deadline.wait('capture', () => contents.capturePage({ x, y, width, height }))
    const capturedAt = performance.now()
    if (bitmap.isEmpty()) throw new Error('预览没有生成真实截图')
    // NativeImage.getSize() reports DIP. The PNG header gives the actual
    // pixel dimensions including the monitor's scale factor.
    const png = await deadline.wait('encode', () => encodeCapture(bitmap))
    frameFor(context, frameToken)
    const pixels = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
    const clip = { x: (x / zoom - geometry.x) / geometry.scaleX, y: (y / zoom - geometry.y) / geometry.scaleY,
      width: width / zoom / geometry.scaleX, height: height / zoom / geometry.scaleY }
    return { png, capturedAt, ...pixels, coverage: { ...pixels, viewport, clip, coordinateSpace: 'preview-viewport-css-pixels',
      scale: { x: pixels.width / clip.width, y: pixels.height / clip.height } } }
  }

  private async captureReady(context: PageActionAutomationContext, frameToken: string, deadline: ObservationDeadline,
    maxEdge?: number): Promise<HtmlActionCapture> {
    const { contents } = frameFor(context, frameToken)
    const capture = async (bitmap: Electron.NativeImage, minimum: number) => {
      const capturedAt = performance.now()
      const { width, height } = bitmap.getSize()
      if (bitmap.isEmpty() || width < minimum || height < minimum) throw new Error('预览没有生成真实截图')
      const frame = maxEdge && Math.max(width, height) > maxEdge
        ? bitmap.resize(width > height ? { width: maxEdge } : { height: maxEdge }) : bitmap
      const png = await deadline.wait('encode', () => encodeCapture(frame))
      frameFor(context, frameToken)
      return { png, capturedAt, ...frame.getSize() }
    }
    if (isPublishedActionContext(context)) {
      const bitmap = await deadline.wait('capture', () => contents.capturePage())
      return capture(bitmap, 1)
    }
    const rect = await deadline.wait('capture-geometry', () => contents.mainFrame.executeJavaScript(iframeScript(context.lease.url, 'rect'))) as {
      x: number; y: number; width: number; height: number; viewportWidth: number; viewportHeight: number
    } | null
    if (!rect) throw new Error('HTML 预览不可见，请打开该文档的预览')
    const x = Math.max(0, Math.floor(rect.x)), y = Math.max(0, Math.floor(rect.y))
    const fullWidth = Math.ceil(Math.min(rect.x + rect.width, rect.viewportWidth) - x)
    const fullHeight = Math.ceil(Math.min(rect.y + rect.height, rect.viewportHeight) - y)
    const minimum = 8, width = Math.min(2048, fullWidth), height = Math.min(2048, fullHeight)
    if (width < minimum || height < minimum) throw new Error('HTML 预览没有可见画面')
    const bitmap = await deadline.wait('capture', () => contents.capturePage({ x, y, width, height }))
    return capture(bitmap, minimum)
  }

  onChange(context: PageActionAutomationContext, frameToken: string, scope: HtmlPageState['observationScope'],
    receive: (text: string | null) => void): () => void {
    const { contents, frame } = frameFor(context, frameToken)
    const observed = new Set(scope?.frames.filter(item => item.status === 'observed').map(item => item.frameId))
    const frames = frame.framesInSubtree.filter(child => child === frame || observed.has(child.frameTreeNodeId))
    const cancel = 'preview-stop-' + randomUUID()
    const script = previewChangeScript(cancel)
    let stopped = false
    const close = () => { if (!stopped) receive(null) }
    const listen = async (child: WebFrameMain) => {
      try {
        while (!stopped) {
          const text = await child.executeJavaScript(script) as unknown
          if (stopped) return
          if (typeof text !== 'string' || !text || child.detached || child.isDestroyed()) return close()
          frameFor(context, frameToken)
          if (child !== frame && !(await ownerGeometry(child))?.visible) return
          if (!stopped) receive(text)
        }
      } catch { close() }
    }
    contents.once('destroyed', close)
    contents.once('render-process-gone', close)
    for (const child of frames) void listen(child)
    return () => {
      stopped = true
      contents.off('destroyed', close)
      contents.off('render-process-gone', close)
      for (const child of frames) {
        try {
          if (!child.detached && !child.isDestroyed())
            void child.executeJavaScript('dispatchEvent(new Event(' + JSON.stringify(cancel) + '))').catch(() => {})
        } catch { /* Closing a renderer can destroy its frame before IPC. */ }
      }
    }
  }

  onDiagnostic(context: PageActionAutomationContext, frameToken: string,
    receive: (diagnostic: HtmlActionDiagnostic) => void): () => void {
    return listenHtmlDiagnostics(contentsFor(context), frameToken, receive)
  }
}

/** Only the isolated task window has a single page and can listen before its frame exists. */
export function listenHtmlDiagnostics(contents: WebContents, frameToken: string | undefined,
  receive: (diagnostic: HtmlActionDiagnostic) => void): () => void {
  const listener = (event: Electron.Event<Electron.WebContentsConsoleMessageEventParams>) => {
    if (!['warning', 'error'].includes(event.level)) return
    if (frameToken !== undefined) {
      let source: WebFrameMain | null | undefined = event.frame
      while (source && source.frameToken !== frameToken) source = source.parent
      if (!source) return
    }
    // Chromium can refuse initial focus in the preview iframe even when the
    // dialog focuses its button normally on open. Keep the diagnostic visible.
    const blockedAutofocus = event.sourceId.startsWith('courseware-preview://')
      && /^Blocked autofocusing on a <[a-z][a-z0-9-]*> element in a cross-origin subframe\.$/.test(event.message)
    receive({ level: event.level === 'error' && !blockedAutofocus ? 'error' : 'warning', message: event.message.slice(0, 1000),
      source: event.sourceId.slice(0, 400), line: event.lineNumber })
  }
  contents.on('console-message', listener)
  return () => { if (!contents.isDestroyed()) contents.off('console-message', listener) }
}
