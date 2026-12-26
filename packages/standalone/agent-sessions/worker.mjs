import { parentPort, workerData } from 'node:worker_threads'
import { createAgentSessionGraph } from './index.mjs'

// Scanning agent session stores reads large SQLite databases and JSONL trees.
// Keep that work off the standalone HTTP event loop so a slow adapter can never
// freeze the console (page chunks, summary, assets) behind it.
const options = workerData.options
const graph = createAgentSessionGraph(options)

parentPort.on('message', message => {
  if (!message || typeof message !== 'object') return
  const { id, kind, query, clients } = message
  if (Array.isArray(clients)) options.clients = clients
  try {
    const value = kind === 'summary' ? graph.summary(query ?? {}) : graph.graph(query ?? {})
    parentPort.postMessage({ id, ok: true, value })
  } catch (error) {
    parentPort.postMessage({ id, ok: false, error: String(error?.message ?? error) })
  }
})
