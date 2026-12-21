// A mention of an editing API in an author's program is not a replay script.
// Recognize the entire generated wrapper, including its rule setter and tail.
export const legacyConsumerId = /^cw-html-(?:authoring-consumer|frame-bootstrap)$/
export const legacyRuleScript = /^\s*\(\(\)=>\{const rules=[\s\S]*?if\(window\.(\w+)\)\{window\.\1\.setRules\(rules\);return\}[\s\S]*?\(\[document\.documentElement\],rules\)\.applyAll\(\)\}\)\(\);\s*$/
