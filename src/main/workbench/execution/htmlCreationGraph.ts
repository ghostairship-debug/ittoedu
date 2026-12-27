import { Annotation, END, START, StateGraph } from './langGraphRuntime'

type Step = () => Promise<boolean>

export async function runHtmlCreationGraph(ports: {
  initialPreview?: boolean
  artwork?: Step
  write?: Step
  observe: (size: 'desktop' | 'mobile') => Promise<boolean>
  check?: Step
}, signal?: AbortSignal): Promise<void> {
  // Stop admitting work, but let the host settle any operation already in flight.
  const step = (work?: Step) => async () => {
    const ok = !signal?.aborted && (!work || await work())
    return { ok: ok && !signal?.aborted }
  }
  const graph = new StateGraph(Annotation.Root({ ok: Annotation<boolean>() }))
    .addNode('artwork', step(ports.artwork))
    .addNode('write', step(ports.write))
    .addNode('desktop', step(() => ports.observe('desktop')))
    .addNode('mobile', step(() => ports.observe('mobile')))
    .addNode('check', step(ports.check))
    .addEdge(START, 'artwork')
    .addConditionalEdges('artwork', ({ ok }) => ok ? 'write' : END)
    .addConditionalEdges('write', ({ ok }) => ok ? 'desktop' : END)
    .addEdge('desktop', ports.initialPreview ? 'check' : 'mobile')
    .addEdge('mobile', 'check')
    .addEdge('check', END)
    .compile({ checkpointer: false })
  await graph.invoke({ ok: true })
}
