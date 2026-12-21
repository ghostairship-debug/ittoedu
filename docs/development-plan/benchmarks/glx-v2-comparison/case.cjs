'use strict'
const path = require('node:path')
const assert = require('node:assert/strict')
const id = process.env.GLX_COMPARISON_CASE || 'shadow'
assert(['shadow', 'counter'].includes(id), 'unknown-benchmark')
const root = id === 'counter' ? path.join(__dirname, id) : __dirname
const target = name => path.join(/^(?:seed|brief)(?:\/|$)/.test(name) ? root : __dirname, name)
const verify = spec => assert((spec.case || 'shadow') === id, 'case-mismatch')
module.exports = { id, root, target, verify }
