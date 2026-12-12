import type { ExecutionDocumentReference } from '../../../shared/workbench/executionDesktop'
import { useEditorStore } from '../../store/editorStore'
import { officeFocus } from '../officeFocus'
import { freezeRegionTargets } from './regionTargets'
import { intersection } from './regionGeometry'

function visibleTab() {
  return document.querySelector<HTMLElement>('.lesson-workspace-workbench > :is(.lesson-course-tab,.lesson-file-tab):not([hidden])')
}

function viewportOf(tab: HTMLElement) {
  const clip = intersection(tab.getBoundingClientRect(), { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight })
  if (!clip || clip.width < 3 || clip.height < 3) throw new Error('请先展开要框选的内容区。')
  const x = Math.ceil(clip.x), y = Math.ceil(clip.y)
  return { x, y, width: Math.floor(clip.x + clip.width) - x, height: Math.floor(clip.y + clip.height) - y }
}

function identity(tab: HTMLElement, documents: readonly ExecutionDocumentReference[]) {
  const file = officeFocus.current()
  const name = file?.name?.split(/[\\/]/).at(-1)?.slice(0, 256) || undefined
  if (tab.classList.contains('lesson-course-tab')) {
    const { activeDocumentId, surfaceId, activeStateId, snapshot } = useEditorStore.getState().courseView
    return { file: name, documentId: activeDocumentId || undefined, surfaceId: surfaceId || undefined,
      stateId: activeStateId || undefined, revision: snapshot?.revision }
  }
  const revision = documents.find(ref => ref.documentId === file?.documentId)?.revision
  const pdfPage = tab.querySelector<HTMLSelectElement>('select[aria-label="PDF 当前页"]')
  // A Word selection may be on a different page. Paragraph indices give the actual hits.
  const page = pdfPage ? Number(pdfPage.value) : file?.format === 'pptx' ? file.focus?.page : undefined
  return { file: name, fileVersion: file?.fileVersion, documentId: file?.documentId, revision, page,
    part: file?.format === 'pptx' ? file.focus?.part : undefined, sheet: file?.focus?.sheet }
}

/** Only the current visible editor, never the surrounding conversation, OS desktop or another tab. */
export async function captureRegionFrame(documents: readonly ExecutionDocumentReference[]) {
  const capture = window.desktopAPI?.captureAuthoringObservation
  if (!capture) throw new Error('当前环境无法读取画面。')
  const tab = visibleTab()
  if (!tab) throw new Error('请先在工作台打开文件，再框选想修改的部分。')
  const bounds = viewportOf(tab), location = identity(tab, documents)
  const anchors = freezeRegionTargets(tab, bounds)
  const { dataUrl, capturedAt } = await capture(bounds)
  const image = new Image()
  image.src = dataUrl
  await image.decode()
  if (tab !== visibleTab() || JSON.stringify(bounds) !== JSON.stringify(viewportOf(tab))
    || JSON.stringify(location) !== JSON.stringify(identity(tab, documents))) throw new Error('当前画面已切换，请重新框选。')
  return { image, bounds, location, capturedAt, anchors }
}
export type RegionFrame = Awaited<ReturnType<typeof captureRegionFrame>>
