'use strict'
const path = require('node:path')
const assert = require('node:assert/strict')
const id = process.env.GLX_COMPARISON_CASE || 'shadow'
const titles = {
  shadow: ['纸影运景', '纸影夜航'],
  counter: ['巡演点名', '随车点名'],
  continuity: ['雨林声谱', '林间合奏'],
}
assert(Object.hasOwn(titles, id), 'unknown-benchmark')
const root = id === 'shadow' ? __dirname : path.join(__dirname, id)
const target = name => path.join(/^(?:seed|brief)(?:\/|$)/.test(name) ? root : __dirname, name)
const verify = spec => assert((spec.case || 'shadow') === id, 'case-mismatch')
module.exports = { id, root, target, verify, titles: titles[id] }
