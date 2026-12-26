import { Worker } from 'node:worker_threads'

const DEFAULT_TIMEOUT_MS = 15000

function codedError(code, message) {
  return Object.assign(new Error(message), { code })
}

/**
 * HTTP-facing wrapper around createAgentSessionGraph.
 *
 * The graph walk is synchronous and can touch multi-GB SQLite databases and
 * thousands of session files. It must never run on the standalone server's
 * event loop: while it ran there, every other request (including page chunks)
 * queued behind it and the console stayed on “正在加载页面…”. A single worker
 * owns the graph so its snapshot caches survive between polls.
 */
export function createAgentSessionGraphRemote(options, { timeoutMs = DEFAULT_TIMEOUT_MS, clients = () => [] } = {}) {
  let worker = null
  let nextId = 1
  let closed = false
  let inflightId = null
  const queue = []
  const pending = new Map()
  const byKey = new Map()

  function failAll(error) {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    pending.clear()
    byKey.clear()
    queue.length = 0
    inflightId = null
  }

  function retire(message) {
    const current = worker
    worker = null
    failAll(codedError('AGENT_GRAPH_UNAVAILABLE', message))
    if (current) void current.terminate().catch(() => {})
  }

  function pump() {
    if (inflightId !== null) return
    while (queue.length > 0) {
      const id = queue.shift()
      const entry = pending.get(id)
      if (!entry) continue
      inflightId = id
      try {
        worker.postMessage({ id, kind: entry.kind, query: entry.query, clients: entry.clients })
      } catch (error) {
        pending.delete(id)
        byKey.delete(entry.key)
        clearTimeout(entry.timer)
        inflightId = null
        entry.reject(codedError('AGENT_GRAPH_UNAVAILABLE', `Agent graph worker failed: ${error?.message ?? error}`))
        continue
      }
      return
    }
  }

  function ensureWorker() {
    if (worker) return worker
    const next = new Worker(new URL('./worker.mjs', import.meta.url), {
      name: 'ofm-agent-sessions',
      workerData: {
        options: {
          ...options,
          ...(Array.isArray(options.clients) ? { clients: [...options.clients] } : {}),
        },
      },
    })
    next.unref()
    next.on('message', message => {
      if (next !== worker || !message || typeof message !== 'object') return
      const entry = pending.get(message.id)
      if (!entry) return
      pending.delete(message.id)
      byKey.delete(entry.key)
      clearTimeout(entry.timer)
      if (inflightId === message.id) inflightId = null
      if (message.ok) entry.resolve(message.value)
      else entry.reject(codedError('AGENT_GRAPH_FAILED', message.error || 'Agent graph scan failed'))
      if (worker === next) pump()
    })
    next.on('error', error => {
      if (next === worker) retire(`Agent graph worker failed: ${error?.message ?? error}`)
    })
    next.on('exit', code => {
      if (next === worker) retire(`Agent graph worker exited (${code})`)
    })
    worker = next
    return next
  }

  function request(kind, query) {
    if (closed) return Promise.reject(codedError('AGENT_GRAPH_CLOSED', 'Agent graph service is closed'))
    const key = `${kind}:${JSON.stringify(query ?? {})}`
    const duplicateId = byKey.get(key)
    if (duplicateId !== undefined) return pending.get(duplicateId).promise

    const target = ensureWorker()
    const id = nextId++
    let settle
    const promise = new Promise((resolve, reject) => {
      settle = { resolve, reject }
    })
    // Attach a no-op handler: the request is rejected by timeout before its
    // caller may have started awaiting the returned promise.
    promise.catch(() => {})
    const entry = {
      id, key, kind, query: query ?? {}, promise,
      resolve: settle.resolve,
      reject: settle.reject,
      timer: null,
      clients: [],
    }
    entry.timer = setTimeout(() => {
      if (pending.get(id) !== entry) return
      pending.delete(id)
      byKey.delete(key)
      if (inflightId === id) inflightId = null
      entry.reject(codedError('AGENT_GRAPH_TIMEOUT', 'Agent graph scan timed out'))
      if (worker) pump()
    }, timeoutMs)
    pending.set(id, entry)
    byKey.set(key, id)

    // `workbench.clients()` changes as the user configures clients; snapshot it
    // on the main thread for this request and let the worker merge it in.
    const runtimeClients = Array.isArray(options.clients) ? [...options.clients] : []
    try {
      const rows = clients()
      if (Array.isArray(rows)) runtimeClients.push(...rows)
    } catch { /* workbench is optional */ }
    entry.clients = runtimeClients

    queue.push(id)
    if (target) pump()
    return promise
  }

  return {
    summary(query) { return request('summary', query) },
    graph(query) { return request('graph', query) },
    dispose() {
      closed = true
      const current = worker
      worker = null
      failAll(codedError('AGENT_GRAPH_CLOSED', 'Agent graph service is closed'))
      if (current) void current.terminate().catch(() => {})
    },
  }
}
