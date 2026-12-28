// A ?raw import reads a snapshot in a script data block. Editors must only
// decode entities for this reader: ordinary text/csv scripts contain literal &.
export function dataModule(id: string, crlf: boolean) {
  const code = 'export default document.getElementById("' + id + '").textContent'
    + '.replaceAll("&#13;","\\r").replaceAll("&lt;","<").replaceAll("&amp;","&")'
    + (crlf ? '.replaceAll("\\n","\\r\\n")' : '')
  return 'data:text/javascript;base64,' + btoa(code)
}

export function rawTextImport(id: string | undefined, maps: readonly string[], plain = false) {
  if (!id || !(plain ? /^txt-data-\d+$/ : /^csv-data-\d+$/).test(id)) return
  const suffix = plain ? '.txt?raw' : '.csv?raw'
  for (const map of maps) {
    if (!map.toLowerCase().includes(suffix)) continue
    try {
      const imports = JSON.parse(map).imports
      for (const [key, url] of Object.entries(imports)) {
        if (!key.startsWith('./') || !key.toLowerCase().endsWith(suffix)) continue
        const crlf = url === dataModule(id, true)
        if (crlf || url === dataModule(id, false)) return { name: decodeURIComponent(key.slice(2, -4)), crlf }
      }
    } catch { /* A broken or unrelated import map leaves a literal data block. */ }
  }
}
