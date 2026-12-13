function stage(path) {
  return along(path, { brush: 'lamp', step: 44, size: [.72, 1.22],
    at: { 5: { use: 'dark' }, 13: { turn: 12 } } })
}

function drift(path) {
  return along(path, { brush: 'limb', step: 18, size: [1.15, .27],
    at: { 4: null, 11: { k: 1.4, turn: -9 } } })
}
