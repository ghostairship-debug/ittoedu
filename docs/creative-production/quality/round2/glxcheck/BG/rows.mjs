// node docs/creative-production/quality/round2/glxcheck/BG/rows.mjs
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'
const revised = process.argv[2] === 'RBG'
const zip = unzipSync(await readFile(new URL(revised ? '../RBG/original.glx' : './original.glx', import.meta.url)))
const { rootIds, instances } = JSON.parse(Buffer.from(zip['project.json']).toString())
const slide = instances[rootIds[2]]
const group = instances[slide.childIds[0]]
const row = group.childIds.map(id => instances[id]).find(item => item.childIds?.length === 24)
// 本稿三个层级的 frame 只有平移。直接按版面 x 从左到右核对，避免把源码中 RTL 的排列顺序当成格号。
const cells = row.childIds.map(id => {
  const item = instances[id]
  const [number, symbol, text] = item.childIds.map(id => instances[id].name).filter(Boolean)
  const left = group.frame.transform[4] + row.frame.transform[4] + item.frame.transform[4]
  const top = group.frame.transform[5] + row.frame.transform[5] + item.frame.transform[5]
  const right = left + item.frame.width
  const expected = '叶月叶星花'[(Number(number) - 1) % 5]
  return { number, symbol, text, expected, match: text === expected, left, right, ...(revised ? { top } : {}),
    visible: left < slide.container.designSize.width && right > 0 }
}).sort((a, b) => (a.top ?? 0) - (b.top ?? 0) || a.left - b.left)
console.log(JSON.stringify(cells, null, 2))
