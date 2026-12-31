import type { VideoExportRequest } from '../../../shared/workbench/videoExport'
import { videoFrameCount } from './videoClock'

export function gifEncoderArgs({ width, height, fps, loop, duration }: VideoExportRequest, destination: string) {
  // A single global palette would buffer the entire raw clip. Match each
  // frame with its own palette, using stable ordered dithering for still areas.
  const palette = 'split[p][v];[p]palettegen=stats_mode=single[colors];[v][colors]paletteuse=new=1:dither=bayer:bayer_scale=3'
  // GIF stores frame delays in hundredths. The last frame may be partial.
  const lastFrame = videoFrameCount(duration, fps) - 1
  const delay = Math.max(2, Math.round(duration * 100) - Math.round(lastFrame * 100 / fps))
  return ['-f', 'rawvideo', '-pixel_format', 'bgra', '-framerate', String(fps),
    '-video_size', `${width}x${height}`, '-i', 'pipe:0', '-an', '-filter_complex', palette,
    '-loop', loop === false ? '-1' : '0', '-final_delay', String(delay), destination]
}
