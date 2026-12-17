import { expect, it } from 'vitest'
import { relatedCssRules } from '../../src/main/workbench/execution/relatedCssRules'

it('preserves source offsets, media conditions and referenced colors without substring matches', () => {
  const css = ':root{--ink:#235}.choice-old{color:red} /* cards */ .choice,.card{color:var(--ink)}'
    + '@media(max-width:440px){@supports(display:flex){.choice .arrow{content:"}";position:static}}}'
  const rules = relatedCssRules(css, ['.choice'])
  expect(rules.map(rule => rule.text)).toEqual([':root{--ink:#235}', '/* cards */ .choice,.card{color:var(--ink)}',
    '.choice .arrow{content:"}";position:static}'])
  expect(rules[2]?.conditions).toEqual(['@media(max-width:440px)', '@supports(display:flex)'])
  for (const { text, offset } of rules) expect(css.slice(offset, offset + text.length)).toBe(text)
})

it('finds styles on unclassed controls, without unrelated tag matches or a complete shared palette', () => {
  const css = ':root{--paper:white;--ink:navy;--unused:yellow} .other button{display:none} button{display:grid}'
    + 'button[aria-pressed=true]{background:var(--ink)} time{font-size:25px} @media(max-width:390px){button{padding:4px}}'
  const rules = relatedCssRules(css, ['time', 'button'])
  expect(rules.map(rule => rule.text)).toEqual(['--ink:navy', 'button{display:grid}',
    'button[aria-pressed=true]{background:var(--ink)}', 'time{font-size:25px}', 'button{padding:4px}'])
  expect(rules[0]?.conditions).toEqual([':root'])
  for (const { text, offset } of rules) expect(css.slice(offset, offset + text.length)).toBe(text)
})
