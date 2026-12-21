// @vitest-environment node
import { expect, it } from 'vitest'
import { glxObservationFixture } from '../helpers/glxObservationFixture'
import { glxObservationTarget, observationSnapshotMatches } from '../../src/shared/workbench/viewObservation'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'

it('resolves the exact page, state and managed bytes of a frozen GLX block', async () => {
  const { snapshot } = glxObservationFixture('Layer', ['first', 'second'], data => {
    data.files['layer.html'] = '<button>Frozen layer</button><img src="image.png">'
    data.files['image.png'] = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])
    data.canvas.blocks.push({ id: 'layer', pageId: 'second', path: 'layer.html', shared: true,
      frame: { x: 10, y: 20, w: 120, h: 100, z: 1 } })
    data.canvas.states.push({ id: 'shown', name: 'Shown', pageId: 'second', initial: true, visibleBlockIds: ['layer'] })
  })
  const current = structuredClone(snapshot)
  current.model.resources.assets['layer.html'] = new TextEncoder().encode('<p>Edited layer</p>')
  const target = glxObservationTarget(snapshot, { path: 'layer.html' })!
  expect(target).toMatchObject({ projectId: 'project', revision: 0, locationId: 'second', stateId: 'shown' })
  const html = await renderGlxSource(modelToProjectData(snapshot.model), 'layer.html', {
    pageId: target.locationId, blockId: 'layer',
    async renderOffice() { throw new Error('Unexpected Office') }, mediaUrl() { throw new Error('Unexpected media') },
  })
  expect(html).toContain('Frozen layer')
  expect(html).toContain('data:image/png;base64,iVBORw0KGgo=')
  expect(html).not.toContain('Edited layer')
  expect(observationSnapshotMatches(snapshot, { ...target, stateId: 'unknown' }, target.projectId)).toBe(false)
  expect(observationSnapshotMatches(snapshot, { ...target, locationId: 'first' }, target.projectId)).toBe(false)
  expect(glxObservationTarget(snapshot, { path: 'missing.html' })).toBeUndefined()
})

it('requires a disambiguating page for a shared original instead of returning an unrelated whole-page view', () => {
  const { snapshot } = glxObservationFixture('Shared', ['first', 'second'], data => {
    data.files['layer.html'] = '<button>Common</button>'
    for (const { id: pageId } of data.deck.pages)
      data.canvas.blocks.push({ id: pageId + '-card', pageId, path: 'layer.html', shared: true,
        frame: { x: 10, y: 20, w: 120, h: 100, z: 1 } })
  })
  expect(glxObservationTarget(snapshot, { path: 'layer.html' })).toBeUndefined()
  expect(glxObservationTarget(snapshot, { pageId: 'second', path: 'layer.html' })?.locationId).toBe('second')
})
