import type { HtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { HtmlFrameSources } from '../../src/shared/html/htmlFrameAuthoring'

/** Historical input only. A current save writes the final content directly. */
export function legacyHtml(source: string, records: HtmlAuthoringRecords, sources?: HtmlFrameSources) {
  const data = JSON.stringify({ version: 1, records, sources }).replaceAll('<', '\\u003c')
  return source + '<script id="cw-html-authoring-records" type="application/json">' + data + '</script>' +
    '<script id="cw-html-authoring-consumer">window.oldSoftware=true</script>'
}
