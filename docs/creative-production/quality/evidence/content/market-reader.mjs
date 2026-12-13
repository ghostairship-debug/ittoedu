// One-off CSS experiment for the 2026-12-02 edition. No write to the release.
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const original = new URL('../../../editions/2026-12-02/离线预览/雨后周末市集·精修版.html', import.meta.url)
const dir = new URL('../../../../../output/q13/content/', import.meta.url)
const target = new URL('market-css.html', dir)
const old = await readFile(original, 'utf8')
const bodyStart = old.indexOf('.register{width:1328px;height:224px')
const focusStart = old.indexOf('@media(min-height:420px){', bodyStart)
const end = old.indexOf('\\u003c/style>', focusStart)
if (bodyStart < 0 || focusStart < 0 || end < 0) throw Error('未找到这版摊账的 CSS')

// The two supplied frames are 1328 × 224 (overview) and 1280 × 845 (focus).
const relative = (css, width) => css.replace(/(\d+)px/g, (_, px) => Number((100 * Number(px) / width).toFixed(4)) + 'vw')
const focus = old.slice(focusStart, end).replace('@media(min-height:420px)', '@media(max-aspect-ratio:2/1)')
const html = old.slice(0, bodyStart) + relative(old.slice(bodyStart, focusStart), 1328) +
  relative(focus, 1280) + old.slice(end)
await mkdir(dir, { recursive: true })
await writeFile(target, html, 'utf8')
console.log(fileURLToPath(target))

