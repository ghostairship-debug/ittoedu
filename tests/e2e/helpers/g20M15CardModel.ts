import { createServer } from 'node:http'
import { modelToolWireName } from '../../../src/main/workbench/providers/OpenAIChatProvider'

const SEMANTIC_TARGET = /当前默认语义目标 target="([^"]+)" 的内容与属性（数据）：\n([^\n]*)/
interface Message { role: string; content?: unknown; tool_call_id?: string }
interface Request { messages: Message[]; tools?: { function: { name: string } }[] }
export interface CardRequest { instruction: string; target?: string; targetContent?: string; documentId?: string; step: string; reply?: string; readText?: string }

const event = (delta: unknown, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: 'm15-cards', model: 'fixture-cards', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
const text = (content: unknown) => typeof content === 'string' ? content : JSON.stringify(content ?? '')
/** A user turn's words: a string, or the text of its content parts. */
const words = (content: unknown) => Array.isArray(content)
  ? content.map(part => part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : '').join(' ')
  : text(content)

/** Only the local model is simulated. The card, permissions, read and write use the desktop engine. */
export async function cardModelServer() {
  const requests: CardRequest[] = []
  const server = createServer((request, response) => { void (async () => {
    if (request.url === '/v1/models') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ data: [{ id: 'fixture-selection' }] })); return }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') throw new Error(`Unexpected fixture route ${request.method} ${request.url}`)
    let body = ''; for await (const chunk of request) body += chunk.toString()
    const data = JSON.parse(body) as Request
    // The host appends user-role context after the actual card request.
    const lastUser = data.messages.findLastIndex(message => message.role === 'user' && /^(?:改文字：|问我$)/.test(words(message.content).trim()))
    const instruction = words(data.messages[lastUser]?.content).trim()
    const context = data.messages.map(message => words(message.content).match(SEMANTIC_TARGET)).findLast(Boolean)
    const target = context?.[1], targetContent = context?.[2]
    // This turn's tool results, by the call ids this model gave them.
    const results = new Map<string, unknown>()
    for (const message of data.messages.slice(lastUser + 1)) {
      if (message.role === 'tool' && message.tool_call_id) results.set(message.tool_call_id.replace(/^.*:/, ''), JSON.parse(text(message.content)))
    }
    const tools = new Set(data.tools?.map(tool => tool.function.name) ?? [])
    const turn = `t${lastUser}`
    const call = (name: string, args: unknown, id: string, readText?: string) => {
      if (!tools.has(modelToolWireName(name))) throw new Error(`Missing tool ${name} among ${[...tools].join(', ')}`)
      requests.push({ instruction, target, targetContent, step: name, readText })
      response.write(event({ role: 'assistant', tool_calls: [{ index: 0, id: `${turn}:${id}`, type: 'function', function: { name: modelToolWireName(name), arguments: JSON.stringify(args) } }] }, 'tool_calls'))
    }
    const say = (content: string, documentId?: string) => { requests.push({ instruction, target, documentId, step: 'reply', reply: content }); response.write(event({ role: 'assistant', content }, 'stop')) }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const edit = instruction.match(/改文字：(.+)$/)?.[1]?.trim()
    const ask = instruction.includes('问我')
    const read = results.get('read') as { kind?: string; data?: { text?: string; truncated?: boolean } } | undefined
    const ordinary = tools.has(modelToolWireName('file.read'))
    if (!target || !instruction) throw new Error(`Missing actual card request: ${JSON.stringify(data.messages.map(message => [message.role, words(message.content).slice(0, 100)]))}`)
    else if (!edit && !ask) say('好的，我没有改动。')
    else if (ask && !results.has('ask')) call('ask_user', { question: '用哪一种说法？', options: [{ label: '说法甲' }, { label: '说法乙' }] }, 'ask')
    else if (!results.has('read')) call(ordinary ? 'file.read' : 'read', { target, limit: 100 }, 'read')
    else if (read?.kind !== 'read' || typeof read.data?.text !== 'string' || read.data.truncated) say(`读取选区失败：${JSON.stringify(read).slice(0, 180)}`)
    else if (!results.has('edit')) {
      const content = ask ? (JSON.stringify(results.get('ask')).includes('说法乙') ? '说法乙' : '说法甲') : edit
      if (ordinary) call('file.write', { target, mode: 'replace', content }, 'edit', read.data.text)
      else call('text.replace', { target, content }, 'edit', read.data.text)
    } else {
      const result = results.get('edit') as { kind?: string; result?: { status?: string; documentId?: string } } | undefined
      say(result?.kind === 'document-operation' && result.result?.status === 'applied' ? '已修改。' : `没有改成：${JSON.stringify(result).slice(0, 160)}`, result?.result?.documentId)
    }
    response.end('data: [DONE]\n\n')
  })().catch(error => {
    requests.push({ instruction: '', step: 'error', reply: String(error) })
    if (!response.headersSent) response.writeHead(500)
    response.end(String(error))
  }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    endpoint: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`,
    requests,
    async close() {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}
