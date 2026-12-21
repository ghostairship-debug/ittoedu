import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'

export const sceneTarget = (instanceId: string, stateId?: string | null) => ({
  kind: 'course-instance' as const, surfaceId: 'start', instanceId, ...(stateId !== undefined && { stateId }),
})

export function namedSelectionFiles() {
  const block = (id: string, x: number) => ({ id, pageId: 'start', path: id + '.html',
    frame: { x, y: 100, w: 220, h: 90, z: 1 } })
  const canvas = {
    blocks: [block('first', 100), block('second', 400), block('common', 700)], cameras: [],
    states: [
      { id: 'a', pageId: 'start', name: '命名态 A', initial: true, visibleBlockIds: ['first', 'common'] },
      { id: 'b', pageId: 'start', name: '命名态 B', visibleBlockIds: ['second', 'common'] },
    ],
  }
  return {
    'page.html': Buffer.from('<h1>问题</h1>'), 'first.html': Buffer.from('<p>命名态 A 正文</p>'),
    'second.html': Buffer.from('<p>命名态 B 正文</p>'), 'common.html': Buffer.from('<p>共用说明</p>'),
    '.guoling/canvas.json': Buffer.from(JSON.stringify(canvas)),
  }
}

export function createNamedSelectionFixture() {
  return createGlxModel({ title: '命名态选区', files: namedSelectionFiles() })
}
