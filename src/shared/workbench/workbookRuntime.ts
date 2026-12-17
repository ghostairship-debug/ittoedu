import type { ComponentInstance } from '../contracts/component-platform/project'

type Readings = { name: string; originalName?: string; cells: Record<string, unknown> }
type Trial = { input: string; minimum: number; maximum: number; original: number; columns: Record<string, string[]> }

/** Executed in the Web document itself. It receives only the declared, visible outputs. */
function openWorkbook(source: Readings | (Readings & Trial)) {
  return { sheet(name: string) {
    if (name !== source.name && name !== source.originalName) throw new Error('没有关联工作表 ' + name)
    const reader = {
      cell(ref: string) {
        const key = ref.toUpperCase().replaceAll('$', '')
        if (!Object.hasOwn(source.cells, key)) throw new Error('当前作品没有开放单元格 ' + key)
        return source.cells[key]
      },
    }
    if (!('input' in source)) return reader
    const { minimum, maximum, original, input } = source
    return { ...reader, minimum, maximum, original, input,
      trial(values: Record<string, number>) {
        const value = values[input]
        if (!Number.isInteger(value) || value < minimum || value > maximum || Object.keys(values).length !== 1)
          throw new RangeError(input + ' 需要 ' + minimum + ' 到 ' + maximum + ' 之间的整数')
        return Object.fromEntries(Object.entries(source.columns).map(([key, column]) => [key, column[value - minimum]]))
      },
    }
  } }
}

/** Retain the original program as written. Inject the same data only on the way
 * to a running document or a delivery copy. No archive paths or Office bytes. */
export function projectWorkbookRuntime(instance: ComponentInstance): ComponentInstance {
  const readings = instance.authoring?.workbookProgram?.values ?? instance.authoring?.workbookSnapshot
  if (!readings && !instance.authoring?.workbook && !instance.authoring?.officeView &&
    !instance.authoring?.designView && !instance.authoring?.programLink && !instance.authoring?.programOriginal) return instance
  const { workbook: _view, workbookProgram: _program, workbookSnapshot: _snapshot, officeView: _office, designView: _design,
    programLink: _source, programOriginal: _folder, ...authoring } = instance.authoring!
  const result = { ...instance, authoring }
  const data = instance.data
  if (!readings || !data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string') return result
  const values = JSON.parse(readings)
  if (values.error) {
    const message = String(values.error).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    result.data = { ...data, html: '<p role="alert">工作表联动需要修复。' + message + '</p>' }
    return result
  }
  const script = '<script>window.workbook=(' + openWorkbook.toString() + ')(' +
    JSON.stringify(values).replaceAll('<', '\\u003c') + ');</script>'
  const head = /<head(?:\s[^>]*)?>/i.exec(data.html) ?? /<html(?:\s[^>]*)?>/i.exec(data.html) ?? /<!doctype\s+[^>]+>/i.exec(data.html)
  const at = head ? head.index + head[0].length : 0
  result.data = { ...data, html: data.html.slice(0, at) + script + data.html.slice(at) }
  return result
}
