import { expect } from '@playwright/test'
import { DOMParser } from '@xmldom/xmldom'
import { strFromU8 } from 'fflate'

const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
function canonical(node: any): unknown {
  if (node.nodeType === 3 || node.nodeType === 4) return /^\s*$/.test(node.nodeValue ?? '') ? null : [node.nodeType, node.nodeValue]
  if (node.nodeType !== 1) return null
  const attributes = Array.from(node.attributes as ArrayLike<any>).filter(attribute => attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/')
    .map(attribute => [attribute.namespaceURI ?? '', attribute.localName, attribute.value]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  return [node.namespaceURI, node.localName, attributes, Array.from(node.childNodes as ArrayLike<any>).map(canonical).filter(value => value !== null)]
}

/** These native acceptance fixtures use xl/calcChain.xml. Recalculation removes
 * that stale cache and its two declarations; every other relationship survives. */
export function expectXlsxPreservedParts(before: Record<string, Uint8Array>, after: Record<string, Uint8Array>, intendedParts: string[]) {
  const intended = new Set(intendedParts), chainRemoved = !!before['xl/calcChain.xml'] && !after['xl/calcChain.xml']
  const normalized = (bytes: Uint8Array, part: string, original: boolean) => {
    const xml = new DOMParser().parseFromString(strFromU8(bytes), 'application/xml'), root = xml.documentElement
    if (original && chainRemoved && part === '[Content_Types].xml') for (const node of Array.from(root.childNodes)) {
      if (node.nodeType === 1 && (node as Element).getAttribute('PartName') === '/xl/calcChain.xml') root.removeChild(node)
    }
    if (original && chainRemoved && part === 'xl/_rels/workbook.xml.rels') for (const node of Array.from(root.childNodes)) {
      if (node.nodeType === 1 && (node as Element).getAttribute('Type')?.endsWith('/calcChain') && (node as Element).getAttribute('Target') === 'calcChain.xml') root.removeChild(node)
    }
    if (part === 'xl/workbook.xml') for (const node of Array.from(xml.getElementsByTagNameNS(sheetNs, 'calcPr'))) {
      for (const name of ['calcMode', 'fullCalcOnLoad', 'forceFullCalc']) node.removeAttribute(name)
    }
    if (/^xl\/worksheets\/[^/]+\.xml$/.test(part)) for (const cell of Array.from(xml.getElementsByTagNameNS(sheetNs, 'c'))) {
      if (!Array.from(cell.childNodes).some(node => node.nodeType === 1 && (node as Element).namespaceURI === sheetNs && (node as Element).localName === 'f')) continue
      for (const node of Array.from(cell.childNodes)) if (node.nodeType === 1 && (node as Element).namespaceURI === sheetNs && (node as Element).localName === 'v') cell.removeChild(node)
      cell.removeAttribute('t')
    }
    return canonical(root)
  }
  for (const part of Object.keys(before)) {
    if (intended.has(part) || chainRemoved && part === 'xl/calcChain.xml') continue
    expect(after[part], `Preserved package part ${part}`).toBeDefined()
    if (['[Content_Types].xml', 'xl/_rels/workbook.xml.rels', 'xl/workbook.xml'].includes(part) || /^xl\/worksheets\/[^/]+\.xml$/.test(part)) {
      expect(normalized(after[part], part, false), `${part}: only calculation cache/flags may change`).toEqual(normalized(before[part], part, true))
    } else expect(after[part], part).toEqual(before[part])
  }
  for (const part of Object.keys(after)) expect(part in before || intended.has(part), `Unexpected new part ${part}`).toBe(true)
}
