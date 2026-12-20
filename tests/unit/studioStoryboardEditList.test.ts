// @vitest-environment node
import { expect, it } from 'vitest'
import { archiveStory, emptyStory, openStoryArchive, storyTimeline, type StoryShot } from '../../src/renderer/workbench/studio/storyboard'
import { writeVtt } from '../../src/renderer/workbench/studio/storyboardCaptions'
import { arrangeEditList, readEditList, writeEditList } from '../../src/renderer/workbench/studio/storyboardEditList'

function shots() {
  const first: StoryShot = { id: crypto.randomUUID(), asset: crypto.randomUUID(), name: '片, "一".webm', mime: 'video/webm',
    duration: 8, start: 4, end: 5, rate: 0.5, caption: '海面', cues: [{ start: 4.25, end: 4.75, text: '浪花' }],
    muted: false, fit: 'cover' }
  const next: StoryShot = { ...first, id: crypto.randomUUID(), start: 0, end: 2, rate: 2, caption: '山林', cues: [], muted: true }
  const still: StoryShot = { id: crypto.randomUUID(), asset: crypto.randomUUID(), name: '片尾.png', mime: 'image/png',
    duration: null, start: 0, end: 1, caption: '', muted: false, fit: 'contain' }
  return [first, next, still]
}

it('sorts sheet rows without moving the subtitles, sound or crop to a different shot and survives an archive round trip', async () => {
  const original = shots()
  const [head, a, b, c] = writeEditList(original).split('\r\n')
  const rows = readEditList([head, b, a, c].join('\r\n'))
  const current = original.map((s, i) => i === 0 ? { ...s, caption: '新题头' } : s)
  const result = arrangeEditList(rows, current, [], original)
  expect(result.issues).toEqual([])
  expect(result.conflicts).toEqual([])
  expect(result.shots).toEqual([current[1], current[0], current[2]])
  const project = emptyStory()
  project.story.shots = result.shots
  for (const shot of result.shots) project.media.set(shot.asset, new Blob(['bytes'], { type: shot.mime }))
  const reopened = openStoryArchive(await archiveStory(project))
  expect(reopened.media.size).toBe(2)
  expect(reopened.story.shots).toEqual(result.shots)
  expect(storyTimeline(reopened.story.shots).map(row => row.end)).toEqual([1, 3, 4])
  expect(writeVtt(reopened.story)).toContain('00:00:01.500 --> 00:00:02.500\n浪花')
})

it('assembles an ordinary list and selected media, keeping repeated footage and diagnosing bad rows without clamping', () => {
  const [video, , still] = shots()
  const rows = readEditList('file,in,out,speed,mute\nclip.webm,00:00:01.25,2.5,1.25,yes\nclip.webm,2,10,1,no\n' +
    'clip.webm,4,5,,0\n片尾.png,0,2,,\nabsent.jpg,0,2,,\nclip.webm,2,text,,')
  const result = arrangeEditList(rows, [], [{ ...video, name: 'clip.webm', rate: undefined }, still])
  expect(result.shots).toMatchObject([
    { asset: video.asset, start: 1.25, end: 2.5, rate: 1.25, muted: true },
    { asset: video.asset, start: 4, end: 5, muted: false }, { asset: still.asset, end: 2 },
  ])
  expect(new Set(result.shots.map(s => s.id)).size).toBe(3)
  expect(result.issues.join()).toMatch(/第 3 行/)
  expect(result.issues.join()).toContain('第 6 行')
  expect(result.issues.join()).toContain('第 7 行')
  expect(result.conflicts).toEqual([])
})

it('preserves unmatched and ambiguous cuts, refuses a missing identity, and does not substitute by row number', () => {
  const current = shots().map(s => ({ ...s, name: s.duration ? 'one.webm' : s.name }))
  const list = (rows: string) => readEditList('文件,入点,出点\n' + rows)
  expect(arrangeEditList(list('one.webm,0,2\none.webm,4,5'), current, []).shots).toEqual([current[1], current[0], current[2]])
  expect(() => arrangeEditList(list('one.webm,1,2'), current, [])).toThrow('时段区分')
  const [head, a, , c] = writeEditList(current).split('\r\n')
  const partial = arrangeEditList(readEditList([head, a, a, c].join('\n')), current, [])
  expect(partial.shots).toEqual(current)
  expect(partial.issues).toHaveLength(2)
  expect(() => arrangeEditList(readEditList([head, a].join('\n')), current.slice(1), [])).toThrow('已变化')
})

it('keeps intervening edits on reorder and separates a competing retime from local changes', () => {
  const base = shots()
  const current = [{ ...base[0], end: 6 }, ...base.slice(1)]
  const [head, a, b] = writeEditList(base).split('\r\n')
  const plan = (row: string) => arrangeEditList(readEditList([head, b, row].join('\n')), current, [], base)
  expect(plan(a).shots).toEqual([current[1], current[0], current[2]])
  const conflict = plan(a.replace(',4,5,', ',4,7,'))
  expect(conflict.conflicts).toEqual(['第 3 行'])
  expect(conflict.retained[1].end).toBe(6)
  expect(conflict.shots[1].end).toBe(7)
  expect(current[0].end).toBe(6)
})

it('merges a rate change with a different local trim and a local reorder, reporting a competing reorder', () => {
  const base = shots()
  const current = [base[1], { ...base[0], end: 6 }, base[2]]
  const csv = writeEditList(base).replace(',4,5,0.5,', ',4,5,1.5,')
  const [head, a, b, c] = csv.split('\r\n')
  const normal = arrangeEditList(readEditList(csv), current, [], base)
  expect(normal.conflicts).toEqual([])
  expect(normal.shots).toEqual([base[1], { ...current[1], rate: 1.5 }, base[2]])
  const conflict = arrangeEditList(readEditList([head, c, b, a].join('\n')), current, [], base)
  expect(conflict.conflicts).toEqual(['镜头顺序'])
  expect(conflict.retained).toEqual(normal.shots)
  expect(conflict.shots.map(s => s.id)).toEqual(base.map(s => s.id).reverse())
})

it('does not replace an unchanged clip or round its in point when reopened without an export history', () => {
  const shot = { ...shots()[0], name: '=1+1,镜头.webm', start: 0.01234 }
  const csv = writeEditList([shot])
  expect(csv).toContain('"\'=1+1,镜头.webm"')
  const rows = readEditList(csv)
  const result = arrangeEditList(rows, [shot], [])
  expect(result.shots[0]).toBe(shot)
  expect(result.conflicts).toEqual([])
  const local = { ...shot, muted: true }
  const different = arrangeEditList(rows, [local], [])
  expect(different.conflicts).toEqual(['第 2 行'])
  expect(different.retained).toEqual([local])
})
