import { z } from 'zod'

const gain = z.number().finite().min(0).max(1)
const effects = {
  denoise: z.boolean().optional(),
  normalize: z.boolean().optional(),
  original: gain.optional(),
}
const dubMix = z.object({ start: z.number().finite().nonnegative(), volume: gain }).strict()

/** The narration's clock is the edited timeline, independent of source cuts. */
export const videoAudioSchema = z.object({
  ...effects,
  dub: dubMix.extend({
    name: z.string(),
    src: z.string().regex(/^data:audio\/(?:mpeg|ogg|wav|mp4);base64,[A-Za-z0-9+/]+=*$/i),
  }).optional(),
}).strict()

export type VideoAudio = z.infer<typeof videoAudioSchema>

// AI can mix a local narration, but never supplies or receives its bytes here.
export const videoAudioEditSchema = z.object({ ...effects, dub: dubMix.partial().optional() }).strict()

export function videoAudioContext(audio?: VideoAudio) {
  const dub = audio?.dub
  return {
    denoise: !!audio?.denoise, normalize: !!audio?.normalize, original: audio?.original ?? 1,
    dub: dub && { name: dub.name, start: dub.start, volume: dub.volume },
  }
}

export function applyVideoAudioEdit(audio: VideoAudio | undefined, edit: unknown): VideoAudio {
  const { dub, ...changes } = videoAudioEditSchema.parse(edit)
  if (dub && !audio?.dub) throw new Error('请先在声音面板导入配音。')
  return {
    ...audio, ...changes,
    ...(audio?.dub && dub ? { dub: { ...audio.dub, ...dub } } : {}),
  }
}
