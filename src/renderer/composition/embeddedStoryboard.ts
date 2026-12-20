import { storyboardArchiveMime } from '../../shared/document/fileResourceMime'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import type { EditorStoreKernel } from '../store/editorStoreKernel'
import { commitEmbeddedEdits } from './embeddedOffice'

export interface StoryboardOwner { kernel: EditorStoreKernel; target: CapturedCourseTarget }

export function storyboardOriginal({ target }: StoryboardOwner, id: string) {
  const asset = target.project.assets[id], bytes = target.resources.assets[id]
  if (asset?.mimeType !== storyboardArchiveMime || !bytes) throw new Error('分镜原件已变化，请刷新工程原件。')
  return { asset, bytes }
}

export function insertStoryboard({ kernel, target }: StoryboardOwner, name: string, bytes: Uint8Array) {
  const id = 'storyboard_' + crypto.randomUUID()
  const filename = (name.trim().replace(/\.zip$/i, '').replace(/[\\/:*?"<>|]/g, '_') || '未命名分镜') + '.zip'
  return commitEmbeddedEdits(kernel, { ...target, activeStateId: null }, [{
    type: 'asset.add', bytes, asset: {
      id, filename, path: 'storyboards/' + id + '.zip', byteLength: bytes.byteLength, mimeType: storyboardArchiveMime,
    },
  }])
}

export function updateStoryboard(owner: StoryboardOwner, id: string, bytes: Uint8Array) {
  const { asset, bytes: expectedBytes } = storyboardOriginal(owner, id)
  return commitEmbeddedEdits(owner.kernel, { ...owner.target, activeStateId: null }, [{
    type: 'asset.replace', expectedBytes, bytes, asset: { ...asset, byteLength: bytes.byteLength },
  }], [['assets', id]])
}
