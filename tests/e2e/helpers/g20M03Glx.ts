import { writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { createGlxBytes, createGlxModel } from '../../../src/core/drivers/GlxV2Driver'

/** A native, editable project for desktop tests that switch between file types. */
export async function writeGlxFixture(filename: string) {
  const title = basename(filename, '.glx')
  const model = createGlxModel({ title, entry: 'index.html', files: {
    'index.html': Buffer.from('<!doctype html><meta charset="utf-8"><h1>先预测，再观察</h1>'),
  } })
  await writeFile(filename, await createGlxBytes(model))
}
