import { spawn } from 'node:child_process'
import { path as ffmpeg } from '@seankit/ffmpeg'
import type { VideoExportRequest } from '../../../shared/workbench/videoExport'
import { gifEncoderArgs } from './gifEncoder'

type WriteFrame = (image: Buffer) => Promise<void>

// The encoder only sees our own frame stream, PCM and private output files.
// Wait for process exit (also on cancellation) before removing those files.
export async function encode(args: string[], signal: AbortSignal, capture?: (write: WriteFrame) => Promise<void>) {
  signal.throwIfAborted()
  if (!ffmpeg) throw new Error('本机缺少视频编码器，请重新安装果铃工作台。')
  const binary = ffmpeg.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
  const child = spawn(binary, ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args],
    { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
  let diagnostic = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-1200) })
  child.on('error', error => { diagnostic = error.message })
  const closed = new Promise<number | null>(resolve => child.once('close', resolve))
  const stop = () => { child.kill() }
  signal.addEventListener('abort', stop, { once: true })
  // A broken pipe is reported through the write callback or exit code.
  child.stdin.on('error', () => {})
  try {
    if (capture) await capture(image => new Promise<void>((resolve, reject) => {
      signal.throwIfAborted()
      child.stdin.write(image, error => error ? reject(error) : resolve())
    }))
    child.stdin.end()
    const code = await closed
    signal.throwIfAborted()
    if (code !== 0) throw new Error('编码器未能完成视频。')
  } catch (error) {
    stop()
    await closed
    signal.throwIfAborted()
    if (diagnostic) throw new Error('视频编码失败。' + diagnostic, { cause: error })
    throw error
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

export function encodeVideo(input: VideoExportRequest, destination: string, signal: AbortSignal,
  capture: (write: WriteFrame) => Promise<void>) {
  if (input.format === 'gif') return encode(gifEncoderArgs(input, destination), signal, capture)
  const codec = input.format === 'mp4'
    ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-movflags', '+faststart']
    : ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '5', '-row-mt', '1', '-b:v', '0', '-crf', '26']
  return encode(['-f', 'rawvideo', '-pixel_format', 'bgra', '-framerate', String(input.fps),
    '-video_size', `${input.width}x${input.height}`, '-i', 'pipe:0', '-an', '-vf', 'scale=out_color_matrix=bt709,setsar=1',
    '-colorspace', 'bt709', '-pix_fmt', 'yuv420p', ...codec, destination], signal, capture)
}

const pcm = ['-f', 'f32le', '-ar', '48000', '-ac', '2']

export function encodePlayerAudio(audio: string, destination: string, signal: AbortSignal) {
  return encode([...pcm, '-i', audio, '-c:a', 'libmp3lame', '-b:a', '160k', destination], signal)
}

export function muxVideo(input: VideoExportRequest, picture: string, audio: string, destination: string, signal: AbortSignal) {
  const codec = input.format === 'mp4' ? ['-c:a', 'aac', '-movflags', '+faststart'] : ['-c:a', 'libopus']
  return encode(['-i', picture, ...pcm, '-i', audio, '-map', '0:v:0', '-map', '1:a',
    '-c:v', 'copy', ...codec, '-b:a', '160k', '-t', String(input.duration), destination], signal)
}
