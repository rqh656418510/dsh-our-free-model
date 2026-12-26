import fs from 'node:fs'
import path from 'node:path'
import {
  ACTIVE_WINDOW_MS, MAX_NAME, MAX_PREVIEW, MAX_PROMPT, MAX_TOOLS,
  addTokens, cleanMarkdown, closeQuietly, contentText, firstMeaningfulLine, isRecord, normalizeAgentNode,
  openSqlite, parseTime, safeAll, sanitizeText, toolHint,
} from '../shared.mjs'

function textValue(value) {
  if (typeof value === 'string') return value
  if (Buffer.isBuffer(value)) return value.toString('utf8')
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8')
  return ''
}

function parseValue(value) {
  const text = textValue(value)
  if (!text.trim()) return null
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function browserStateBases(home, env = {}) {
  const bases = []
  if (env.APPDATA) bases.push(env.APPDATA)
  bases.push(path.join(home, 'AppData', 'Roaming'))
  bases.push(path.join(home, '.config'))
  bases.push(path.join(home, 'Library', 'Application Support'))
  return [...new Set(bases)]
}

function stateDbCandidates(home, env, folders) {
  const bases = browserStateBases(home, env)
  const files = []
  for (const base of bases) {
    for (const folder of folders) {
      files.push(path.join(base, folder, 'User', 'globalStorage', 'state.vscdb'))
      files.push(path.join(base, folder.lowercase?.() ?? folder, 'User', 'globalStorage', 'state.vscdb'))
    }
  }
  return [...new Set(files)]
}

const ITEM_KEY_PREFIXES = ['chat.chatMode.session.', 'icubeAiChat/', 'aicoding-chat-']
// `state.vscdb` rows are keyed by the autoindex on `key`. A LIKE with a leading
// wildcard (or a binary-collation LIKE) cannot use that index, so on a multi-GB
// Cursor DB each prefix lookup became a full-table scan on the HTTP event loop.
// Bound the same prefixes with an indexed binary range instead.
function prefixBounds(prefix) {
  const last = prefix.charCodeAt(prefix.length - 1)
  return [prefix, prefix.slice(0, -1) + String.fromCharCode(last + 1)]
}

const MAX_ITEM_ROWS = 120
const MAX_ITEM_FALLBACK_BYTES = 64 * 1024 * 1024

function itemRows(db, fileSize) {
  const rows = []
  const keys = new Set()
  const add = row => {
    if (rows.length >= MAX_ITEM_ROWS || keys.has(row.key)) return
    keys.add(row.key)
    rows.push(row)
  }
  for (const prefix of ITEM_KEY_PREFIXES) {
    const [from, to] = prefixBounds(prefix)
    for (const row of safeAll(db, 'SELECT key, value FROM ItemTable WHERE key >= ? AND key < ? ORDER BY key LIMIT ?', from, to, MAX_ITEM_ROWS - rows.length)) add(row)
    if (rows.length >= MAX_ITEM_ROWS) break
  }
  // Some VS Code forks keep chat data under arbitrary key names. Only pay for
  // that substring scan while the database is small enough to bound the work.
  if (rows.length < MAX_ITEM_ROWS && fileSize <= MAX_ITEM_FALLBACK_BYTES) {
    for (const row of safeAll(db, "SELECT key, value FROM ItemTable WHERE key LIKE '%chatSession%' OR key LIKE '%composerData%' ORDER BY key LIMIT ?", MAX_ITEM_ROWS)) add(row)
  }
  return rows
}

function normalizeEntry(entry, index, { id, agentName, foundAt, now, projectKey }) {
  if (!isRecord(entry)) return null
  const sessionId = String(entry.sessionId ?? entry.session_id ?? entry.id ?? entry.composerId ?? entry.key ?? `${id}-${index}`)
  const rawMessages = Array.isArray(entry.messages) ? entry.messages : Array.isArray(entry.conversation) ? entry.conversation : Array.isArray(entry.bubbles) ? entry.bubbles : []
  const messages = rawMessages.length > 80 ? [...rawMessages.slice(0, 20), ...rawMessages.slice(-60)] : rawMessages
  let prompt = String(entry.prompt ?? entry.title ?? entry.name ?? '').trim()
  let preview = String(entry.preview ?? entry.summary ?? '').trim()
  let model = String(entry.modelId ?? entry.model_id ?? entry.model ?? entry.modelConfig?.modelName ?? '').trim()
  let tokens = addTokens(null, entry.tokens ?? entry.usage)
  let lastRole = ''
  let firstAt = parseTime(entry.createdAt ?? entry.created_at)
  let lastAt = parseTime(entry.lastUpdatedAt ?? entry.lastUpdated ?? entry.lastMessageDate ?? entry.updatedAt ?? entry.timestamp)
  let toolCount = 0
  const tools = []
  for (const message of messages) {
    if (!isRecord(message)) continue
    const at = parseTime(message.timestamp ?? message.createdAt ?? message.time)
    if (at) {
      if (!firstAt || at < firstAt) firstAt = at
      if (at > lastAt) lastAt = at
    }
    const role = String(message.role ?? message.type ?? message.sender ?? '').toLowerCase()
    if (['user', 'human', '1'].includes(role)) {
      const text = contentText(message.content) || String(message.text ?? message.rawText ?? '')
      if (!prompt && text.trim()) prompt = text
      lastRole = 'user'
    } else if (['assistant', 'ai', 'model', '2'].includes(role)) {
      if (message.model) model = String(message.model)
      const text = contentText(message.content) || String(message.text ?? message.rawText ?? '')
      if (text.trim()) preview = text
      if (message.usage || message.tokens) tokens = addTokens(tokens, message.usage ?? message.tokens)
      if (message.toolFormerData || message.tool || message.toolName) {
        toolCount++
        const tool = message.toolFormerData ?? message
        const toolName = String(tool.name ?? tool.toolName ?? tool.tool ?? 'tool')
        tools.push({ name: toolName, hint: toolHint(toolName, tool.params ?? tool.args ?? tool.input ?? ''), status: tool.status === 'error' || tool.error ? 'error' : 'done', at })
      }
      lastRole = 'assistant'
    }
  }
  if (!prompt && !preview && !messages.length && !entry.title && !entry.name) return null
  const cleanPrompt = sanitizeText(prompt || entry.name || entry.title || 'Session', MAX_PROMPT).trim()
  const name = firstMeaningfulLine(entry.name || entry.title || cleanPrompt, MAX_NAME) || agentName
  const recent = lastAt && now - lastAt <= ACTIVE_WINDOW_MS
  const rawStatus = String(entry.status ?? '').toLowerCase()
  const status = entry.running === true || entry.isRunning === true || rawStatus === 'running'
    ? (recent ? 'running' : 'interrupted')
    : ['failed', 'error'].includes(rawStatus) ? 'failed'
      : ['cancelled', 'interrupted'].includes(rawStatus) ? 'interrupted'
        : lastRole === 'user' && recent ? 'running' : 'done'
  const lastTool = [...tools].reverse().find(tool => tool.status === 'running')
  let activity
  if (status === 'running') activity = lastTool ? { kind: 'tool', tool: lastTool.name, ...(lastTool.hint ? { hint: lastTool.hint } : {}) } : { kind: 'responding' }
  else if (status === 'failed') activity = { kind: 'failed' }
  else if (status === 'interrupted') activity = { kind: 'interrupted' }
  else activity = { kind: 'done', ...(lastAt ? { at: lastAt } : {}) }
  const startedAt = firstAt || lastAt || foundAt || now
  const endedAt = status === 'running' ? null : lastAt || foundAt || now
  return normalizeAgentNode({
    id: `${id}:${sessionId}`,
    parentId: entry.parentComposerId ? `${id}:${entry.parentComposerId}` : entry.parentId ? `${id}:${entry.parentId}` : null,
    rootId: `${id}:${entry.parentComposerId ?? entry.parentId ?? sessionId}`,
    projectKey: projectKey || entry.cwd || entry.workspaceFolder || entry.workspace || '',
    name, role: entry.parentComposerId || entry.parentId ? 'subagent' : 'main',
    agentType: entry.agentType || entry.subagentInfo?.name || (entry.parentComposerId ? 'subagent' : 'main'),
    source: id, agent: id, agentName, capability: 'sessions',
    model: model || 'unknown', status, activity, prompt: cleanPrompt,
    preview: cleanMarkdown(preview, MAX_PREVIEW),
    startedAt, endedAt, durationMs: endedAt ? Math.max(0, endedAt - startedAt) : null,
    tokens, tools: tools.slice(-MAX_TOOLS), toolCount,
    depth: entry.parentComposerId || entry.parentId ? 1 : 0,
    updatedAt: Math.max(lastAt || 0, foundAt || 0),
  }, { source: id, agent: id, agentName })
}

function scanStateDb(file, config, context) {
  const db = openSqlite(file)
  if (!db) return null
  try {
    const tables = new Set(safeAll(db, "select name from sqlite_master where type='table'").map(row => String(row.name)))
    let mtimeMs = context.now
    let fileSize = 0
    try { const stat = fs.statSync(file); mtimeMs = stat.mtimeMs; fileSize = stat.size } catch { /* optional */ }
    const nodes = []
    let entryIndex = 0
    if (tables.has('ItemTable')) {
      const indexRow = safeAll(db, "SELECT value FROM ItemTable WHERE key = 'chat.ChatSessionStore.index' LIMIT 1")[0]
      const index = parseValue(indexRow?.value)
      const entries = index?.entries
      const list = Array.isArray(entries) ? entries : isRecord(entries) ? Object.entries(entries).map(([key, value]) => ({ id: key, ...(isRecord(value) ? value : {}) })) : []
      for (const entry of list.slice(0, 200)) {
        const node = normalizeEntry(entry, entryIndex++, { id: config.id, agentName: config.name, foundAt: mtimeMs, now: context.now })
        if (node) nodes.push(node)
      }
      for (const row of itemRows(db, fileSize)) {
        const value = parseValue(row.value)
        if (!value) continue
        const candidate = isRecord(value) ? { key: String(row.key), ...value } : null
        const node = normalizeEntry(candidate, entryIndex++, { id: config.id, agentName: config.name, foundAt: mtimeMs, now: context.now })
        if (node) nodes.push(node)
      }
    }
    if (tables.has('cursorDiskKV')) {
      const [composerFrom, composerTo] = prefixBounds('composerData:')
      const composers = safeAll(db, 'SELECT key, value FROM cursorDiskKV WHERE key >= ? AND key < ? ORDER BY rowid LIMIT 120', composerFrom, composerTo)
      for (const row of composers) {
        const value = parseValue(row.value)
        if (!value) continue
        const composerId = String(value.composerId ?? String(row.key).slice('composerData:'.length))
        const [bubbleFrom, bubbleTo] = prefixBounds(`bubbleId:${composerId}:`)
        // Bubble keys end in random UUIDs: keep insertion (rowid) order so the
        // first/last role still reflects the real conversation order.
        const bubbles = safeAll(db, 'SELECT key, value FROM cursorDiskKV WHERE key >= ? AND key < ? ORDER BY rowid LIMIT 200', bubbleFrom, bubbleTo)
        const messages = []
        let tokens = null
        let model = ''
        let lastAt = parseTime(value.lastUpdatedAt)
        for (const bubble of bubbles) {
          const parsed = parseValue(bubble.value)
          if (!parsed) continue
          const createdAt = parseTime(parsed.createdAt ?? parsed.timestamp)
          if (createdAt && createdAt > lastAt) lastAt = createdAt
          if (parsed.modelInfo?.modelName || parsed.model) model = String(parsed.modelInfo?.modelName ?? parsed.model)
          if (parsed.tokenCount) tokens = addTokens(tokens, { total_tokens: parsed.tokenCount })
          const role = parsed.type === 1 ? 'user' : parsed.type === 2 ? 'assistant' : parsed.role ?? (parsed.isUser ? 'user' : 'assistant')
          const text = String(parsed.text ?? parsed.rawText ?? '')
          messages.push({
            role,
            text,
            timestamp: createdAt,
            toolFormerData: parsed.toolFormerData,
            usage: parsed.usage ?? (parsed.tokenCount ? { total_tokens: parsed.tokenCount } : undefined),
          })
        }
        const node = normalizeEntry({
          composerId, name: value.name, createdAt: parseTime(value.createdAt),
          lastUpdatedAt: lastAt || parseTime(value.lastUpdatedAt), model, tokens,
          messages, parentComposerId: value.parentComposerId ?? value.subagentInfo?.parentComposerId,
          running: value.isGenerating === true || value.status === 'running',
        }, entryIndex++, { id: config.id, agentName: config.name, foundAt: mtimeMs, now: context.now })
        if (node) nodes.push(node)
      }
    }
    return nodes
  } catch {
    return null
  } finally {
    closeQuietly(db)
  }
}

function createVsCodeAdapter(config) {
  return {
    id: config.id,
    name: config.name,
    kind: 'ide',
    agent: config.id,
    capability: 'sessions',
    scan(context) {
      const files = stateDbCandidates(context.home, context.env, config.folders)
      const nodes = []
      const seenFiles = new Set()
      let present = false
      for (const file of files) {
        let stat
        try { stat = fs.statSync(file) } catch { /* absent */ }
        if (!stat?.isFile()) continue
        // APPDATA and home/AppData/Roaming both hit the same file on Windows, and
        // the lowercase fallback is the same file again on case-insensitive
        // filesystems. Scan each database once.
        let canonical = file
        try { canonical = fs.realpathSync.native(file) } catch { /* keep the candidate path */ }
        if (process.platform === 'win32' || process.platform === 'darwin') canonical = canonical.toLowerCase()
        if (seenFiles.has(canonical)) continue
        seenFiles.add(canonical)
        present = true
        const rows = scanStateDb(file, config, context)
        if (Array.isArray(rows)) nodes.push(...rows)
      }
      return { nodes, edges: [], found: present, present }
    },
  }
}

export default [
  createVsCodeAdapter({ id: 'trae', name: 'Trae', folders: ['Trae', 'Trae CN'] }),
  createVsCodeAdapter({ id: 'qoder', name: 'Qoder', folders: ['Qoder'] }),
  createVsCodeAdapter({ id: 'cursor', name: 'Cursor', folders: ['Cursor'] }),
  createVsCodeAdapter({ id: 'windsurf', name: 'Windsurf', folders: ['Windsurf'] }),
  createVsCodeAdapter({ id: 'kiro', name: 'Kiro', folders: ['Kiro'] }),
  createVsCodeAdapter({ id: 'code', name: 'VS Code', folders: ['Code', 'Code - Insiders'] }),
]
