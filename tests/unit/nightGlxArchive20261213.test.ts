// @vitest-environment node
import { strFromU8, strToU8, unzipSync } from 'fflate'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProjectV10Archive, openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'

function compressionByPath(archive: Uint8Array) {
  const methods = new Map<string, number>()
  const files = unzipSync(archive, { filter(file) {
    methods.set(file.name, file.compression)
    return file.name === 'resource-index.json'
  } })
  const { paths } = JSON.parse(strFromU8(files['resource-index.json']))
  return { paths, method: (path: string) => methods.get(`resources/sha256/${paths[path]}`) }
}

it('stores incompressible media once and reopens it intact even with embedded ZIP signatures', () => {
  const project = createBlankCourseProjectV10('媒体与组件')
  project.assets.video = { id: 'video', path: 'assets/片段.bin', mimeType: 'video/mp4' }
  // Deterministic high-entropy payload, including signatures that would end
  // a size-less ZIP stream in the middle of a recording.
  let state = 42
  const video = Uint8Array.from({ length: 320 * 1024 }, () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return state & 255
  })
  video.set([0x50, 0x4b, 7, 8, 0x50, 0x4b, 1, 2, 0x50, 0x4b, 3, 4], 4000)
  const audio = video.slice()
  audio[0] ^= 1
  const resources = { assets: { video }, components: { lesson: {
    'copy.bin': video.slice(), 'music.M4A': audio, 'main.js': strToU8('export default 1'),
  } } }
  const archive = createCourseProjectV10Archive({ project, resources })
  const { method, paths } = compressionByPath(archive)
  expect(method('assets/片段.bin')).toBe(0)
  expect(method('components/lesson/music.M4A')).toBe(0)
  expect(method('components/lesson/main.js')).toBe(8)
  expect(paths['components/lesson/copy.bin']).toBe(paths['assets/片段.bin'])
  const reopened = openCourseProjectV10Archive(archive)
  expect(reopened.project.assets.video.path).toBe('assets/片段.bin')
  expect(Buffer.from(reopened.resources.assets.video).equals(video)).toBe(true)
  const lesson = reopened.resources.components.lesson
  expect(Buffer.from(lesson['music.M4A']).equals(audio)).toBe(true)
  reopened.resources.assets.video[0] ^= 1
  expect(Buffer.from(lesson['copy.bin']).equals(video)).toBe(true)
})

it('continues compressing silent audio and ordinary text resources', () => {
  const project = createBlankCourseProjectV10('轻量素材')
  const silent = new Uint8Array(512 * 1024)
  const script = strToU8('const item = "课件";\n'.repeat(20_000))
  const resources = { assets: {}, components: { lesson: { 'silent.mp3': silent, 'main.js': script } } }
  const archive = createCourseProjectV10Archive({ project, resources })
  const { method } = compressionByPath(archive)
  expect(method('components/lesson/silent.mp3')).toBe(8)
  expect(method('components/lesson/main.js')).toBe(8)
  const lesson = openCourseProjectV10Archive(archive).resources.components.lesson
  expect(Buffer.from(lesson['silent.mp3']).equals(silent)).toBe(true)
  expect(Buffer.from(lesson['main.js']).equals(script)).toBe(true)
})
