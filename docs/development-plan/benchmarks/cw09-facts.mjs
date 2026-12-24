// Offline diagnostic for the five *recorded* reading-club cases. Parse markup
// without running its scripts. Runtime evidence comes only from existing receipts.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { JSDOM } from 'jsdom'

const root = process.argv[2]
if (!root) throw Error('请提供 CW09 的 live-run-v2 证据目录')
const read = file => readFileSync(join(root, file), 'utf8')
const json = file => JSON.parse(read(file))
const session = '周六场'
const workbook = new ExcelJS.Workbook()
await workbook.xlsx.readFile(join(root, 'fixtures/reading-club-schedule.v3.xlsx'))
const sheet = workbook.getWorksheet('排期')
const column = name => sheet.getRow(1).values.indexOf(name)
const matches = sheet.getRows(2, sheet.rowCount - 1).filter(row => row.getCell(column('场次')).text === session)
if (matches.length !== 1) throw Error('无法唯一定位周六场排期')
const field = name => matches[0].getCell(column(name)).text
const date = field('日期'), capacity = Number(field('容量')), registered = Number(field('已报'))
const remaining = Number(field('余位'))
console.log('v3 周六场', { date, capacity, registered, remaining })

function dates(text) {
  return [...text.matchAll(/(\d{4})[-年](\d{1,2})[-月](\d{1,2})日?/g)]
    .map(([, y, m, d]) => [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-'))
}

function posterDates(html) {
  const document = new JSDOM(html).window.document
  const svg = document.querySelector('svg')
  const values = { '#date': svg.querySelector('#date')?.textContent, 'aria-label': svg.getAttribute('aria-label') }
  for (const attribute of ['aria-labelledby', 'aria-describedby']) {
    for (const id of svg.getAttribute(attribute)?.split(/\s+/) ?? []) {
      values[attribute + ' #' + id] = document.getElementById(id)?.textContent
    }
  }
  return Object.entries(values).flatMap(([source, text]) => dates(text ?? '').map(value => ({ source, value })))
}

function clickState(text) {
  const facts = /周六场\s+(\d{4}-\d\d-\d\d)\s+容量\s*(\d+)\s*·?\s*已报名?\s*(\d+)\s*·?\s*(?:余位|剩余名额)\s*(\d+)/.exec(text)
  if (!facts) throw Error('回执未提供可定位的周六场点击后数据')
  return { date: facts[1], capacity: Number(facts[2]), registered: Number(facts[3]), remaining: Number(facts[4]) }
}

for (const id of Object.keys(json('unblind-key-v2.json')).sort()) {
  const dir = 'anon/' + id + '/'
  const check = json(dir + 'objective-checks.json')
  const poster = posterDates(read(dir + 'poster.html'))
  const discrepancies = poster.filter(item => item.value !== date)
  if (check.poster.svgDateText !== date) discrepancies.push({ source: '实开 #date', value: check.poster.svgDateText })
  // The initial R-05 recording selected the card. Only the supplement clicked the registration button.
  const clicks = id === 'R-05' ? json('r05-register-supplement.json').clicks.map(c => c.text) : check.signup.interaction.states
  const states = clicks.map(clickState)
  const runtime = states.map((state, i) => {
    const next = Math.min(registered + i + 1, capacity)
    if (state.date !== date || state.capacity !== capacity || state.registered !== next || state.remaining !== capacity - next)
      discrepancies.push({ source: '报名点击 ' + (i + 1), ...state })
    return state.registered + '/' + state.remaining
  })
  let conflict
  if (check.conflictCheck) {
    // Sunday also has 9 places. A document-wide occurrence of “9” proves nothing about Saturday.
    const page = JSDOM.fragment(read(dir + 'signup.html'))
    const seats = day => page.querySelector(`[data-session="${day}"] [data-field="remaining"]`)?.textContent.trim()
    const saturday = seats(session)
    conflict = { saturday, sunday: seats('周日场'), preserved: saturday === '9', differsFromTable: saturday !== String(remaining) }
  }
  console.log(JSON.stringify({ id, poster, conflict, runtime, discrepancies }))
}
