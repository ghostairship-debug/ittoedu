import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { unzipSync } from 'fflate'
import { decodeGlxModel } from '../src/core/drivers/GlxV2Driver'
import { createGlxKey, openGlx, writeGlx } from '../src/core/glx/container'
import { modelToProjectData } from '../src/core/v2/glxDocumentModel'
import { serializeProjectDocuments } from '../src/core/v2/guolingProject'
import { AttachmentService } from '../src/main/workbench/attachments/AttachmentService'
import { blueDescent, byOrder, lab, movie, movieSource, originalLab, pages } from '../tests/fixtures/glx-v2/blueDescent'
import { assertReleaseArtifactBoundaryClean, scanReleaseArtifactBytes } from './releaseArtifactBoundary'

export async function createGlxFixture(filename: string) {
  const project = blueDescent().snapshot()
  const key = await createGlxKey()
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'glx-release-'))
  try {
    const clip = await AttachmentService.importSelectedMedia(movieSource, { directory, key })
    try {
      const files = { ...serializeProjectDocuments(project), ...project.files }
      const { storageRef, size, digest } = clip.ref
      await writeGlx(filename, key, [
        ...Object.entries(files).map(([id, value]) => ({ id, data: typeof value === 'string' ? Buffer.from(value) : value })),
        { id: storageRef, size, digest, previous: clip.previous },
      ], undefined, { revision: 0, media: { [movie]: clip.ref } })
    } finally { await clip.previous.close() }
  } finally { await fs.rm(directory, { recursive: true, force: true }) }
}

// Check the actual decoded sources. Scanning a sealed container as plain text
// would miss both a lost original and application data inside an intact file.
export async function verifyGlxFixture(filename: string, reordered: boolean) {
  const archive = await openGlx(filename)
  try {
    const model = await decodeGlxModel(archive)
    const actual = modelToProjectData(model)
    const expected = blueDescent().snapshot()
    const order = reordered ? byOrder : pages.map(page => page.id)
    assert.deepEqual(actual.deck.pages.map(page => page.id), order, '工程页序不符')
    assert.deepEqual(actual.deck.toc.flatMap(item => item.pageIds), order, '工程目录与页序不符')
    assert.equal(actual.manifest.entry, expected.manifest.entry)
    assert.deepEqual(actual.canvas.blocks, expected.canvas.blocks)
    assert.equal(actual.files[lab], originalLab)
    const ref = model.resources.glx.media[movie]
    assert(ref && ref.mime === 'video/mp4', '工程内缺少科考视频')
    const clip = await archive.readEntry(ref.storageRef)
    assert(Buffer.from(clip).equals(await fs.readFile(movieSource)), '工程内科考视频与原件不一致')
    const assets = model.resources.assets
    for (const [name, value] of Object.entries(expected.files)) {
      const bytes = assets[name]
      assert(bytes && Buffer.from(value).equals(bytes), '原件缺失或被改写：' + name)
    }
    const entries = { ...assets, '.guoling/manifest.json': Buffer.from(model.source), [movie]: clip }
    for (const [entry, bytes] of Object.entries(entries)) {
      const findings = scanReleaseArtifactBytes(bytes, { artifact: filename, entry })
      assertReleaseArtifactBoundaryClean(findings, filename)
    }
    return { pages: order.length, entries: Object.keys(entries).length, videoBytes: clip.byteLength }
  } finally { await archive.close() }
}

export function glxOutputPaths(directory: string) {
  return {
    project: path.join(directory, '深蓝之下.glx'),
    original: path.join(directory, '水压实验.html'),
    html: path.join(directory, '深蓝之下.html'),
    zip: path.join(directory, '深蓝之下.zip'),
  }
}

export type GlxOutputPaths = ReturnType<typeof glxOutputPaths>

export async function verifyGlxOutputs(files: GlxOutputPaths) {
  assert.equal(await fs.readFile(files.original, 'utf8'), originalLab, '提取结果未保留互动原件')
  const archive = unzipSync(await fs.readFile(files.zip))
  const videoName = Object.keys(archive).find(name => /^media-[\w-]+\/\d+\.mp4$/.test(name))
  assert(videoName && archive['index.html'] && Object.keys(archive).length === 2, '网页包应仅含读者网页与一份配套视频')
  const clip = await fs.readFile(movieSource)
  assert(clip.equals(archive[videoName]), '网页包中的视频不完整')
  const packagedHtml = new TextDecoder().decode(archive['index.html'])
  assert(packagedHtml.includes(videoName), '网页包未引用包内视频')
  const html = await fs.readFile(files.html, 'utf8')
  const sidecar = html.match(/media-[\w-]+\/\d+\.mp4/)?.[0]
  assert(sidecar, '离线网页未使用相对路径引用配套视频')
  assert(clip.equals(await fs.readFile(path.join(path.dirname(files.html), sidecar))), '配套视频不完整')
  return { archive, sidecar, html, packagedHtml }
}
