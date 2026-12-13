// Each recipe starts from a fresh copy of the author's first.glx.
// "ground" is the author's existing replacement SVG from the archived final request.
exports['flint-frame'] = async ref => ({
  name: 'object.update', input: {
    target: await ref('点击提示'), properties: { frame: { y: 194, height: 24 }, appearance: { fontSize: 13 } },
  },
})

exports['flint-linked'] = async ref => ({
  name: 'batch', input: { operations: [
    { name: 'object.structure', input: { target: await ref('点击提示'), action: 'remove' } },
    { name: 'object.compose', input: { target: await ref('标题'), add: [
      { kind: 'text', relation: 'above', name: '点击提示', gap: 12, width: 700, height: 24,
        text: '点标题，开始观察  ·  CLICK TO REVEAL',
        appearance: { fontSize: 13, color: '#64766f', align: 'center', letterSpacing: 3 } },
    ] } },
    // compose inserts immediately after the title. Keep the original foreground below the cue.
    { name: 'object.structure', input: { target: await ref('前景装饰'), action: 'reorder', direction: 'backward' } },
  ] },
})

exports['bay-style'] = async ref => ({
  name: 'object.update', input: { target: await ref('标题'), properties: { style: { textIndent: '16px' } } },
})

exports['bay-linked'] = async (ref, ground) => ({
  name: 'batch', input: { operations: [
    { name: 'object.structure', input: { target: await ref('独立衬底 · 双翅暗纹'), action: 'remove' } },
    { name: 'object.compose', input: { target: await ref('标题'), style: { textIndent: '16px' }, add: [
      { kind: 'art', relation: 'behind', padding: 110, name: '独立衬底 · 双翅暗纹', html: ground },
    ] } },
  ] },
})
