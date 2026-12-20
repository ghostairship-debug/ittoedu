// @vitest-environment node
import { Document, Header, Packer, Paragraph } from 'docx'
import { strFromU8, strToU8 } from 'fflate'
import { expect, it } from 'vitest'
import { validateOfficeFileCandidate } from '../../src/main/workbench/office/officeFileCandidate'
import { descendants, NS, OfficePackage, textOf } from '../../src/main/workbench/office/officePackage'

async function letter() {
  const base = await Packer.toBuffer(new Document({ sections: [{
    headers: { default: new Header({ children: [new Paragraph('活动通知')] }) },
    children: [new Paragraph('上午场'), new Paragraph('办公室')],
  }] }))
  const pkg = new OfficePackage(base), main = pkg.main()
  const header = Object.keys(pkg.parts).find(part => /^word\/header\d+\.xml$/.test(part))!
  const edit = (part: string, text: string) => {
    descendants(pkg.xml(part), NS.word, 't')[0].textContent = text
    pkg.write(part)
  }
  return { base, pkg, main, header, edit }
}

it('uses actual changed parts when a returned file has no declared ranges and retains the frozen scope', async () => {
  const { base, pkg, main, header, edit } = await letter()
  const selection = { format: 'docx' as const, start: { paragraph: 0, offset: 0 }, end: { paragraph: 0, offset: 3 }, wholeParagraphs: [0] }
  const plan = { format: 'docx' as const }
  pkg.setBinary(header, strToU8(strFromU8(pkg.parts[header]).replace('xmlns:w=', 'xmlns:w2=').replaceAll('w:', 'w2:')))
  expect(validateOfficeFileCandidate(base, pkg.save(), plan).changedParts).toEqual([])
  edit(main, '下午场')
  const single = validateOfficeFileCandidate(base, pkg.save(), plan, selection)
  expect(single.changedParts).toEqual([main])
  expect(textOf(new OfficePackage(single.bytes).xml(main), NS.word)).toBe('下午场办公室')
  edit(header, '开放日')
  const both = pkg.save()
  expect(validateOfficeFileCandidate(base, both, plan).changedParts.sort()).toEqual([header, main].sort())
  expect(() => validateOfficeFileCandidate(base, both, plan, selection)).toThrow('所选段落之外')
  const onlyMain = { part: main, partVersion: new OfficePackage(base).partVersion(main) }
  expect(() => validateOfficeFileCandidate(base, both, { ...plan, changes: [onlyMain] })).toThrow('未声明的部件变化')
  expect(() => validateOfficeFileCandidate(base, single.bytes, { ...plan, changes: [] })).toThrow('未声明')
})

it('still validates relationships for a package without a declared plan', async () => {
  const { base, pkg, header } = await letter()
  const rels = 'word/_rels/document.xml.rels'
  descendants(pkg.xml(rels), NS.relationship, 'Relationship')
    .find(node => node.getAttribute('Type')?.endsWith('/header'))!.setAttribute('Target', header + '.missing')
  pkg.write(rels)
  expect(() => validateOfficeFileCandidate(base, pkg.save(), { format: 'docx' })).toThrow('缺少目标部件')
})
