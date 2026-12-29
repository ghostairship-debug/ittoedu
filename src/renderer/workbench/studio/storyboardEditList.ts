import { maxShots, shotSchema, type StoryShot } from './storyboard'

// The last column travels with a spreadsheet row. Ordinary cut lists need only file, in and out.
function csvFile(name: string) {
  const value = /^[\s']*[=+\-@]/.test(name) ? "'" + name : name
  return /[,"\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value
}

export function writeEditList(shots: StoryShot[]) {
  return '\uFEFF文件,入点（秒）,出点（秒）,倍速,静音,音量,镜头\r\n' + shots.map(shot =>
    [csvFile(shot.name), shot.start, shot.end, shot.rate ?? 1, shot.muted ? '是' : '否',
      shot.duration === null ? '' : shot.volume ?? 1, shot.id].join(',')
  ).join('\r\n') + '\r\n'
}

function table(text: string) {
  const delimiter = text.split(/\r?\n/, 1)[0].match(/[,\t;]/)?.[0] ?? ','
  const records: string[][] = []
  let row: string[] = [], field = '', quoted = false
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === undefined) throw new Error('剪辑表有未闭合的引号，请检查文件名。')
      if (ch !== '"') field += ch
      else if (text[i + 1] === '"') { field += '"'; i++ }
      else quoted = false
    } else if (ch === '"' && !field) quoted = true
    else if (ch === undefined || ch === '\n' || ch === '\r' || ch === delimiter) {
      row.push(field)
      field = ''
      if (ch === delimiter) continue
      if (row.some(value => value.trim())) records.push(row)
      row = []
      if (ch === '\r' && text[i + 1] === '\n') i++
    } else field += ch
  }
  return records
}

function seconds(value: string) {
  if (/^(?:\d+|\d*\.\d+)$/.test(value)) return Number(value)
  if (/^(?:\d+:)?[0-5]?\d:[0-5]\d(?:\.\d+)?$/.test(value))
    return value.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
  throw new Error('入点和出点请用秒数或时分秒。')
}

type Cut = { row: number; name: string; id: string; start: number; end: number; rate?: number; muted?: boolean; volume?: number }

export function readEditList(text: string) {
  const [headers, ...rows] = table(text.replace(/^\uFEFF/, ''))
  const fields = headers?.map(s => s.trim().toLowerCase().replace(/\s*[（(]秒[）)]$/, '')) ?? []
  function column(...names: string[]) {
    const matches = fields.flatMap((field, i) => names.includes(field) ? [i] : [])
    if (matches.length > 1) throw new Error('剪辑表的“' + names[0] + '”列重复。')
    return matches[0] ?? -1
  }
  const file = column('文件', '文件名', '素材', 'file', 'filename'), id = column('镜头', '镜头编号')
  const start = column('入点', 'in', 'start'), end = column('出点', 'out', 'end')
  const rate = column('倍速', '速率', 'rate', 'speed'), muted = column('静音', 'muted', 'mute')
  const volume = column('音量', 'volume')
  if ([file, start, end].includes(-1)) throw new Error('剪辑表需要文件、入点、出点三列。可选倍速、静音和音量。')
  if (!rows.length) throw new Error('剪辑表没有镜头。')
  if (rows.length > maxShots) throw new Error('剪辑表超过 ' + maxShots + ' 个镜头，当前稿未变。')
  const cuts: Cut[] = [], issues: string[] = []
  for (const [i, cells] of rows.entries()) {
    const row = i + 2
    try {
      if (cells.length !== headers.length) throw new Error('列数与表头不一致。')
      const name = cells[file].replace(/^'(?=[\s']*[=+\-@])/, '')
      if (!name.trim()) throw new Error('缺少文件名。')
      const cut: Cut = { row, name, id: cells[id]?.trim() ?? '', start: seconds(cells[start].trim()), end: seconds(cells[end].trim()) }
      const speed = cells[rate]?.trim(), mute = cells[muted]?.trim().toLowerCase()
      if (speed) {
        if (!/^(?:\d+|\d*\.\d+)$/.test(speed)) throw new Error('倍速请用数字。')
        cut.rate = Number(speed)
      }
      const level = cells[volume]?.trim()
      if (level) {
        if (!/^(?:\d+|\d*\.\d+)$/.test(level) || Number(level) > 1) throw new Error('音量请填 0 至 1。')
        cut.volume = Number(level)
      }
      if (mute) {
        if (['是', '1', 'true', 'yes'].includes(mute)) cut.muted = true
        else if (['否', '0', 'false', 'no'].includes(mute)) cut.muted = false
        else throw new Error('静音请填是或否。')
      }
      cuts.push(cut)
    } catch (e) { issues.push('第 ' + row + ' 行：' + (e as Error).message) }
  }
  return { cuts, issues }
}

function timed(shot: StoryShot, cut: Cut, base?: StoryShot) {
  // Preserve a hand edit if its column in the returned row was left alone.
  const start = cut.start === base?.start ? shot.start : cut.start
  const end = cut.end === base?.end ? shot.end : cut.end
  const rate = base && cut.rate === (base.rate ?? 1) ? shot.rate ?? 1 : cut.rate ?? shot.rate ?? 1
  const muted = cut.muted === base?.muted ? shot.muted : cut.muted ?? shot.muted
  const volume = base && cut.volume === (base.volume ?? 1) ? shot.volume ?? 1 : cut.volume ?? shot.volume ?? 1
  if (shot.start === start && shot.end === end && (shot.rate ?? 1) === rate && shot.muted === muted && (shot.volume ?? 1) === volume) return shot
  const next = { ...shot, start, end, muted }
  if (rate !== (shot.rate ?? 1)) next.rate = rate
  if (volume !== (shot.volume ?? 1)) next.volume = volume
  if (!shotSchema.safeParse(next).success) throw new Error(shot.duration === null
    ? '静帧入点应为 0，出点为停留秒数，倍速为 1。'
    : '请检查原片出入点和倍速（原片 ' + shot.duration + ' 秒，倍速 0.5 至 2，成片至少 0.1 秒）。')
  return next
}

// Loaded files supply fresh clips. Current shots keep their own media, captions and crop.
export function arrangeEditList(input: ReturnType<typeof readEditList>, current: StoryShot[],
  files: StoryShot[], exported?: StoryShot[]) {
  const issues = [...input.issues], conflicts: string[] = []
  const matches = input.cuts.map(cut => {
    if (current.length && cut.id) return current.find(s => s.id === cut.id && s.name === cut.name)
    const same = current.filter(s => s.name === cut.name)
    if (!same.length) return
    const exact = same.filter(s => s.start === cut.start && s.end === cut.end)
    return exact.length === 1 ? exact[0] : same.length === 1 ? same[0] : null
  })
  const touched = new Set<string>()
  const edits: StoryShot[] = [], local: StoryShot[] = []
  for (const [i, cut] of input.cuts.entries()) {
    try {
      const match = matches[i]
      let original: StoryShot
      if (!match) {
        if (current.length && cut.id) throw new Error('原镜头或素材已变化。')
        if (match === null) throw new Error('同名镜头无法根据原片时段区分。')
        const media = files.filter(s => s.name === cut.name)
        if (media.length !== 1) throw new Error(media.length ? '同名素材不唯一。' : '请与剪辑表一起选择素材。')
        original = { ...media[0], id: crypto.randomUUID() }
      } else {
        if (matches.indexOf(match) !== matches.lastIndexOf(match)) throw new Error('多行指向同一个已有镜头。')
        original = match
      }
      const base = match && exported?.find(s => s.id === match.id)
      const next = timed(original, cut, base)
      const conflict = match && (['start', 'end', 'rate', 'muted', 'volume'] as const)
        .some(key => next[key] !== match[key] && (!base || match[key] !== base[key]))
      if (conflict) conflicts.push('第 ' + cut.row + ' 行')
      if (match) touched.add(match.id)
      edits.push(next)
      local.push(conflict ? original : next)
    } catch (e) { issues.push('第 ' + cut.row + ' 行 ' + cut.name + '：' + (e as Error).message) }
  }
  if (!edits.length) throw new Error(issues.join(' '))
  if (edits.length + current.length - touched.size > maxShots) throw new Error('合入后超过 150 个镜头，当前稿未变。')
  const order = (shots: StoryShot[]) => shots.filter(s => touched.has(s.id)).map(s => s.id).join(',')
  const changedHere = exported && order(exported) !== order(current)
  const sameOrder = order(edits) === order(current)
  const keepOrder = changedHere && order(edits) === order(exported)
  if (changedHere && !sameOrder && !keepOrder) conflicts.push('镜头顺序')
  function ordered(selected: StoryShot[], retainOrder: boolean) {
    if (retainOrder) {
      const byId = new Map(selected.map(s => [s.id, s]))
      return current.map(s => byId.get(s.id) ?? s).concat(selected.filter(s => !touched.has(s.id)))
    }
    let index = 0
    const result = current.map(shot => touched.has(shot.id) ? selected[index++] : shot)
    return result.concat(selected.slice(index))
  }
  return { shots: ordered(edits, !!keepOrder), retained: ordered(local, !!changedHere), conflicts, issues }
}
