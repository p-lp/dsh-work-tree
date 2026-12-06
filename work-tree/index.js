/**
 * dsh-work-tree —— Host 半。
 *
 * 只做一件事：把「工作树」的文档安全地存在磁盘上，并提供两个 HTTP 端点。
 * 不注册任何模型工具，不读会话日志，不碰 agent —— 这份数据完全由人手工维护。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-work-tree'

const ROUTE_PREFIX = '/dsh-work-tree'
const MAX_BODY_BYTES = 4 * 1024 * 1024

/** $DSH_HOME/worktree/worktree.json，$DSH_HOME 缺省为 ~/.dsh */
function resolveDataDir() {
  const home =
    typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim()
      ? process.env.DSH_HOME.trim()
      : path.join(os.homedir(), '.dsh')
  return path.join(home, 'worktree')
}

const DATA_DIR = resolveDataDir()
const DATA_FILE = path.join(DATA_DIR, 'worktree.json')
const BACKUP_FILE = path.join(DATA_DIR, 'worktree.json.bak')
const TMP_FILE = path.join(DATA_DIR, 'worktree.json.tmp')

function newId(prefix) {
  return prefix + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3)
}

/** 一棵空的默认项目树：一条主线，光标停在上面。 */
function createTree(name) {
  const rootId = newId('n')
  return {
    id: newId('t'),
    name: name || '我的项目',
    roots: [rootId],
    nodes: {
      [rootId]: {
        id: rootId,
        parent: null,
        children: [],
        text: '主线：现在要做的事',
        done: false,
        collapsed: false,
        createdAt: Date.now(),
      },
    },
    focusId: rootId,
    stack: [],
    updatedAt: Date.now(),
  }
}

function emptyDoc() {
  return {
    schemaVersion: 1,
    activeTreeId: null,
    trees: [],
  }
}

// ---------------------------------------------------------------- 校验

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * 只做结构性校验，不做业务校验：宁可拒绝整份写入，也不要让半截坏数据落盘，
 * 因为这是用户唯一的一份项目记忆。
 */
function validateDoc(doc) {
  if (!isPlainObject(doc)) return 'doc 不是对象'
  if (doc.schemaVersion !== 1) return 'schemaVersion 必须是 1'
  if (!Array.isArray(doc.trees)) return 'trees 必须是数组'
  if (doc.trees.length > 200) return '项目数量超过上限'
  if (doc.activeTreeId !== null && typeof doc.activeTreeId !== 'string') return 'activeTreeId 非法'

  for (const tree of doc.trees) {
    if (!isPlainObject(tree)) return 'tree 不是对象'
    if (typeof tree.id !== 'string' || !tree.id) return 'tree.id 缺失'
    if (typeof tree.name !== 'string') return 'tree.name 缺失'
    if (!Array.isArray(tree.roots)) return 'tree.roots 必须是数组'
    if (!isPlainObject(tree.nodes)) return 'tree.nodes 必须是对象'
    if (!Array.isArray(tree.stack)) return 'tree.stack 必须是数组'

    // 分级：可选的父树引用，必须指向本文件里存在的另一棵树
    if (tree.parentTreeId !== undefined && tree.parentTreeId !== null) {
      if (typeof tree.parentTreeId !== 'string' || !tree.parentTreeId) {
        return `tree ${tree.id} 的 parentTreeId 非法`
      }
      if (tree.parentTreeId === tree.id) return `tree ${tree.id} 不能以自己为父级`
      if (!doc.trees.some((t) => t.id === tree.parentTreeId)) {
        return `tree ${tree.id} 指向不存在的父级 ${tree.parentTreeId}`
      }
    }

    // 镜像：与另一棵树里的某个节点双向同步
    if (tree.mirror !== undefined && tree.mirror !== null) {
      if (!isPlainObject(tree.mirror)) return `tree ${tree.id} 的 mirror 非法`
      if (typeof tree.mirror.treeId !== 'string' || !tree.mirror.treeId) {
        return `tree ${tree.id} 的 mirror.treeId 缺失`
      }
      if (tree.mirror.treeId === tree.id) return `tree ${tree.id} 的镜像不能指向自己`
      if (typeof tree.mirror.nodeId !== 'string' || !tree.mirror.nodeId) {
        return `tree ${tree.id} 的 mirror.nodeId 缺失`
      }
    }

    const nodes = tree.nodes
    // 每个节点最多被引用一次，用来挡住「同一节点同时挂两个父」这种坏结构。
    const childSeen = new Set()
    for (const [id, node] of Object.entries(nodes)) {
      if (!isPlainObject(node)) return `节点 ${id} 不是对象`
      if (node.id !== id) return `节点 ${id} 的 id 不一致`
      if (typeof node.text !== 'string' || node.text.length > 4000) return `节点 ${id} 的 text 非法`
      if (!Array.isArray(node.children)) return `节点 ${id} 的 children 必须是数组`
      if (node.parent !== null && typeof node.parent !== 'string') return `节点 ${id} 的 parent 非法`
      if (node.parent !== null && !nodes[node.parent]) return `节点 ${id} 指向不存在的父节点`
      if (node.x !== undefined && typeof node.x !== 'number') return `节点 ${id} 的 x 非法`
      if (node.y !== undefined && typeof node.y !== 'number') return `节点 ${id} 的 y 非法`
      if (node.collapsed !== undefined && typeof node.collapsed !== 'boolean') {
        return `节点 ${id} 的 collapsed 非法`
      }
      // 关联对话：可选的数组，每条至少要有 id
      if (node.links !== undefined) {
        if (!Array.isArray(node.links)) return `节点 ${id} 的 links 必须是数组`
        for (const link of node.links) {
          if (!isPlainObject(link)) return `节点 ${id} 的 links 项不是对象`
          if (typeof link.id !== 'string' || !link.id) return `节点 ${id} 的 links 项缺少 id`
        }
      }
      for (const child of node.children) {
        if (!nodes[child]) return `节点 ${id} 引用了不存在的子节点 ${child}`
        if (childSeen.has(child)) return `节点 ${child} 被多个父节点引用`
        childSeen.add(child)
      }
    }
    for (const rootId of tree.roots) {
      if (!nodes[rootId]) return `tree.roots 引用了不存在的节点 ${rootId}`
      if (childSeen.has(rootId)) return `根节点 ${rootId} 同时也是别人的子节点`
    }
    if (Object.keys(nodes).length > 20000) return '节点数量超过上限'
  }
  return null
}

// ---------------------------------------------------------------- 存储

let cache = null // { rev: number, doc: object }

function readFromDisk() {
  if (!fs.existsSync(DATA_FILE)) return { rev: 0, doc: emptyDoc() }
  const raw = fs.readFileSync(DATA_FILE, 'utf8')
  if (!raw.trim()) return { rev: 0, doc: emptyDoc() }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    // 坏文件不覆盖，挪到一边留证据，再以空文档继续。
    const quarantine = `${DATA_FILE}.corrupt-${Date.now()}`
    try {
      fs.renameSync(DATA_FILE, quarantine)
    } catch {}
    return { rev: 0, doc: emptyDoc(), warning: `数据文件损坏，已另存为 ${quarantine}` }
  }
  const doc = isPlainObject(parsed) && isPlainObject(parsed.doc) ? parsed.doc : parsed
  const rev = isPlainObject(parsed) && Number.isInteger(parsed.rev) ? parsed.rev : 0
  const problem = validateDoc(doc)
  if (problem) {
    const quarantine = `${DATA_FILE}.corrupt-${Date.now()}`
    try {
      fs.copyFileSync(DATA_FILE, quarantine)
    } catch {}
    return { rev: 0, doc: emptyDoc(), warning: `数据结构不合法（${problem}），已另存为 ${quarantine}` }
  }
  return { rev, doc }
}

function ensureLoaded() {
  if (!cache) {
    const loaded = readFromDisk()
    cache = { rev: loaded.rev, doc: loaded.doc }
    if (loaded.warning) console.warn('[dsh-work-tree] ' + loaded.warning)
  }
  return cache
}

/** 先写临时文件再原子重命名，避免写一半被读到。 */
function writeToDisk(rev, doc) {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  if (fs.existsSync(DATA_FILE)) {
    try {
      fs.copyFileSync(DATA_FILE, BACKUP_FILE)
    } catch {}
  }
  const payload = JSON.stringify({ rev, doc }, null, 2)
  fs.writeFileSync(TMP_FILE, payload, 'utf8')
  fs.renameSync(TMP_FILE, DATA_FILE)
}

// ---------------------------------------------------------------- HTTP

function sendJson(res, code, value) {
  const body = JSON.stringify(value)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function createHandler() {
  return async function handler(req, res) {
    let url
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1')
    } catch {
      return sendJson(res, 400, { ok: false, error: 'bad url' })
    }
    const route = url.pathname.slice(ROUTE_PREFIX.length) || '/'

    try {
      if (route !== '/state') {
        return sendJson(res, 404, { ok: false, error: 'not found' })
      }

      if (req.method === 'GET') {
        const state = ensureLoaded()
        return sendJson(res, 200, { ok: true, rev: state.rev, doc: state.doc, path: DATA_FILE })
      }

      if (req.method === 'POST') {
        const raw = await readBody(req)
        let body
        try {
          body = JSON.parse(raw || '{}')
        } catch {
          return sendJson(res, 400, { ok: false, error: 'body 不是合法 JSON' })
        }
        if (!isPlainObject(body)) return sendJson(res, 400, { ok: false, error: 'body 必须是对象' })

        const problem = validateDoc(body.doc)
        if (problem) return sendJson(res, 400, { ok: false, error: problem })

        const state = ensureLoaded()
        const baseRev = Number.isInteger(body.rev) ? body.rev : -1
        if (baseRev !== state.rev) {
          return sendJson(res, 409, { ok: false, error: '版本冲突', rev: state.rev, doc: state.doc })
        }

        const nextRev = state.rev + 1
        writeToDisk(nextRev, body.doc)
        cache = { rev: nextRev, doc: body.doc }
        return sendJson(res, 200, { ok: true, rev: nextRev, path: DATA_FILE })
      }

      return sendJson(res, 405, { ok: false, error: 'method not allowed' })
    } catch (error) {
      return sendJson(res, 500, { ok: false, error: String((error && error.message) || error) })
    }
  }
}

/** 树全空时给一棵默认树，让用户打开就有东西可看。 */
function seedIfEmpty() {
  const state = ensureLoaded()
  if (state.doc.trees.length > 0) {
    if (!state.doc.trees.some((t) => t.id === state.doc.activeTreeId)) {
      state.doc.activeTreeId = state.doc.trees[0].id
    }
    return
  }
  const tree = createTree('我的项目')
  state.doc.trees = [tree]
  state.doc.activeTreeId = tree.id
  try {
    writeToDisk(state.rev + 1, state.doc)
    cache = { rev: state.rev + 1, doc: state.doc }
  } catch (error) {
    console.warn('[dsh-work-tree] 初始化默认树失败:', error)
  }
}

export function apply(ctx) {
  try {
    seedIfEmpty()
  } catch (error) {
    ctx.logger?.warn?.(`[dsh-work-tree] 初始化失败: ${error}`)
  }

  const handler = createHandler()

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(
      () => webCtx.webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler }),
      'dsh-work-tree: routes',
    )
  })

  ctx.logger?.info?.(`[dsh-work-tree] 数据文件 ${DATA_FILE}`)
}
