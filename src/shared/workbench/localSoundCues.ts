/** Optional shortcuts alongside an authored score or layered effect. */
export const localSoundCues = {
  music: ['playful', 'suspense', 'march', 'calm', 'wonder', 'jazz'],
  sfx: ['boots', 'step', 'coin', 'bell', 'sword', 'thunder', 'drumroll', 'whoosh', 'impact',
    'pop', 'click', 'paper', 'water', 'wind', 'applause'],
} as const

export function parseLocalSoundCue(prompt: string) {
  return /^([a-z]+)(?:#([1-9]\d*))?$/.exec(prompt.trim().toLowerCase())
}

/** These examples are valid inputs to the respective local renderers. */
export const localSoundNotation = {
  music: '按行同步写谱，如 bpm 96\nkeys: 0.5 (F#4 R D4+A4 R)*2\nbass@0.6: D2:4。开头数字设每音拍数（默认1），(段)*次数，@音量，:拍数，R 休止，+ 同奏。乐器 keys/mallet/bass/strings/reed/horn/harp，drums 用 kick/snare/hat。指定秒数时全谱变速贴合。',
  sfx: '每行一层，如 sine 880>120 .38\nnoise 3800>250 .22 .35 .01。格式为 sine/triangle/saw/square/noise 频率Hz 时长秒 [增益 起点秒 起音秒 收尾秒]。频率和增益用 > 渐变。指定秒数时裁剪或补齐。',
}
