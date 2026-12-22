// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { inlinePageImages } from '../../src/main/workbench/images/imageResultSources'

const resource = 'image-job@image_' + 'a'.repeat(64)
const htmlSource = 'cw-result:' + encodeURIComponent(resource)

it('embeds a generated image in HTML, CSS and script from one result read', async () => {
  const read = vi.fn(async () => ({ bytes: Uint8Array.of(1, 2, 3), mimeType: 'image/webp' }))
  const html = `<style>main{background:url("${htmlSource}")}</style><img src="${htmlSource}"><script>pic.src='${resource}'</script>`
  const url = 'data:image/webp;base64,AQID'
  expect(await inlinePageImages(html, read)).toBe(`<style>main{background:url(${url})}</style><img src="${url}"><script>pic.src='${url}'</script>`)
  expect(read).toHaveBeenCalledExactlyOnceWith(resource)
})

it('leaves labels, comments and ordinary image paths alone', async () => {
  const html = `<img src="photo.png" alt="${htmlSource}"><p>${htmlSource}</p><script>/* ${htmlSource} */</script>`
  const read = vi.fn(async () => null)
  expect(await inlinePageImages(html, read)).toBe(html)
  expect(read).not.toHaveBeenCalled()
})

it('reports unavailable or malformed image results before publication', async () => {
  const read = async () => null
  await expect(inlinePageImages(`<img src="${htmlSource}">`, read)).rejects.toThrow(resource)
  await expect(inlinePageImages('<script>pic.src="cw-result:%xx"</script>', read)).rejects.toThrow('htmlSource')
})
