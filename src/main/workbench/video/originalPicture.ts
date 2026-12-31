import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { videoOptionsSchema } from '../../../shared/workbench/videoExport'

export async function workspacePicture(root: string | null | undefined, name: string, signal: AbortSignal) {
  if (!root || path.isAbsolute(name) || !isInsideRoot(root, path.resolve(root, name)) || !/\.mp4$/i.test(name))
    throw new Error('请指定工作区内原 MP4 的相对路径。')
  const file = await realpath(path.resolve(root, name))
  if (!isInsideRoot(await realpath(root), file)) throw new Error('原片不在工作区内。')
  return { file, options: await originalSettings(file, signal) }
}

export async function originalSettings(filename: string, signal: AbortSignal) {
  const { FilePathSource, Input, MP4 } = await import('mediabunny')
  signal.throwIfAborted()
  const file = new Input({ source: new FilePathSource(filename), formats: [MP4] })
  try {
    const [track] = await file.getVideoTracks()
    if (!track) throw new Error('原片没有视频画面。')
    const { averagePacketRate } = await track.computePacketStats(120)
    const options = videoOptionsSchema.safeParse({ width: await track.getDisplayWidth(), height: await track.getDisplayHeight(),
      fps: Math.round(averagePacketRate), duration: await track.computeDuration(), audio: true })
    if (!options.success) throw new Error('原片超出支持的分辨率、帧率或时长，请选择工作台导出的 MP4。')
    return options.data
  } finally { file.dispose() }
}
