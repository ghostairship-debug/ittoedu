// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { PptxFilePreview } from '../../src/renderer/documentFiles/office/PptxFilePreview'

it('describes returning from editor playback while retaining the standalone read-only preview guidance', () => {
  const playback = renderToStaticMarkup(<PptxFilePreview bytes={new Uint8Array()} name="课堂.pptx" editorPlayback startPlaying />)
  expect(playback).toContain('原演示文稿 · 播放')
  expect(playback).toContain('点击“返回编辑”可继续修改当前演示文稿。')
  expect(playback).not.toContain('修改内容请导入为果铃作品')
  const preview = renderToStaticMarkup(<PptxFilePreview bytes={new Uint8Array()} name="课堂.pptx" />)
  expect(preview).toContain('原演示文稿 · 只读')
  expect(preview).toContain('修改内容请导入为果铃作品，或用系统应用编辑原件。')
  expect(preview).not.toContain('点击“返回编辑”')
})
