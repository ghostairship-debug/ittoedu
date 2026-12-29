import type { ExecutionRunRecord } from './execution'

export const storyboardMessage = '分镜修改建议已生成，尚未应用。请预览后确认。'

/** The explicit editing card and ordinary chat use the same edit vocabulary. */
export function boardEditingPrompt(data: string, instruction: string, single?: 'still' | 'video') {
  const fields = single === 'still' ? '静帧只改 seconds、caption、fit' : '改 start 原片入点、seconds 成片秒数、rate 倍速、caption、fit、muted、volume(音量 0~1)'
  const guide = single
    ? '只回 {"changes":[{"id":1,"patch":{}}]}，在 patch 内仅填要改的字段。可' + fields + '。如需换画幅才加顶层 intent 对象，填 ratio。'
    : '把审片意见直接转成局部修改。只回 {"changes":[{"id":原镜号,"patch":{}}],"intent":{}}，没变的键省略。宿主算时长和出点。\n'
      + 'patch 可改 caption、source(换用同类型素材号)、start、rate(0.5~2，默认保留原片区间)、seconds(固定成片秒数)、fit、muted、视频 volume(音量 0~1)。'
      + 'intent 可改 ratio、order(新顺序全部原镜号)、totalSeconds(秒或"keep")、keep(锁定片长的原镜号数组或"all")、beats(新顺序中未锁定各镜的相对时长)。'
      + '指定成片时刻时，直接给 intent.align:[{before:该时刻开始的原镜号(片尾省略),at:成片秒数,trim:这段中只调出点的原镜号}]。软件按新顺序逐段算秒数，无需另给 seconds、keep、totalSeconds。'
  return [guide, data, '审片意见：' + instruction].join('\n')
}

export function timelineSnapshot({ version, data }: { version: string; data: string }) {
  return '【整条分镜 · 分镜快照】\n' + JSON.stringify({ version, data })
}

/** Only the original assistant turn identified by Main can open a proposal. */
export function proposedStoryboard(run: ExecutionRunRecord | null) {
  const version = run?.input.fileContext?.storyboard?.version
  if (!version || run?.status !== 'completed' || run.storyboardSuggestionIndex === undefined) return
  const message = run.messages[run.storyboardSuggestionIndex]
  if (message?.role === 'assistant' && typeof message.content === 'string') return { version, reply: message.content }
}
