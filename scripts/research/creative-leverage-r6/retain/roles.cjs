// Derive both roles independently in each specimen from its click -> reveal relation.
exports.roles = function roles({instances}) {
  const rows = Object.values(instances)
  const pairs = rows.filter(n => n.definitionId === 'guoling.interactions')
    .flatMap(n => n.data.rules.filter(rule => rule.enabled && rule.trigger.type === 'node.click'))
    .flatMap(rule => rule.actions.filter(s => s.action.type === 'node.enter')
      .map(s => ({rule,anchor:instances[rule.trigger.nodeId],target:instances[s.action.nodeId]})))
    .filter(p => p.anchor.definitionId === 'guoling.text' && p.target.definitionId === 'guoling.text')
  if (pairs.length !== 1) throw Error('需要明确选定点击与揭示对象')
  const pair = pairs[0]
  const followers = rows.filter(n => n.frameLink?.anchorId === pair.anchor.id)
  const shape = followers.find(n => n.definitionId === 'guoling.shape' && n.frameLink.relation === 'behind')
  const cue = followers.find(n => n.definitionId === 'guoling.text' && n.frameLink.relation === 'above')
  return { ...pair, shape, cue, followers }
}
