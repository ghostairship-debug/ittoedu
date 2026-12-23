import { AsyncLocalStorage } from 'node:async_hooks'
import { Annotation, END, START, StateGraph } from '@langchain/langgraph'

/** RunStore owns durable state and receipts. The graph only routes control.
 * A ready workflow can run to completion without entering the model loop. */
export async function runAgentGraph(schedule: () => Promise<boolean>, turn: () => Promise<boolean>) {
  // The durable workflow has its own thread and handles its own interrupts.
  // Do not let LangGraph infer a nested checkpoint namespace from this router.
  const run = AsyncLocalStorage.snapshot()
  const graph = new StateGraph(Annotation.Root({ proceed: Annotation<boolean>() }))
    .addNode('schedule', async () => ({ proceed: await run(schedule) }))
    .addNode('turn', async () => ({ proceed: await run(turn) }))
    .addEdge(START, 'schedule')
    .addConditionalEdges('schedule', ({ proceed }) => proceed ? 'turn' : END)
    .addConditionalEdges('turn', ({ proceed }) => proceed ? 'schedule' : END)
    .compile({ checkpointer: false })
  // Respect the run's existing stop conditions, including user cancellation.
  await graph.invoke({ proceed: true }, { recursionLimit: Number.MAX_SAFE_INTEGER })
}
