// @vitest-environment node
import { expect, it } from 'vitest'
import type { ModelJsonObject, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { OpenAISearchProvider } from '../../src/main/workbench/network/OpenAISearchProvider'
import { serializeChatGPTResponsesRequest } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'

const cases: ModelJsonObject[] = [
  { reasoningEffort: 'high' },
  { reasoningEffort: 'xhigh' },
  { reasoning_effort: 'high' },
  { reasoning: { effort: 'xhigh', summary: 'auto' } },
]

it.each(cases)('uses low effort only for the search request with %j', async parameters => {
  const selected: ModelSelection = {
    connection: {
      id: 'oauth', revision: 1, provider: 'openai', protocol: 'chatgpt-responses',
      baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'account',
      auth: { kind: 'oauth', credentialRef: 'fixture' }, billing: { kind: 'subscription' },
      capabilities: { stream: 'supported', tools: 'supported', vision: 'unknown', reasoning: 'supported' },
    },
    model: 'gpt-6.1-sol', parameters: { ...parameters, service_tier: 'default' },
  }
  const original = structuredClone(selected)
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    requests.push(request)
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: 'r',
      finishReason: 'stop', toolCalls: [], assistant: { role: 'assistant', content: 'summary' },
      nativeResponse: { output: [{ type: 'web_search_call', status: 'completed' }] } }
  } }
  const search = new OpenAISearchProvider({ selection: () => selected, provider })
  await search.search({ query: 'query', limit: 1, signal: new AbortController().signal })
  expect(selected).toEqual(original)
  const [request] = requests
  expect(request.selection.parameters?.reasoningEffort).toBe('low')
  expect(request.selection.connection).toEqual(original.connection)
  expect(request.messages[0].content).toBe('Search the web for the user query. Return concise factual bullet points with URL citations only. Keep it brief and perform no other action.')
  const wire = JSON.parse(serializeChatGPTResponsesRequest(request))
  expect(wire).toMatchObject({ model: selected.model, service_tier: 'default', reasoning: { effort: 'low' } })
  if (parameters.reasoning) expect(wire.reasoning.summary).toBe('auto')
  expect(wire).not.toHaveProperty('reasoningEffort')
  expect(wire).not.toHaveProperty('reasoning_effort')
})
