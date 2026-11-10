import { createHash } from 'node:crypto';
let text = '';
for await (const chunk of process.stdin) text += chunk;
const input = JSON.parse(text);
if (!Array.isArray(input.values) || input.values.some(value => typeof value !== 'number' || !Number.isFinite(value))) {
  throw new Error('Expected finite numeric inputs');
}
process.stdout.write(JSON.stringify({
  sum: input.values.reduce((left, right) => left + right, 0),
  inputDigest: createHash('sha256').update(text).digest('hex'),
  pid: process.pid,
  implementation: 'actual-node-child-process',
}));
