import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'

const pages = ['01-opening', '02-orbit', '03-first', '05-prints', '06-match', '07-return', '08-credits']
const file = name => fileURLToPath(new URL(name, import.meta.url))
const output = resolve(process.argv[2] || import.meta.dirname)
await mkdir(output, { recursive: true })
const css = await readFile(file('editorial.css'), 'utf8')
const script = await readFile(file('editorial.js'), 'utf8')
for (const page of pages) {
  const source = await readFile(file(page + '.source'), 'utf8')
  const html = source.replace('/* editorial style */', () => css.trim()).replace('/* editorial runtime */', () => script.trim())
  await writeFile(join(output, page + '.html'), html)
}
