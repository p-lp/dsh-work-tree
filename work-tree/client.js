/**
 * dsh-work-tree —— Client 半。
 *
 * 右侧栏停靠面板「工作树」：一张可以自由拖动的图画布。
 * 节点位置由你自己摆；单击节点切换完成状态，右键出菜单。
 * 没有任何自动记录，全部由人手工敲。
 */
window.__ModuleLoader__.load({
  id: 'dsh-work-tree',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback, useMemo } = React

    const PKG_ID = 'dsh-work-tree'
    const KIND = 'worktree'
    const API = '/dsh-work-tree/state'

    const NODE_H = 32 // 单行节点的最小高度
    const MIN_W = 96
    // 不做自动折行，所以宽度上限要放宽一些，否则一行长文字会被裁得太狠
    const MAX_W = 320
    const FONT = 13
    const LINE_H = 18 // 每行文字占的高度
    const PAD_X = 10 // 节点左右内边距
    const PAD_Y = 7 // 节点上下内边距
    const MAX_ROWS = 8 // 最多显示几行，再多就裁掉
    const LINK_W = 29 // 右侧「关联对话」按钮占用的宽度（21px 按钮 + 6px 间距 + 2px 余量）
    const DRAG_THRESHOLD = 4
    const CLICK_DELAY = 200

    // ------------------------------------------------------------ 小工具

    const clone = (value) =>
      typeof structuredClone === 'function'
        ? structuredClone(value)
        : JSON.parse(JSON.stringify(value))

    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

    const newId = (prefix) =>
      prefix + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3)

    function getTree(doc) {
      if (!doc || !Array.isArray(doc.trees) || doc.trees.length === 0) return null
      return doc.trees.find((t) => t.id === doc.activeTreeId) || doc.trees[0]
    }

    function isDone(node) {
      return Boolean(node && (node.done === true || node.status === 'done'))
    }

    /** 单个字符的估算宽度：CJK 全角按字号，其余按 0.56 字号。 */
    function charW(code) {
      return code >= 0x2e80 && code <= 0xffef ? FONT : FONT * 0.56
    }

    function textWidth(line) {
      let w = 0
      for (const ch of String(line)) w += charW(ch.codePointAt(0))
      return w
    }

    /** 显式换行先切开；节点里的 text 允许带 \n。 */
    function textLines(text) {
      return String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n')
    }

    function hasLinks(node) {
      return Boolean(node && Array.isArray(node.links) && node.links.length)
    }

    /**
     * 节点的尺寸。
     *
     * **不做自动折行**：一行就是一行，换行完全由用户自己敲 \n 决定
     * （CSS 用 white-space:pre，见 .wt-label）。
     * 所以宽度 = 最长那一行的估算宽度，超过 MAX_W 就夹住并裁掉尾部。
     * 高度 = 显式行数 × 行高。
     */
    function nodeSize(node) {
      const lines = textLines(node ? node.text : '')
      const longest = lines.reduce((m, line) => Math.max(m, textWidth(line)), 0)
      const reserve = hasLinks(node) ? LINK_W : 0
      const w = clamp(Math.round(longest) + PAD_X * 2 + 10 + reserve, MIN_W, MAX_W)
      const rows = clamp(lines.length, 1, MAX_ROWS)
      const h = Math.max(NODE_H, rows * LINE_H + PAD_Y * 2)
      return { w, h, rows }
    }

    function nodeWidth(node) {
      return nodeSize(node).w
    }

    function pathOf(tree, id) {
      const path = []
      let node = tree && tree.nodes[id]
      let guard = 0
      while (node && guard++ < 500) {
        path.unshift(node)
        node = node.parent ? tree.nodes[node.parent] : null
      }
      return path
    }

    function siblingList(tree, node) {
      return node.parent ? tree.nodes[node.parent].children : tree.roots
    }

    function makeNode(parent, text, x, y) {
      const node = {
        id: newId('n'),
        parent,
        children: [],
        text: text || '',
        done: false,
        collapsed: false,
        // 关联的对话：[{ id, title, workspace, workspaceName, updatedAt }]
        links: [],
        x: typeof x === 'number' ? x : 0,
        y: typeof y === 'number' ? y : 0,
        createdAt: Date.now(),
      }
      return node
    }

    function collectSubtree(tree, id, out) {
      const bucket = out || []
      const node = tree && tree.nodes ? tree.nodes[id] : null
      if (!node) return bucket
      bucket.push(id)
      if (Array.isArray(node.children)) {
        for (const child of node.children) collectSubtree(tree, child, bucket)
      }
      return bucket
    }

    /** 不含自己，只数下级数量（折叠徽标上要显示）。 */
    function countDescendants(tree, id) {
      return Math.max(0, collectSubtree(tree, id, []).length - 1)
    }

    // ------------------------------------------------------------ 工作树分层
    //
    // 树与树之间可以像目录一样分级：tree.parentTreeId 指向父树。
    // 只有一层引用关系，成环由校验挡住，这里再兜一层防御。

    /** 按 parentTreeId 把树分到各自父下；'键' 为空串表示根级。 */
    function treeIndex(doc) {
      const byParent = new Map()
      const all = doc && Array.isArray(doc.trees) ? doc.trees : []
      for (const t of all) {
        const p = t.parentTreeId
        const valid = p && p !== t.id && all.some((x) => x.id === p)
        const key = valid ? p : ''
        if (!byParent.has(key)) byParent.set(key, [])
        byParent.get(key).push(t)
      }
      return byParent
    }

    /** 深度优先展开成 [{tree, depth}]，用于下拉菜单的缩进显示。 */
    function flattenTrees(doc) {
      const byParent = treeIndex(doc)
      const out = []
      const seen = new Set()
      const walk = (parentKey, depth) => {
        if (depth > 40) return
        for (const t of byParent.get(parentKey) || []) {
          if (seen.has(t.id)) continue
          seen.add(t.id)
          out.push({ tree: t, depth })
          walk(t.id, depth + 1)
        }
      }
      walk('', 0)
      // 环 / 坏引用的兜底：没走到的也列出来，不能凭空丢树。
      for (const t of (doc && doc.trees) || []) {
        if (!seen.has(t.id)) {
          seen.add(t.id)
          out.push({ tree: t, depth: 0 })
        }
      }
      return out
    }

    /** 某棵树的全部后代树 id —— 防止把父树挂到自己的子孙下面成环。 */
    function descendantTreeIds(doc, treeId) {
      const byParent = treeIndex(doc)
      const out = new Set()
      const walk = (id, guard) => {
        if (guard > 60) return
        for (const t of byParent.get(id) || []) {
          if (out.has(t.id)) continue
          out.add(t.id)
          walk(t.id, guard + 1)
        }
      }
      walk(treeId, 0)
      return out
    }

    /** 树在分级里的深度（根级 = 0）。 */
    function treeDepth(doc, treeId) {
      let depth = 0
      let cur = doc.trees.find((t) => t.id === treeId)
      const guard = new Set()
      while (cur && cur.parentTreeId && guard.size < 40) {
        if (guard.has(cur.id)) break
        guard.add(cur.id)
        const p = doc.trees.find((t) => t.id === cur.parentTreeId)
        if (!p) break
        depth += 1
        cur = p
      }
      return depth
    }

    /** 分级层级上限。超过这个深度就拒绝继续往下挂，避免无限套娃。 */
    const MAX_TREE_DEPTH = 8

    /**
     * ★ 新分出去的树应该挂在哪棵树的下面？
     *
     * 用户的要求（原话）：
     *   「即使我从测试树里选择"阿斯加德哈萨克"节点创建为新的工作树，
     *     它在所有工作树目录里应该是安师大的子目录而不是测试树的子目录。」
     *
     * 也就是说：不能无脑挂到「当前打开的那棵树」下面，
     * 而要找到**这个节点所属内容已经被分出去的那棵树**。
     *
     * 判断方法：
     *   1. 遍历所有已有的镜像树，看它们是否「含有所在子树的一部分」——
     *      即镜像树的根节点是 nodeId 的祖先（或就是它自己）。
     *      这说明这块内容已经在别处有一棵树了，新树应该挂在**那棵**下面。
     *   2. 选深度最大的那个（最贴近、最具体的归属）。
     *   3. 找不到就退回当前树的 id（普通情况：从主树分出去）。
     */
    function findTreeParentForNode(doc, currentTreeId, nodeId) {
      const current = doc.trees.find((t) => t.id === currentTreeId)
      if (!current || !current.nodes[nodeId]) return currentTreeId
      // 严格祖先链（**不含自己**）：
      // 给「自己」建树时，它自己不算「已经归属到别处」，
      // 所以应该挂在当前树下面。只有给「别人已经分出去的那块内容里的节点」
      // 建树时，才挂到那块内容所属的树下面。
      const ancestors = new Set()
      let cursor = current.nodes[nodeId]
      let guard = 0
      while (cursor && cursor.parent && guard++ < 500) {
        cursor = current.nodes[cursor.parent]
        if (cursor) ancestors.add(cursor.id)
      }
      let best = null
      for (const tree of doc.trees) {
        const m = tree.mirror
        if (!m || tree.id === currentTreeId) continue
        if (m.treeId !== currentTreeId) continue // 只考虑直接对着当前树的镜像
        // 这棵镜像树的根，必须是 nodeId 的**严格祖先**
        if (!ancestors.has(m.nodeId)) continue
        const d = treeDepth(doc, tree.id)
        if (!best || d > best.depth) best = { tree, depth: d }
      }
      return best ? best.tree.id : currentTreeId
    }

    // ------------------------------------------------------------ 镜像同步
    //
    // 「另存为新工作树」不再是拷贝后就各走各的，而是建立一条镜像关系：
    //   mirrorTree.mirror = { treeId: 源树, nodeId: 源里的根节点 }
    //
    // 不变式：镜像树的节点集合 === 源树中以 nodeId 为根的子树（**节点 id 相同**），
    //        镜像树的那个根节点 parent 为 null。
    //
    // 因此同步只做一件事：把「刚被修改的那一侧」的内容推给另一侧。
    // **坐标不在同步范围内** —— 每棵树有自己的摆放，这是刻意保留的自由。

    /**
     * 把内容字段从 src 拷到 dst。
     *
     * ★ 不同步的字段（用户明确要求）：
     *   - `collapsed` 折叠状态：两边各看各的，我在这边折叠不该影响那边
     *   - `x` / `y` 坐标：每棵树有自己的摆放自由
     */
    function copyNodeContent(dst, src) {
      dst.text = src.text
      dst.done = src.done
      if (src.status === undefined) delete dst.status
      else dst.status = src.status
      dst.links = Array.isArray(src.links) ? src.links.map((l) => Object.assign({}, l)) : []
      dst.createdAt = src.createdAt
      // collapsed 刻意不拷 —— 折叠是「看」的状态，不是内容
    }

    /**
     * 节点是否「孤节点」：没父也没子，等于没连接任何东西。
     *
     * ★ 不要额外要求「必须在 roots 里」：
     *   老版本留下的数据里存在 parent=null 但没进 roots 的节点，
     *   那种节点事实上就是孤的，也应该显示成红色。
     */
    function isOrphanNode(tree, node) {
      if (!node) return false
      if (node.parent) return false
      if (Array.isArray(node.children) && node.children.length) return false
      return true
    }

    /**
     * 修补数据：把 parent=null 但没进 roots 的节点补进 roots。
     * 这是老版本（右键新建空白节点功能还没有时）留下的不一致。
     * 返回是否改动过。
     */
    function repairRoots(tree) {
      if (!tree || !tree.nodes) return false
      if (!Array.isArray(tree.roots)) tree.roots = []
      let fixed = false
      for (const node of Object.values(tree.nodes)) {
        if (node.parent) {
          const p = tree.nodes[node.parent]
          if (!p) {
            // 父节点不存在（被删了但没清干净）—— 当根处理
            node.parent = null
            if (tree.roots.indexOf(node.id) === -1) tree.roots.push(node.id)
            fixed = true
          }
          continue
        }
        if (tree.roots.indexOf(node.id) === -1) {
          tree.roots.push(node.id)
          fixed = true
        }
      }
      // roots 里可能残留已删除的 id
      const before = tree.roots.length
      tree.roots = tree.roots.filter((id) => Boolean(tree.nodes[id]))
      if (tree.roots.length !== before) fixed = true
      return fixed
    }

    // ------------------------------------------------------------ 摆放算法
    //
    // 用户的要求（原话）：
    //   「同步之后它的位置应该放在离这个新节点父节点位置较近的地方，
    //     而不是大长线，我得缩小看半天才找到新节点在哪」
    //   「优先考虑不遮挡其他节点的位置再考虑距离」
    //   「如果没位置放下，最小微调其他节点以放下这个新节点」
    //
    // 做法（思路和 React Flow / Graphviz 的增量布局一致）：
    //   1. 在父节点周围由近到远试若干候选位（正下方优先，然后是左右、更远的环）
    //   2. 每个候选位检查是否和已有节点重叠（矩形相交，含间距）
    //   3. 第一个不重叠的位置就是答案
    //   4. 全都不行，就选「重叠面积最小」的位置，并把与它重叠的节点
    //      往外推一点点（最小位移），给新节点腾地方

    const PLACE_PAD = 14 // 节点之间至少留的间隙

    function rectsOverlap(a, b, pad) {
      const p = pad === undefined ? 0 : pad
      return !(
        a.x + a.w / 2 + p <= b.x - b.w / 2 ||
        b.x + b.w / 2 + p <= a.x - a.w / 2 ||
        a.y + a.h / 2 + p <= b.y - b.h / 2 ||
        b.y + b.h / 2 + p <= a.y - a.h / 2
      )
    }

    function overlapArea(a, b) {
      const ax1 = a.x - a.w / 2
      const ax2 = a.x + a.w / 2
      const ay1 = a.y - a.h / 2
      const ay2 = a.y + a.h / 2
      const bx1 = b.x - b.w / 2
      const bx2 = b.x + b.w / 2
      const by1 = b.y - b.h / 2
      const by2 = b.y + b.h / 2
      const w = Math.min(ax2, bx2) - Math.max(ax1, bx1)
      const h = Math.min(ay2, by2) - Math.max(ay1, by1)
      if (w <= 0 || h <= 0) return 0
      return w * h
    }

    /** 树里所有「有坐标」的节点矩形，供碰撞检测用（可排除某些 id）。 */
    function nodeRects(tree, excludeIds) {
      const out = []
      const ex = excludeIds || null
      for (const n of Object.values(tree.nodes)) {
        if (ex && ex.has(n.id)) continue
        if (typeof n.x !== 'number' || typeof n.y !== 'number') continue
        const s = nodeSize(n)
        out.push({ id: n.id, x: n.x, y: n.y, w: s.w, h: s.h })
      }
      return out
    }

    /**
     * 给一个新节点在 parent 附近找一个不遮挡的落点。
     * 返回 { x, y }（节点中心坐标），必要时会微调附近节点。
     */
    function findFreeSpot(tree, newNode, parentNode, excludeIds) {
      const size = nodeSize(newNode)
      const ex = excludeIds || new Set()
      ex.add(newNode.id)
      const others = nodeRects(tree, ex)

      // 父节点没坐标：给个默认位置
      if (!parentNode || typeof parentNode.x !== 'number' || typeof parentNode.y !== 'number') {
        return { x: 80, y: 80 }
      }
      const ps = nodeSize(parentNode)
      const baseX = parentNode.x
      const baseY = parentNode.y

      // 候选点：以父节点为中心，由近到远
      // 第一圈：正下方（最符合「子节点在父节点下面」的心智）
      const dy = ps.h / 2 + PLACE_PAD + size.h / 2
      const dx = ps.w / 2 + PLACE_PAD + size.w / 2
      const candidates = [
        { x: baseX, y: baseY + dy },                      // 正下
        { x: baseX - dx, y: baseY + dy * 0.75 },          // 左下
        { x: baseX + dx, y: baseY + dy * 0.75 },          // 右下
        { x: baseX - dx, y: baseY },                      // 左
        { x: baseX + dx, y: baseY },                      // 右
        { x: baseX, y: baseY + dy * 1.9 },                // 更下
        { x: baseX - dx, y: baseY + dy * 1.6 },
        { x: baseX + dx, y: baseY + dy * 1.6 },
        { x: baseX, y: baseY - dy * 0.9 },                // 上
        { x: baseX - dx * 1.6, y: baseY + dy },
        { x: baseX + dx * 1.6, y: baseY + dy },
      ]

      const fits = (cx, cy) => {
        const probe = { x: cx, y: cy, w: size.w, h: size.h }
        for (const r of others) {
          if (rectsOverlap(probe, r, PLACE_PAD)) return false
        }
        return true
      }

      for (const c of candidates) {
        if (fits(c.x, c.y)) return { x: Math.round(c.x), y: Math.round(c.y) }
      }

      // 候选都撞了：向外一圈圈扩散找空位（最多 6 环）
      for (let ring = 1; ring <= 6; ring += 1) {
        const rx = dx * (1 + ring * 0.8)
        const ry = dy * (1 + ring * 0.8)
        const steps = 8 + ring * 4
        for (let i = 0; i < steps; i += 1) {
          const ang = (Math.PI * 2 * i) / steps
          const cx = baseX + Math.cos(ang) * rx
          const cy = baseY + Math.sin(ang) * ry
          if (fits(cx, cy)) return { x: Math.round(cx), y: Math.round(cy) }
        }
      }

      // 实在放不下：选重叠最小的候选位，并把挡路的节点推开一点
      let bestSpot = { x: baseX, y: baseY + dy }
      let bestArea = Infinity
      for (const c of candidates) {
        const probe = { x: c.x, y: c.y, w: size.w, h: size.h }
        let area = 0
        for (const r of others) area += overlapArea(probe, r)
        if (area < bestArea) {
          bestArea = area
          bestSpot = c
        }
      }
      // 微调：把和它重叠的节点沿「远离新节点」的方向推出去，最小位移
      const probe = { x: bestSpot.x, y: bestSpot.y, w: size.w, h: size.h }
      for (const r of others) {
        if (!rectsOverlap(probe, r, PLACE_PAD)) continue
        const target = tree.nodes[r.id]
        if (!target) continue
        // 只推一点点：刚好够分开就好
        const needX = (probe.w + r.w) / 2 + PLACE_PAD - Math.abs(probe.x - r.x)
        const needY = (probe.h + r.h) / 2 + PLACE_PAD - Math.abs(probe.y - r.y)
        if (needY <= needX) {
          // 上下推更省距离
          const dir = r.y >= probe.y ? 1 : -1
          target.y = Math.round(r.y + dir * needY)
        } else {
          const dir = r.x >= probe.x ? 1 : -1
          target.x = Math.round(r.x + dir * needX)
        }
      }
      return { x: Math.round(bestSpot.x), y: Math.round(bestSpot.y) }
    }

    /**
     * 同步过程中新出现的节点：在它的父节点附近找位置。
     * 已经有坐标的节点不动（两边摆放独立）。
     */
    function placeNewNodes(tree) {
      const need = Object.values(tree.nodes).filter(
        (n) => n._newPos === true || typeof n.x !== 'number' || typeof n.y !== 'number',
      )
      if (!need.length) return
      // 按层级排序：先放浅层的，这样子节点能找到已经放好的父节点
      need.sort((a, b) => depthOf(tree, a.id) - depthOf(tree, b.id))
      for (const n of need) {
        const parent = n.parent ? tree.nodes[n.parent] : null
        const spot = findFreeSpot(tree, n, parent, null)
        n.x = spot.x
        n.y = spot.y
        delete n._newPos
      }
    }

    /** 从 children 列表里摘掉一个 id。 */
    function unlinkFromParent(tree, id) {
      const node = tree.nodes[id]
      if (!node || !node.parent) return
      const parent = tree.nodes[node.parent]
      if (!parent || !Array.isArray(parent.children)) return
      const ix = parent.children.indexOf(id)
      if (ix >= 0) parent.children.splice(ix, 1)
    }

    /**
     * 把源树里以 rootId 为根的子树灌进目标树（覆盖目标树里的同名区域）。
     * 目标树里已有同 id 节点时保留其坐标和折叠状态，只更新内容。
     *
     * ★ 关于「目标里多出来、源子树里没有」的节点，分两种情况处理：
     *
     *   - **源树里这个节点对象已经不存在了** → 真·删除，目标里也删掉。
     *   - **源树里节点还在，只是不在这个子树里了** → 只是断开父子关系，
     *     目标里保留数据、降级成独立根。
     *
     *   为什么必须区分：
     *   用户在镜像树里把一个节点从子树上「断开连线」时，主树那边只是少了
     *   一条父子边，节点本身应该留下（断开 ≠ 删除）。如果一律删掉，
     *   用户在主树里执行「断开」会把节点整个抹掉 —— 数据不该这么丢。
     *   反之真正执行「删除节点」时，节点对象会被删掉，这时才应该跟着删。
     */
    function pourSubtreeInto(sourceTree, rootId, targetTree, rootParentId) {
      const wanted = collectSubtree(sourceTree, rootId, [])
      const oldIds = collectSubtree(targetTree, rootId, [])
      const wantedSet = new Set(wanted)
      // 1. 目标里多出来的（源子树里没有这个位置了）
      for (const id of oldIds) {
        if (id === rootId) continue
        if (wantedSet.has(id)) continue
        const stillExistsInSource = Boolean(sourceTree.nodes[id])
        // 先摘掉父子关系
        unlinkFromParent(targetTree, id)
        if (!stillExistsInSource) {
          // 源里真的删了 → 跟着删
          delete targetTree.nodes[id]
          const rx = targetTree.roots.indexOf(id)
          if (rx !== -1) targetTree.roots.splice(rx, 1)
        } else if (targetTree.nodes[id]) {
          // 源里还在，只是断开 → 保留数据，降级成独立根
          targetTree.nodes[id].parent = null
          if (targetTree.roots.indexOf(id) === -1) targetTree.roots.push(id)
        }
      }
      // 2. 源里有的，逐个写进目标
      for (const id of wanted) {
        const src = sourceTree.nodes[id]
        if (!src) continue
        const keep = targetTree.nodes[id]
        // 新节点标记 _newPos，之后按「就近不遮挡」规则摆；老节点保留原坐标
        const isNew = !keep
        const dst = keep || { id, x: undefined, y: undefined, _newPos: true }
        const keepCollapsed = keep ? keep.collapsed : undefined
        const oldParent = keep ? keep.parent : undefined
        copyNodeContent(dst, src)
        // 折叠状态不从源树同步过来
        if (keepCollapsed !== undefined) dst.collapsed = keepCollapsed
        else if (isNew) dst.collapsed = false
        const newParent = id === rootId ? rootParentId : src.parent
        dst.parent = newParent
        dst.children = Array.isArray(src.children) ? src.children.slice() : []

        // ★★ 父节点变了 → 需要按新父节点重新找位置。
        //
        // 为什么必须这么做（用户报的 bug）：
        // 一个孤节点同步到主树时是摆在「镜像根附近」的；
        // 后来用户在子树里把它连到某个父节点下，这个节点的内容会同步，
        // 但坐标如果不动，它就会永远停在孤节点时代的位置 ——
        // 实测离它的父节点有 728px 远，明显不对。
        //
        // 只在「父节点真的变了」时重摆，避免用户每次编辑文字节点都乱跳。
        if (!isNew && oldParent !== newParent) {
          dst._newPos = true
          // 断开成根节点时，别让它在图的中央乱飞，保留原位置更自然
          if (newParent === null || newParent === undefined) dst._newPos = false
        }

        targetTree.nodes[id] = dst
        // 它现在挂在子树里了，就不该还留在 roots 里
        const rx = targetTree.roots.indexOf(id)
        if (rx !== -1) targetTree.roots.splice(rx, 1)
      }
      placeNewNodes(targetTree)
    }

    /**
     * 双向同步所有镜像对。changedTreeId 是「刚被改动的那棵树」。
     * 返回是否发生了同步（供 commit 决定要不要继续）。
     *
     * ★ 孤节点的特殊规则（用户明确要求的不对称同步）：
     *
     *   - **主树里新建的孤节点 → 不同步到子树。**
     *     理由：主树是全集，主树里冒出个还没归类的想法，不该污染子树的视野。
     *
     *   - **子树里新建的孤节点 → 要同步到主树**，
     *     并且摆在「主树里对应那棵树（镜像根）的附近」。
     *     理由：用户在子树里干活时冒出的想法，主树也得知道。
     *
     *   实现方式：pourSubtreeInto 只灌「源树里 rootId 这棵子树」的内容，
     *   孤节点不在子树里（它没有父），所以本来就不会被带过去。
     *   这里额外做一次「从镜像树捞孤节点补进源树」。
     *
     *   ★★ 关键：孤节点的同步必须是**持续双向**的，不能只在第一次建出来。
     *   之前的写法是 `if (sourceTree.nodes[node.id]) continue` ——
     *   一旦主树里有了这个 id 就再也不更新，于是主树那个节点永远停在
     *   「第一次同步时的内容」（通常是空文本），用户在子树里输入的文字传不过去。
     *   这是用户报告的「内容消失」bug 的根因。
     */
    function syncMirrors(doc, changedTreeId) {
      if (!doc || !Array.isArray(doc.trees) || !changedTreeId) return false
      let touched = false
      for (const mirrorTree of doc.trees) {
        const m = mirrorTree.mirror
        if (!m || typeof m.treeId !== 'string') continue
        const sourceTree = doc.trees.find((t) => t.id === m.treeId)
        if (!sourceTree) {
          mirrorTree.mirror = null
          touched = true
          continue
        }
        const rootId = m.nodeId
        const fromSource = changedTreeId === sourceTree.id
        const fromMirror = changedTreeId === mirrorTree.id
        if (!fromSource && !fromMirror) continue

        // 源里的根被删了 —— 镜像失去依附，降级成独立树，数据留着。
        if (!sourceTree.nodes[rootId]) {
          mirrorTree.mirror = null
          touched = true
          continue
        }

        if (fromSource) {
          // 源 → 镜像：整棵镜像树就是这个子树
          // removeMissing=false：主树里「断开」的节点，在镜像树里要保留成孤节点，
          // 而不是被删掉（断开连线 ≠ 删除数据）。
          pourSubtreeInto(sourceTree, rootId, mirrorTree, null)
          // 镜像树的根永远是镜像根；其它曾经挂在子树里、现在被断开保留的节点
          // 会由 pourSubtreeInto 自己补进 roots
          if (mirrorTree.roots.indexOf(rootId) === -1) mirrorTree.roots.unshift(rootId)
          repairRoots(mirrorTree)
          // 注意：源树的孤节点不在 rootId 子树里，所以自动被排除，符合要求。
        } else {
          // 镜像 → 源：把镜像树的内容灌回源里那个位置
          const rootParent = sourceTree.nodes[rootId].parent
          // 同理 removeMissing=false：镜像树里断开的节点，在主树里保留成孤节点
          pourSubtreeInto(mirrorTree, rootId, sourceTree, rootParent)
          // 源树必须有这个根
          if (sourceTree.roots.indexOf(rootId) === -1 && !rootParent) {
            if (sourceTree.roots.indexOf(rootId) === -1) sourceTree.roots.push(rootId)
          }
          sourceTree.roots = sourceTree.roots.filter((r) => Boolean(sourceTree.nodes[r]))
          if (!sourceTree.roots.length) sourceTree.roots = [rootId]
          sourceTree.roots = sourceTree.roots.filter((r, i, arr) => arr.indexOf(r) === i)

          // ★ 镜像树里的孤节点 → 主树，按 id 配对持续同步内容与位置。
          //
          // ★★ 锚点必须用**源树（主树）里对应的那个节点**，不能用镜像树里的。
          //    两棵树的坐标系是各自独立的一套，拿镜像树的坐标去主树里找位置，
          //    算出来的落点会跑偏几百像素（踩过这个坑）。
          const anchorInSource = sourceTree.nodes[rootId]
          for (const node of Object.values(mirrorTree.nodes)) {
            if (!isOrphanNode(mirrorTree, node)) continue
            if (node.id === rootId) continue
            const existing = sourceTree.nodes[node.id]
            if (existing) {
              // ★ 已有同一个节点：更新内容（这才是「文字传不过去」的修复点）
              copyNodeContent(existing, node)
              existing.parent = null
              if (!Array.isArray(existing.children)) existing.children = []
              // 坐标不覆盖 —— 用户在主树里可能自己挪过位置
              if (sourceTree.roots.indexOf(node.id) === -1) sourceTree.roots.push(node.id)
              touched = true
              continue
            }
            // 主树里还没有：建一个，摆在「主树里镜像根」附近
            const copy = clone(node)
            copy.parent = null
            copy.children = []
            copy.collapsed = false
            copy._newPos = true
            sourceTree.nodes[node.id] = copy
            if (sourceTree.roots.indexOf(node.id) === -1) sourceTree.roots.push(node.id)
            const spot = findFreeSpot(sourceTree, copy, anchorInSource, null)
            copy.x = spot.x
            copy.y = spot.y
            delete copy._newPos
            touched = true
          }
        }
        repairRoots(mirrorTree)
        repairRoots(sourceTree)
        touched = true
      }
      return touched
    }

    // ------------------------------------------------------------ 跨树搬运

    /**
     * 复制一棵子树出来。idMap 决定新 id（复制到别处要换 id，避免和源树撞）。
     * 返回 { rootId, nodes } —— nodes 已经是按 idMap 重命名过的独立副本。
     */
    function exportSubtree(tree, rootId, idMap) {
      const ids = collectSubtree(tree, rootId, [])
      const nodes = {}
      for (const id of ids) {
        const src = tree.nodes[id]
        if (!src) continue
        const copy = clone(src)
        copy.id = idMap(id)
        copy.parent = src.parent && ids.indexOf(src.parent) !== -1 ? idMap(src.parent) : null
        copy.children = (src.children || [])
          .filter((c) => ids.indexOf(c) !== -1)
          .map((c) => idMap(c))
        nodes[copy.id] = copy
      }
      return { rootId: idMap(rootId), nodes }
    }

    /** 把 exportSubtree 的产物粘进目标树，挂到 parentId 下（null = 作为新根）。 */
    function pasteIntoTree(tree, bundle, parentId) {
      for (const node of Object.values(bundle.nodes)) tree.nodes[node.id] = node
      const root = tree.nodes[bundle.rootId]
      if (!root) return null
      if (parentId && tree.nodes[parentId]) {
        root.parent = parentId
        tree.nodes[parentId].children.push(bundle.rootId)
        tree.nodes[parentId].collapsed = false
      } else {
        root.parent = null
        tree.roots.push(bundle.rootId)
      }
      // 粘贴进来的节点坐标是源树的，可能落在很远的地方：整块挪到目标附近
      const b = boundsOf({ nodes: bundle.nodes, roots: [bundle.rootId] })
      let anchorX = 60
      let anchorY = 60
      if (parentId && tree.nodes[parentId]) {
        const p = tree.nodes[parentId]
        anchorX = p.x + nodeSize(p).w / 2 + 60
        anchorY = p.y + nodeSize(p).h / 2 + 60
      }
      const dx = anchorX - b.minX
      const dy = anchorY - b.minY
      for (const node of Object.values(bundle.nodes)) {
        node.x = Math.round((node.x || 0) + dx)
        node.y = Math.round((node.y || 0) + dy)
      }
      return bundle.rootId
    }

    /** 初次使用（节点还没有坐标）时，用一次 tidy tree 给出起始位置。 */
    const H_GAP = 22
    const V_GAP = 62
    const ROOT_GAP = 60

    function depthOf(tree, id) {
      let depth = 0
      let node = tree.nodes[id]
      let guard = 0
      while (node && node.parent && tree.nodes[node.parent] && guard++ < 500) {
        depth += 1
        node = tree.nodes[node.parent]
      }
      return depth
    }

    function tidyPositions(tree) {
      const out = new Map()
      if (!tree) return out

      // 每一层实际占多高（取该层最高节点），换行节点不会互相压住。
      const rowH = []
      for (const node of Object.values(tree.nodes)) {
        const d = depthOf(tree, node.id)
        const h = nodeSize(node).h
        rowH[d] = Math.max(rowH[d] || 0, h)
      }
      const topOf = []
      let acc = 0
      for (let d = 0; d < rowH.length; d += 1) {
        topOf[d] = acc
        acc += (rowH[d] || NODE_H) + V_GAP
      }

      const bandCache = new Map()
      const visiting = new Set()
      const band = (id) => {
        if (bandCache.has(id)) return bandCache.get(id)
        const node = tree.nodes[id]
        if (!node) return 0
        const own = nodeSize(node).w
        if (visiting.has(id)) return own
        visiting.add(id)
        let width = own
        if (node.children.length) {
          let sum = 0
          node.children.forEach((childId, i) => {
            sum += band(childId) + (i ? H_GAP : 0)
          })
          width = Math.max(own, sum)
        }
        visiting.delete(id)
        bandCache.set(id, width)
        return width
      }

      const place = (id, left, depth) => {
        if (depth > 200 || out.has(id)) return
        const node = tree.nodes[id]
        const width = band(id)
        const h = nodeSize(node).h
        const rowTop = topOf[depth] || 0
        const rowHeight = rowH[depth] || NODE_H
        out.set(id, { x: left + width / 2, y: rowTop + rowHeight / 2 })
        void h
        if (!node.children.length) return
        let sum = 0
        node.children.forEach((childId, i) => {
          sum += band(childId) + (i ? H_GAP : 0)
        })
        let cursor = left + (width - sum) / 2
        for (const childId of node.children) {
          const cw = band(childId)
          place(childId, cursor, depth + 1)
          cursor += cw + H_GAP
        }
      }

      let cursor = 0
      for (const rootId of tree.roots) {
        const w = band(rootId)
        place(rootId, cursor, 0)
        cursor += w + ROOT_GAP
      }
      return out
    }

    /** 补齐缺失坐标；返回是否有改动。 */
    function ensurePositions(tree) {
      if (!tree) return false
      let changed = false
      const missing = Object.values(tree.nodes).some(
        (n) => typeof n.x !== 'number' || typeof n.y !== 'number',
      )
      if (!missing) return false
      const laid = tidyPositions(tree)
      for (const node of Object.values(tree.nodes)) {
        if (typeof node.x !== 'number' || typeof node.y !== 'number') {
          const p = laid.get(node.id)
          node.x = p ? p.x : 0
          node.y = p ? p.y : 0
          changed = true
        }
      }
      return changed
    }

    /**
     * 自动重建镜像关系。
     *
     * 背景：第 2 版的「另存为新工作树」是纯拷贝，节点 id 全部保留但两边独立。
     * 第 3 版要两边同步，可那些早就分出去的树没有 mirror 字段 ——
     * 用户会发现「我分出去的树根本不同步」，等于需求没做。
     *
     * 判定规则（宁可错过也不要错配）：
     *   1. 只处理没有 mirror、非空、单根、根是真空根的树
     *   2. 在别的树里找同 id 的节点，它的子树必须**包含**本树的全部节点
     *      （不要求相等：用户可能在原树里后来又加了新节点）
     *   3. 本树的节点数 / 对方子树节点数 >= 0.5，避免一个 1 节点树
     *      误配到大树的某个深层节点上
     *   4. 多个候选时选「最贴近」的（对方子树最小的那个）
     *
     * 节点 id 是随机串，两棵不相干的树撞上同一个根 id 且子树覆盖的概率
     * 可以忽略，所以这个启发式是安全的。
     */
    function rebuildMirrors(doc) {
      if (!doc || !Array.isArray(doc.trees) || doc.trees.length < 2) return false
      let changed = false
      const claimed = new Set() // 已被认领的「源树/根节点」
      // 小树先处理，避免大子树抢走本该给别的小树的匹配
      const order = doc.trees.slice().sort(
        (a, b) => Object.keys(a.nodes).length - Object.keys(b.nodes).length,
      )
      for (const tree of order) {
        if (tree.mirror) continue
        const ids = Object.keys(tree.nodes)
        if (!ids.length) continue
        if (tree.roots.length !== 1) continue
        const rootId = tree.roots[0]
        if (!tree.nodes[rootId]) continue
        if (tree.nodes[rootId].parent) continue
        const idSet = new Set(ids)

        let best = null
        for (const other of doc.trees) {
          if (other.id === tree.id) continue
          if (!other.nodes[rootId]) continue
          const key = other.id + '/' + rootId
          if (claimed.has(key)) continue
          const sub = collectSubtree(other, rootId, [])
          // 对方的子树必须包含本树所有节点
          if (sub.length < ids.length) continue
          if (!sub.every((id) => idSet.has(id) || other.nodes[id])) continue
          const covers = ids.every((id) => sub.indexOf(id) !== -1)
          if (!covers) continue
          // 规模要相近，避免把小树挂到大树的深层节点上
          if (ids.length / sub.length < 0.5) continue
          if (!best || sub.length < best.size) best = { tree: other, size: sub.length, key }
        }
        if (!best) continue

        tree.mirror = { treeId: best.tree.id, nodeId: rootId }
        if (!tree.parentTreeId) tree.parentTreeId = best.tree.id
        claimed.add(best.key)
        changed = true
      }
      return changed
    }

    /**
     * 被折叠起来的节点 id 集合：只要有任何一个祖先 collapsed，它就不该画出来。
     * 传 visibleOnly=true 时不返回隐藏节点，用于铺满画面和统计。
     */
    function hiddenSet(tree) {
      const hidden = new Set()
      if (!tree) return hidden
      const sweep = (id, depth) => {
        if (depth > 500) return
        const node = tree.nodes[id]
        if (!node) return
        for (const child of node.children) {
          if (hidden.has(child)) continue
          hidden.add(child)
          sweep(child, depth + 1)
        }
      }
      for (const node of Object.values(tree.nodes)) {
        if (node.collapsed && Array.isArray(node.children) && node.children.length) {
          sweep(node.id, 0)
        }
      }
      return hidden
    }

    function boundsOf(tree, hidden) {
      let minX = 0
      let maxX = 0
      let minY = 0
      let maxY = 0
      let first = true
      if (!tree) return { minX, maxX, minY, maxY }
      for (const node of Object.values(tree.nodes)) {
        if (typeof node.x !== 'number' || typeof node.y !== 'number') continue
        if (hidden && hidden.has(node.id)) continue
        const size = nodeSize(node)
        const l = node.x - size.w / 2
        const r = node.x + size.w / 2
        const t = node.y - size.h / 2
        const b = node.y + size.h / 2
        if (first) {
          minX = l
          maxX = r
          minY = t
          maxY = b
          first = false
        } else {
          minX = Math.min(minX, l)
          maxX = Math.max(maxX, r)
          minY = Math.min(minY, t)
          maxY = Math.max(maxY, b)
        }
      }
      return { minX, maxX, minY, maxY }
    }

    // ------------------------------------------------------------ 自绘 tooltip
    //
    // 为什么不用原生 title：
    // 原生 title 的提示框由浏览器绘制在窗口最上层，和我们的固定定位层
    // （全屏面板 z-index、菜单 z-index:10000）会打架，表现为
    // 「先闪出一个黑色空框，文字要等下一次 hover 才出来」。
    // 这是浏览器合成层的竞态，改 CSS 治不好，只能自己画。
    //
    // 用法：给元素加 data-tip="文本"，自动显示；不用改 onClick 等任何逻辑。

    const TIP_ATTR = 'data-tip'
    let tipEl = null

    function ensureTipEl() {
      if (tipEl && tipEl.isConnected) return tipEl
      tipEl = document.createElement('div')
      tipEl.className = 'wt-tip'
      tipEl.setAttribute('role', 'tooltip')
      document.body.appendChild(tipEl)
      return tipEl
    }

    function showTip(target) {
      const text = target.getAttribute(TIP_ATTR)
      if (!text) return
      const el = ensureTipEl()
      el.textContent = text
      // 必须用 visibility 而不是 display 来做「先测量再定位」：
      // display:none → block 的同一帧里 offsetWidth 可能还是 0（布局未刷新），
      // 会导致提示框定位在 (-9999,-9999) 并且尺寸为 0。
      el.style.visibility = 'hidden'
      el.style.display = 'block'
      el.style.left = '0px'
      el.style.top = '0px'
      const tw = el.offsetWidth
      const th = el.offsetHeight
      const rect = target.getBoundingClientRect()
      let left = rect.left + rect.width / 2 - tw / 2
      let top = rect.bottom + 7
      // 贴边时往回收，别跑出屏幕
      const vw = window.innerWidth || 800
      const vh = window.innerHeight || 600
      if (left < 6) left = 6
      if (left + tw > vw - 6) left = vw - 6 - tw
      // 下方放不下就翻到上方
      if (top + th > vh - 6) top = rect.top - th - 7
      if (top < 6) top = 6
      el.style.left = Math.round(left) + 'px'
      el.style.top = Math.round(top) + 'px'
      el.style.visibility = 'visible'
    }

    function hideTip() {
      if (tipEl && tipEl.isConnected) {
        tipEl.style.display = 'none'
        tipEl.style.visibility = 'hidden'
      }
      tipEl = null
    }

    /**
     * 全局接管提示：用事件委托，任何带 data-tip 的元素都能用。
     * 只挂一次（模块级），不随组件重渲染重复注册。
     */
    function installTipDelegation() {
      if (installTipDelegation.done) return
      installTipDelegation.done = true
      let timer = null
      const onOver = (event) => {
        const target = event.target
        if (!target || typeof target.closest !== 'function') return
        const el = target.closest('[' + TIP_ATTR + ']')
        if (!el) return
        if (timer) clearTimeout(timer)
        // 稍微延迟，避免快速划过时闪个不停
        timer = setTimeout(() => showTip(el), 380)
      }
      const onOut = (event) => {
        const target = event.target
        if (!target || typeof target.closest !== 'function') return
        if (!target.closest('[' + TIP_ATTR + ']')) return
        if (timer) clearTimeout(timer)
        timer = null
        hideTip()
      }
      const onDown = () => {
        if (timer) clearTimeout(timer)
        timer = null
        hideTip()
      }
      const onScroll = () => hideTip()
      document.addEventListener('mouseover', onOver, true)
      document.addEventListener('mouseout', onOut, true)
      document.addEventListener('mousedown', onDown, true)
      document.addEventListener('wheel', onScroll, true)
      window.addEventListener('blur', onDown)
    }

    /** 聊天气泡图标：用来表示「这个节点关联了一段对话」。 */
    function ChatGlyph({ size }) {
      const s = size || 13
      return h(
        'svg',
        {
          width: s,
          height: s,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        // 气泡主体（带左下小尾巴）
        h('path', { d: 'M13.2 8.4c0 2.4-2.3 4.4-5.2 4.4-.6 0-1.2-.1-1.7-.2L3 14.2l.8-2.4C2.7 10.9 2 9.8 2 8.4 2 6 4.3 4 7.2 4s6 2 6 4.4z' }),
        // 三个点，暗示「对话内容」
        h('path', { d: 'M6.1 8.4h.01M8 8.4h.01M9.9 8.4h.01' }),
      )
    }

    // ------------------------------------------------------------ 图标

    function TreeGlyph({ size }) {
      const s = size || 16
      return h(
        'svg',
        {
          width: s,
          height: s,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        h('path', { d: 'M8 3v10' }),
        h('path', { d: 'M8 6h4.2' }),
        h('path', { d: 'M8 9.4H3.8' }),
        h('circle', { cx: 8, cy: 2.4, r: 1.2 }),
        h('circle', { cx: 8, cy: 13.4, r: 1.2 }),
        h('circle', { cx: 13.2, cy: 6, r: 1.2 }),
        h('circle', { cx: 2.8, cy: 9.4, r: 1.2 }),
      )
    }

    // ------------------------------------------------------------ 行内编辑框

    /**
     * 节点文字编辑框。用 textarea 而不是 input，这样节点内可以有多行文字：
     * - Shift+Enter / Ctrl+Enter / Alt+Enter 换行
     * - Enter 提交
     * - Esc 取消
     * - 失焦提交
     * 高度跟着内容长，不会出现内部滚动条。
     */
    function EditBox({ initial, placeholder, onCommit, onCancel, multiline }) {
      const ref = useRef(null)
      const settled = useRef(false)
      const multi = multiline !== false

      useEffect(() => {
        const el = ref.current
        if (el) {
          el.focus()
          el.select()
          sizeToContent(el)
        }
      }, [])

      const settle = (fn, value) => {
        if (settled.current) return
        settled.current = true
        fn(value)
      }

      const sizeToContent = (el) => {
        if (!el || el.tagName !== 'TEXTAREA') return
        el.style.height = 'auto'
        el.style.height = Math.max(el.scrollHeight, LINE_H + 4) + 'px'
      }

      if (!multi) {
        return h('input', {
          ref,
          className: 'wt-input',
          defaultValue: initial || '',
          placeholder: placeholder || '要做什么？',
          spellCheck: false,
          onMouseDown: (event) => event.stopPropagation(),
          onKeyDown(event) {
            event.stopPropagation()
            if (event.key === 'Enter') {
              event.preventDefault()
              settle(onCommit, event.currentTarget.value)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              settle(onCancel, undefined)
            }
          },
          onBlur(event) {
            settle(onCommit, event.currentTarget.value)
          },
        })
      }

      return h('textarea', {
        ref,
        className: 'wt-input wt-textarea',
        defaultValue: initial || '',
        placeholder: placeholder || '要做什么？\nShift+Enter 换行',
        spellCheck: false,
        rows: 1,
        onMouseDown: (event) => event.stopPropagation(),
        onInput(event) {
          sizeToContent(event.currentTarget)
        },
        onKeyDown(event) {
          event.stopPropagation()
          const withMod = event.shiftKey || event.ctrlKey || event.metaKey || event.altKey
          if (event.key === 'Enter' && !withMod) {
            // 裸 Enter 提交；组合键 Enter 留给换行（交给 textarea 自己插 \n）。
            event.preventDefault()
            settle(onCommit, event.currentTarget.value)
            return
          }
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            // Ctrl/Cmd+Enter 也当作提交，顺手一点。
            event.preventDefault()
            settle(onCommit, event.currentTarget.value)
            return
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            settle(onCancel, undefined)
          }
        },
        onBlur(event) {
          settle(onCommit, event.currentTarget.value)
        },
      })
    }

    // ------------------------------------------------------------ 样式

    const CSS = [
      /* 菜单是渲染在 .wt-root 外面的兄弟节点（React 需要它在 DOM 顶层才能
         盖住画布），所以主题变量必须在这两个选择器上都声明一遍，
         否则 .wt-menu 里的 var(--wt-panel) 全部失效 —— 表现就是菜单背景透明。 */
      '.wt-root,.wt-menu{',
      '  --wt-fg:var(--dsw-text-primary,#e6e6e9);',
      '  --wt-dim:var(--dsw-text-secondary,#8b8d95);',
      '  --wt-line:var(--dsw-border,rgba(127,127,127,.22));',
      '  --wt-hover:var(--dsw-bg-hover,rgba(127,127,127,.10));',
      '  --wt-panel:var(--dsw-bg-elevated,var(--dsw-bg-panel,#232428));',
      '  --wt-bg:var(--dsw-bg,var(--dsw-bg-panel,#1b1c1f));',
      '  --wt-blue:#4d6bfe;',
      '  --wt-green:#2f9e5b;',
      '  --wt-red:#e05252;',
      '  --wt-danger:var(--dsw-alias-state-error-primary,#e5484d);',
      /* 注意：浮层阴影**不要**抽成一个共用变量。
         大菜单（几百 px 高）和鼠标提示框（二十几 px 高）需要不同量级的阴影，
         套同一个值会让小提示框糊成一大团黑晕。各自按自己的尺寸定。 */
      '  color:var(--wt-fg)}',
      '.wt-root{display:flex;flex-direction:column;height:100%;min-height:0;',
      '  --wt-canvas:color-mix(in srgb, #7c8496 7%, var(--wt-bg));',
      '  --wt-dot:color-mix(in srgb, #7c8496 26%, transparent);',
      '  font-size:13px}',
      /* 全屏功能已交给 DSH 自带的右侧栏全屏按钮，这里不再重复实现。
         下面两个类先留着（老版本可能还在引用），但已经没有入口了。 */
      /* 自绘 tooltip：和原生 title 说再见。
         ★ 它挂在 document.body 上（不在 .wt-root 里），所以这里必须
           自己写死颜色 —— var(--wt-panel) 在这里取不到值，
           会退化成透明背景（菜单踩过同一个坑）。 */
      '.wt-tip{position:fixed;z-index:10001;display:none;max-width:260px;',
      '  padding:5px 9px;border-radius:6px;font-size:11.5px;line-height:1.5;',
      '  color:#e6e6e9;background:#2b2c31;',
      '  border:1px solid rgba(255,255,255,.16);',
      /* ★ 阴影必须按「表面尺寸」来定，不能和 400px 高的大菜单套同一个值。
         34px 模糊半径放在 29px 高的小提示框上，阴影面积比框本身还大，
         看起来就是一大团黑晕（用户截图确认过）。
         这里用小得多的模糊 + 更低的浓度，观感才和菜单一致。 */
      '  box-shadow:0 3px 9px rgba(0,0,0,.28),0 1px 3px rgba(0,0,0,.22);',
      '  pointer-events:none;white-space:pre-wrap;word-break:break-word}',
      '.wt-top{display:flex;align-items:center;gap:5px;padding:7px 8px;',
      '  border-bottom:1px solid var(--wt-line);flex:none}',
      '.wt-proj{height:24px;min-width:0;flex:1;border:1px solid var(--wt-line);border-radius:6px;',
      '  background:transparent;color:var(--wt-fg);font-size:12px;padding:0 6px;outline:none;',
      '  cursor:pointer;display:flex;align-items:center;gap:6px;font-family:inherit}',
      '.wt-proj:hover{background:var(--wt-hover)}',
      '.wt-proj-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;',
      '  white-space:nowrap;text-align:left}',
      '.wt-caret{flex:none;font-size:9px;color:var(--wt-dim);line-height:1}',
      '.wt-btn{height:24px;padding:0 7px;border:1px solid var(--wt-line);border-radius:6px;',
      '  background:transparent;color:var(--wt-fg);font-size:12px;cursor:pointer;',
      '  white-space:nowrap;flex:none;line-height:1}',
      '.wt-btn:hover{background:var(--wt-hover)}',
      '.wt-btn:disabled{opacity:.38;cursor:default}',
      '.wt-btn.primary{border-color:color-mix(in srgb,var(--wt-blue) 55%,transparent);',
      '  background:color-mix(in srgb,var(--wt-blue) 14%,transparent)}',
      '.wt-btn.icon{width:24px;padding:0;display:inline-flex;align-items:center;',
      '  justify-content:center;font-size:14px}',
      '.wt-zoom{flex:none;width:38px;text-align:center;font-size:11px;color:var(--wt-dim);',
      '  font-family:var(--dsw-font-mono,ui-monospace,monospace)}',
      '.wt-canvas{position:relative;flex:1;min-height:0;overflow:hidden;cursor:grab;',
      '  background-color:var(--wt-canvas);',
      '  background-image:radial-gradient(circle at 1px 1px,var(--wt-dot) 1px,transparent 0);',
      '  background-size:20px 20px}',
      '.wt-canvas.panning{cursor:grabbing}',
      '.wt-world{position:absolute;left:0;top:0;transform-origin:0 0;',
      '  will-change:transform;pointer-events:none}',
      '.wt-edges{position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible;',
      '  pointer-events:none}',
      '.wt-edge{fill:none;stroke:color-mix(in srgb,var(--wt-dim) 55%,transparent);',
      '  stroke-width:1.4}',
      '.wt-edge.onpath{stroke:var(--wt-blue);stroke-width:2}',
      /* 连线上的断开按钮：靠 hover 热区带出来，不直接常显，避免误点 */
      '.wt-edge-cut{position:absolute;width:18px;height:18px;border-radius:50%;',
      '  display:flex;align-items:center;justify-content:center;',
      '  font-size:12px;line-height:1;cursor:pointer;z-index:7;',
      '  color:var(--wt-danger);background:var(--wt-panel);',
      '  border:1px solid color-mix(in srgb,var(--wt-danger) 50%,transparent);',
      '  box-shadow:0 2px 6px rgba(0,0,0,.3);pointer-events:none;',
      '  opacity:0;transform:scale(.7);transition:opacity .12s,transform .12s}',
      '.wt-edge-cut.show{opacity:1;transform:scale(1);pointer-events:auto}',
      '.wt-edge-cut:hover{background:var(--wt-danger);color:#fff}',
      /* 连线的悬停热区：透明、够大，让鼠标容易靠近 */
      '.wt-edge-hit{position:absolute;width:44px;height:44px;border-radius:50%;',
      '  z-index:6;pointer-events:auto}',
      /* 节点上方的「改父节点」按钮 */
      '.wt-reparent{position:absolute;left:50%;top:-9px;transform:translateX(-50%) scale(.85);',
      '  width:17px;height:17px;border-radius:50%;cursor:pointer;z-index:6;opacity:0;',
      '  border:1px solid color-mix(in srgb,var(--wt-blue) 50%,transparent);',
      '  background:var(--wt-panel);color:var(--wt-blue);font-size:10px;line-height:15px;',
      '  text-align:center;pointer-events:auto;transition:opacity .1s,transform .1s;',
      '  display:flex;align-items:center;justify-content:center;font-weight:700}',
      '.wt-node:hover .wt-reparent{opacity:1;transform:translateX(-50%) scale(1)}',
      '.wt-reparent:hover{background:var(--wt-blue);color:#fff}',
      /* 连线模式：按钮常显 + 节点加虚线轮廓，提示「现在点谁就是挂到谁下面」 */
      '.wt-reparent.active{opacity:1;transform:translateX(-50%) scale(1);',
      '  background:var(--wt-blue);color:#fff}',
      '.wt-root.wt-linking .wt-node{outline:1px dashed color-mix(in srgb,var(--wt-blue) 55%,transparent);',
      '  outline-offset:3px;cursor:crosshair}',
      '.wt-root.wt-linking .wt-canvas{cursor:crosshair}',
      '.wt-node{position:absolute;box-sizing:border-box;display:flex;align-items:center;',
      '  padding:7px 10px;border-radius:9px;cursor:pointer;user-select:none;pointer-events:auto;',
      '  border:1px solid color-mix(in srgb,var(--wt-blue) 34%,transparent);',
      '  background:color-mix(in srgb,var(--wt-blue) 9%,var(--wt-panel));color:var(--wt-fg);',
      '  box-shadow:0 1px 3px rgba(0,0,0,.10);',
      '  transition:box-shadow .15s,border-color .15s,background .15s}',
      '.wt-node:hover{border-color:color-mix(in srgb,var(--wt-blue) 60%,transparent);',
      '  box-shadow:0 2px 8px rgba(0,0,0,.16)}',
      '.wt-node.sel{border-color:var(--wt-blue);',
      '  box-shadow:0 0 0 3px color-mix(in srgb,var(--wt-blue) 22%,transparent)}',
      /* 选中节点的整棵子树：浅蓝底色提示「这些都属于它」 */
      '.wt-node.sub{border-color:color-mix(in srgb,var(--wt-blue) 62%,transparent);',
      '  background:color-mix(in srgb,var(--wt-blue) 22%,var(--wt-panel));',
      '  box-shadow:0 0 0 2px color-mix(in srgb,var(--wt-blue) 26%,transparent),',
      '    0 2px 10px rgba(0,0,0,.14)}',
      '.wt-node.sub.sel{box-shadow:0 0 0 3px color-mix(in srgb,var(--wt-blue) 34%,transparent),',
      '    0 2px 10px rgba(0,0,0,.16)}',
      '.wt-node.done{border-color:color-mix(in srgb,var(--wt-green) 62%,transparent);',
      '  background:color-mix(in srgb,var(--wt-green) 20%,var(--wt-panel));',
      '  box-shadow:0 0 0 1px color-mix(in srgb,var(--wt-green) 30%,transparent),',
      '    0 0 12px color-mix(in srgb,var(--wt-green) 42%,transparent)}',
      '.wt-node.done.sub{background:color-mix(in srgb,var(--wt-green) 20%,var(--wt-panel));',
      '  box-shadow:0 0 0 2px color-mix(in srgb,var(--wt-blue) 30%,transparent),',
      '    0 0 12px color-mix(in srgb,var(--wt-green) 38%,transparent)}',
      '.wt-node.done:hover{box-shadow:0 0 0 1px color-mix(in srgb,var(--wt-green) 42%,transparent),',
      '    0 0 17px color-mix(in srgb,var(--wt-green) 58%,transparent)}',
      '.wt-node.empty{color:var(--wt-dim);font-style:italic}',
      /* ★ 孤节点：没有任何父子连接，也不属于任何树根的子级。
         它表示「先记下来，还没想好归到哪」。
         用红色边框 + 淡红底 + 左侧红色竖条，一眼能看出来。 */
      '.wt-node.orphan{border-color:color-mix(in srgb,var(--wt-red) 70%,transparent);',
      '  background:color-mix(in srgb,var(--wt-red) 13%,var(--wt-panel));',
      '  box-shadow:0 1px 3px rgba(0,0,0,.10),',
      '    inset 3px 0 0 0 var(--wt-red)}',
      '.wt-node.orphan:hover{border-color:var(--wt-red);',
      '  box-shadow:0 2px 8px rgba(0,0,0,.16),inset 3px 0 0 0 var(--wt-red)}',
      '.wt-node.orphan.sel{box-shadow:0 0 0 3px color-mix(in srgb,var(--wt-red) 26%,transparent),',
      '    inset 3px 0 0 0 var(--wt-red)}',
      '.wt-node.orphan .wt-reparent{',
      '  border-color:color-mix(in srgb,var(--wt-red) 60%,transparent);color:var(--wt-red)}',
      '.wt-node.orphan .wt-reparent:hover{background:var(--wt-red);color:#fff}',
      '.wt-node.dragging{box-shadow:0 4px 14px rgba(0,0,0,.22);opacity:.95;',
      '  cursor:grabbing;z-index:5}',
      /* 多行文字：行由用户自己敲 \n 决定，不自动折行。
         超出行数上限才裁。白色-space:pre ⇒ 一行就是一行，宽度不够就裁尾部。 */
      '.wt-label{flex:1;min-width:0;overflow:hidden;line-height:18px;',
      '  white-space:pre}',
      /* 折叠按钮：跟 ＋ / × 一样悬浮，位置在节点正下方 */
      '.wt-fold{position:absolute;left:50%;bottom:-9px;transform:translateX(-50%) scale(.85);',
      '  width:17px;height:17px;border-radius:50%;cursor:pointer;z-index:6;opacity:0;',
      '  border:1px solid color-mix(in srgb,var(--wt-blue) 50%,transparent);',
      '  background:var(--wt-panel);color:var(--wt-blue);font-size:12px;line-height:15px;',
      '  text-align:center;pointer-events:auto;transition:opacity .1s,transform .1s;',
      '  display:flex;align-items:center;justify-content:center;font-weight:600}',
      '.wt-node:hover .wt-fold{opacity:1;transform:translateX(-50%) scale(1)}',
      /* 折叠状态下常显，这样一眼能看出这里有东西被收起来了 */
      '.wt-node.folded .wt-fold{opacity:1;transform:translateX(-50%) scale(1);',
      '  background:var(--wt-blue);color:#fff;border-color:var(--wt-blue)}',
      '.wt-fold:hover{background:var(--wt-blue);color:#fff}',
      /* 折叠时节点右下角标出被藏起来的数量 */
      '.wt-fold-cnt{position:absolute;left:50%;bottom:-9px;transform:translateX(12px);',
      '  min-width:12px;height:12px;padding:0 2px;border-radius:6px;',
      '  background:color-mix(in srgb,var(--wt-blue) 80%,var(--wt-panel));color:#fff;',
      '  font-size:9px;line-height:12px;text-align:center;opacity:0;pointer-events:none;',
      '  transition:opacity .1s}',
      '.wt-node.folded:hover .wt-fold-cnt{opacity:1}',
      /* ★ 关联对话按钮。
         设计要求：不管节点是「未完成蓝」「已完成绿」还是「孤节点红」，
         这个按钮都必须一眼看见、一眼知道是「跳到对话」。
         做法：**不跟随节点配色**，永远用同一种实心蓝底 + 白色气泡图标。
         实心色块在浅底的蓝/绿/红节点上都是最强的对比，
         再加一圈半透明白描边把它和节点底色隔开。 */
      '.wt-link{flex:none;margin-left:7px;width:24px;height:24px;border-radius:7px;',
      '  cursor:pointer;position:relative;display:inline-flex;align-items:center;',
      '  justify-content:center;color:#fff;',
      '  background:linear-gradient(180deg,#6d87ff,#4d6bfe);',
      '  border:1px solid rgba(255,255,255,.35);',
      '  box-shadow:0 1px 4px rgba(0,0,0,.32),0 0 0 1px rgba(0,0,0,.06);',
      '  transition:transform .13s,box-shadow .13s,filter .13s}',
      '.wt-link:hover{transform:scale(1.12);filter:brightness(1.12);',
      '  box-shadow:0 3px 10px rgba(77,107,254,.6),0 0 0 1px rgba(255,255,255,.4)}',
      '.wt-link:active{transform:scale(.97)}',
      '.wt-link svg{display:block;pointer-events:none}',
      /* 多个关联时的小数字角标 */
      '.wt-link .cnt{position:absolute;right:-5px;top:-5px;min-width:12px;height:12px;',
      '  border-radius:6px;background:#fff;color:var(--wt-blue);font-size:9px;line-height:12px;',
      '  text-align:center;padding:0 2px;font-weight:700;',
      '  box-shadow:0 0 0 1.5px var(--wt-blue)}',
      /* 绿节点 / 红节点上再补一层外发光，进一步拉开对比 */
      '.wt-node.done .wt-link{box-shadow:0 1px 4px rgba(0,0,0,.32),',
      '    0 0 0 1.5px rgba(47,158,91,.5)}',
      '.wt-node.orphan .wt-link{box-shadow:0 1px 4px rgba(0,0,0,.32),',
      '    0 0 0 1.5px rgba(224,82,82,.55)}',
      '.wt-add{position:absolute;right:-9px;bottom:-9px;width:17px;height:17px;',
      '  border-radius:50%;border:1px solid color-mix(in srgb,var(--wt-blue) 55%,transparent);',
      '  background:var(--wt-panel);color:var(--wt-blue);font-size:12px;line-height:15px;',
      '  text-align:center;cursor:pointer;z-index:6;opacity:0;',
      '  transition:opacity .1s,transform .1s;transform:scale(.85);pointer-events:auto}',
      '.wt-node:hover .wt-add{opacity:1;transform:scale(1)}',
      '.wt-add:hover{background:var(--wt-blue);color:#fff}',
      '.wt-del{position:absolute;right:-9px;top:-9px;width:17px;height:17px;',
      '  border-radius:50%;border:1px solid color-mix(in srgb,var(--wt-danger) 55%,transparent);',
      '  background:var(--wt-panel);color:var(--wt-danger);font-size:13px;line-height:14px;',
      '  text-align:center;cursor:pointer;z-index:6;opacity:0;',
      '  transition:opacity .1s,transform .1s;transform:scale(.85);pointer-events:auto}',
      '.wt-node:hover .wt-del{opacity:1;transform:scale(1)}',
      '.wt-del:hover{background:var(--wt-danger);color:#fff}',
      '.wt-input{flex:1;min-width:0;border:1px solid var(--wt-blue);',
      '  border-radius:4px;background:var(--wt-panel);color:var(--wt-fg);font:inherit;',
      '  font-size:13px;padding:1px 4px;outline:none;line-height:18px}',
      '.wt-input:not(.wt-textarea){height:21px}',
      '.wt-textarea{resize:none;overflow:hidden;display:block;',
      '  font-family:inherit;min-height:20px}',
      '.wt-empty{position:absolute;inset:0;display:flex;align-items:center;',
      '  justify-content:center;flex-direction:column;gap:9px;color:var(--wt-dim);',
      '  font-size:12px;text-align:center;line-height:1.9;padding:0 16px}',
      '.wt-foot{display:flex;align-items:center;gap:8px;padding:5px 8px;',
      '  border-top:1px solid var(--wt-line);font-size:10.5px;color:var(--wt-dim);',
      '  flex:none;min-height:20px;overflow:hidden;white-space:nowrap}',
      '.wt-foot .err{color:var(--wt-danger);overflow:hidden;text-overflow:ellipsis}',
      '.wt-banner{display:flex;align-items:center;gap:6px;padding:6px 8px;font-size:11px;',
      '  flex:none;border-bottom:1px solid color-mix(in srgb,var(--wt-danger) 50%,transparent);',
      '  background:color-mix(in srgb,var(--wt-danger) 10%,transparent)}',
      /* 菜单底：同一主题色叠 4 层，半透明主题也能被叠到接近不透明，
          同时保持色相一致（比硬编码一个纯色更稳）。 */
      '.wt-menu{position:fixed;z-index:10000;min-width:150px;padding:4px;border-radius:8px;',
      '  background:var(--wt-panel);',
      '  background-image:linear-gradient(var(--wt-panel),var(--wt-panel)),',
      '    linear-gradient(var(--wt-panel),var(--wt-panel)),',
      '    linear-gradient(var(--wt-panel),var(--wt-panel)),',
      '    linear-gradient(var(--wt-panel),var(--wt-panel));',
      '  border:1px solid color-mix(in srgb,var(--wt-fg) 24%,transparent);',
      '  font-size:12px;box-shadow:0 12px 34px rgba(0,0,0,.55),0 2px 6px rgba(0,0,0,.4)}',
      '.wt-menu-scroll{max-height:min(62vh,420px);overflow-y:auto;',
      '  display:flex;flex-direction:column;gap:1px;min-height:0}',
      '.wt-menu-title{padding:5px 8px 4px;font-size:10.5px;color:var(--wt-dim);',
      '  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:none}',
      '.wt-menu-item{display:flex;align-items:center;gap:7px;height:26px;padding:0 8px;',
      '  border-radius:5px;cursor:pointer;white-space:nowrap;color:var(--wt-fg);',
      '  background:transparent;border:none;width:100%;text-align:left;',
      '  font:inherit;font-size:12px;flex:none}',
      '.wt-menu-item:hover{background:var(--wt-hover)}',
      '.wt-menu-item.current{background:color-mix(in srgb,var(--wt-blue) 16%,transparent)}',
      '.wt-menu-item.disabled{opacity:.42;cursor:default;pointer-events:none}',
      '.wt-menu-item.danger{color:var(--wt-danger)}',
      '.wt-menu-item.danger:hover{background:color-mix(in srgb,var(--wt-danger) 16%,transparent)}',
      '.wt-menu-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;',
      '  white-space:nowrap;text-align:left}',
      '.wt-menu-item .sub{flex:none;font-size:10px;color:var(--wt-dim);',
      '  max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.wt-menu-item .key{margin-left:auto;font-size:10px;color:var(--wt-dim);',
      '  font-family:var(--dsw-font-mono,ui-monospace,monospace)}',
      '.wt-menu-sep{height:1px;margin:4px 2px;background:var(--wt-line)}',
      /* 工作树分级列表：缩进 + 折叠箭头 + 同步角标 */
      '.wt-tree-row{gap:2px}',
      '.wt-tree-caret{flex:none;width:14px;height:14px;line-height:14px;text-align:center;',
      '  font-size:9px;color:var(--wt-dim);border-radius:3px;cursor:pointer}',
      '.wt-tree-caret.empty{cursor:default;opacity:0}',
      '.wt-tree-caret:not(.empty):hover{background:var(--wt-hover);color:var(--wt-fg)}',
      '.wt-tree-indent{flex:none}',
      '.wt-tree-badge{flex:none;font-size:10px;color:var(--wt-blue);',
      '  padding:0 3px;border-radius:3px;background:color-mix(in srgb,var(--wt-blue) 16%,transparent)}',
      /* 剪贴板提示条 */
      '.wt-clip{display:flex;align-items:center;gap:6px;padding:4px 8px;font-size:10.5px;',
      '  flex:none;color:var(--wt-dim);border-top:1px solid var(--wt-line);',
      '  background:color-mix(in srgb,var(--wt-blue) 8%,transparent)}',
    ].join('\n')

    // ------------------------------------------------------------ 全局单例 store
    //
    // ★ 为什么要这个东西：
    // 右侧栏面板是 per-session 的 —— 每个对话各挂一个组件实例。
    // 如果每个实例自己 fetch、自己存 rev、自己保存，就会出现：
    //   对话 A 打开面板 → 载入 doc，rev=5
    //   对话 B 打开面板 → 也载入 doc，rev=5
    //   B 里改了一下 → POST rev=5 → 服务器 rev=6
    //   A 里再改 → POST rev=5 → 409 冲突 →「另一处改过，本次没保存」
    // 但用户从头到尾只想要一份工作树。
    //
    // 所以 doc / rev / 保存 / 撤销栈 / 剪贴板 / 全屏，全部提到模块级，
    // 所有实例共享同一份；组件只是这个 store 的订阅者。

    const STORE = {
      doc: null,
      rev: 0,
      phase: 'loading',
      error: '',
      conflict: false,
      saving: false,
      undo: [],
      clip: null,
      // 载入进行中标记，避免多个实例同时 load
      loading: null,
      listeners: new Set(),
      saveTimer: null,
      refCount: 0,
    }

    // ------------------------------------------------------------ 操作日志
    //
    // 为什么要有这个东西：
    // 用户带着 bug 来找我时说「我刚才测了几下，A 节点位置不对」——
    // 而我看不到他做了什么。撤销栈只在内存里，刷新就没。
    //
    // 这不是给用户看的功能，是**排查工具**：
    //   - 环形缓冲，最多留 300 条，不占内存
    //   - 每次 commit 记一条：操作名、前后差异（新增/删除/改文字/换父/移动）
    //   - 挂在 window.__WT_LOG__ 上，浏览器控制台随时可看 / 可导出
    //   - window.__WT_LOG_ON__ 控制开关（默认开，因为开销很小）
    //
    // 用法（F12 控制台）：
    //   __WT_LOG__()            看全部
    //   __WT_LOG__({tail:20})   看最近 20 条
    //   __WT_LOG_JSON__()       导出成 JSON 字符串，可以贴给我
    //   __WT_LOG_CLEAR__()      清空

    const LOG_MAX = 300
    const LOG = []

    function logNodeBrief(node) {
      if (!node) return null
      return {
        id: node.id,
        text: String(node.text || '').slice(0, 40),
        parent: node.parent || null,
        x: typeof node.x === 'number' ? Math.round(node.x) : null,
        y: typeof node.y === 'number' ? Math.round(node.y) : null,
        done: Boolean(node.done),
        links: Array.isArray(node.links) ? node.links.length : 0,
      }
    }

    /** 对比前后两份 doc，算出这次操作改了什么。 */
    function diffDocs(before, after) {
      if (!before || !after) return { note: '文档为空' }
      const bTrees = new Map((before.trees || []).map((t) => [t.id, t]))
      const aTrees = new Map((after.trees || []).map((t) => [t.id, t]))
      const out = {}
      // 树级变化
      const addedTrees = [...aTrees.keys()].filter((id) => !bTrees.has(id))
      const removedTrees = [...bTrees.keys()].filter((id) => !aTrees.has(id))
      if (addedTrees.length) {
        out.treesAdded = addedTrees.map((id) => ({
          id, name: aTrees.get(id).name, parentTreeId: aTrees.get(id).parentTreeId || null,
        }))
      }
      if (removedTrees.length) {
        out.treesRemoved = removedTrees.map((id) => ({ id, name: bTrees.get(id).name }))
      }

      // 节点级变化（跨所有树）
      const added = []
      const removed = []
      const textChanged = []
      const parentChanged = []
      const moved = []
      const linksChanged = []
      const doneChanged = []

      for (const [tid, at] of aTrees) {
        const bt = bTrees.get(tid)
        const an = at.nodes || {}
        const bn = (bt && bt.nodes) || {}
        for (const id of Object.keys(an)) {
          const a = an[id]
          const b = bn[id]
          if (!b) { added.push({ tree: at.name, ...logNodeBrief(a) }); continue }
          if (String(a.text || '') !== String(b.text || '')) {
            textChanged.push({ tree: at.name, id, from: String(b.text || '').slice(0, 40), to: String(a.text || '').slice(0, 40) })
          }
          if ((a.parent || null) !== (b.parent || null)) {
            const nameOf = (pid) => (pid && an[pid] ? String(an[pid].text || '').slice(0, 20) : null)
            parentChanged.push({
              tree: at.name, id, text: String(a.text || '').slice(0, 20),
              from: { id: b.parent || null, text: nameOf(b.parent) },
              to: { id: a.parent || null, text: nameOf(a.parent) },
            })
          }
          if (Math.round(a.x) !== Math.round(b.x) || Math.round(a.y) !== Math.round(b.y)) {
            moved.push({
              tree: at.name, id, text: String(a.text || '').slice(0, 20),
              from: [Math.round(b.x), Math.round(b.y)], to: [Math.round(a.x), Math.round(a.y)],
            })
          }
          const bc = Array.isArray(b.links) ? b.links.length : 0
          const ac = Array.isArray(a.links) ? a.links.length : 0
          if (bc !== ac) linksChanged.push({ tree: at.name, id, text: String(a.text || '').slice(0, 20), from: bc, to: ac })
          if (Boolean(a.done) !== Boolean(b.done)) {
            doneChanged.push({ tree: at.name, id, text: String(a.text || '').slice(0, 20), done: Boolean(a.done) })
          }
        }
        for (const id of Object.keys(bn)) {
          if (!an[id]) removed.push({ tree: at.name, ...logNodeBrief(bn[id]) })
        }
      }

      if (added.length) out.added = added
      if (removed.length) out.removed = removed
      if (textChanged.length) out.textChanged = textChanged
      if (parentChanged.length) out.parentChanged = parentChanged
      if (moved.length) out.moved = moved
      if (linksChanged.length) out.linksChanged = linksChanged
      if (doneChanged.length) out.doneChanged = doneChanged
      return out
    }

    function wtLog(label, diff, extra) {
      if (typeof window === 'undefined') return
      if (window.__WT_LOG_OFF__ === true) return
      try {
        const entry = {
          t: new Date().toISOString(),
          label: label || '操作',
          ...(extra || {}),
          diff: diff || {},
        }
        LOG.push(entry)
        if (LOG.length > LOG_MAX) LOG.shift()
        // 同时在控制台打一行摘要，方便对着看
        const parts = []
        const d = entry.diff
        if (d.treesAdded) parts.push('新建树 ' + d.treesAdded.length)
        if (d.treesRemoved) parts.push('删除树 ' + d.treesRemoved.length)
        if (d.added) parts.push('新增节点 ' + d.added.length)
        if (d.removed) parts.push('删除节点 ' + d.removed.length)
        if (d.parentChanged) parts.push('换父 ' + d.parentChanged.length)
        if (d.textChanged) parts.push('改文字 ' + d.textChanged.length)
        if (d.moved) parts.push('移动 ' + d.moved.length)
        if (d.linksChanged) parts.push('关联变化 ' + d.linksChanged.length)
        if (d.doneChanged) parts.push('完成度 ' + d.doneChanged.length)
        console.info('[工作树] ' + entry.label + (parts.length ? ' · ' + parts.join(' · ') : ''))
      } catch (err) {
        console.warn('[工作树] 写日志失败', err)
      }
    }

    /** 控制台入口 */
    function installLogTools() {
      if (typeof window === 'undefined') return
      if (window.__WT_LOG__) return
      window.__WT_LOG__ = (opts) => {
        const tail = opts && typeof opts.tail === 'number' ? opts.tail : LOG.length
        const slice = LOG.slice(Math.max(0, LOG.length - tail))
        // 控制台里用 console.table 看得更清楚
        if (console.table) {
          console.table(slice.map((e) => ({
            时间: e.t.slice(11, 23),
            操作: e.label,
            变化: JSON.stringify(e.diff).slice(0, 120),
          })))
        }
        return slice
      }
      window.__WT_LOG_JSON__ = () => JSON.stringify(LOG, null, 2)
      window.__WT_LOG_CLEAR__ = () => { LOG.length = 0; console.info('[工作树] 日志已清空') }
      window.__WT_LOG_OFF__ = false
      console.info(
        '[工作树] 操作日志已就绪。控制台可用：\n' +
        '  __WT_LOG__()          查看全部（或 __WT_LOG__({tail:20}) 看最近 20 条）\n' +
        '  __WT_LOG_JSON__()     导出 JSON（贴给 AI 排查用）\n' +
        '  __WT_LOG_CLEAR__()    清空\n' +
        '  __WT_LOG_OFF__ = true 关闭记录',
      )
    }

    function emitStore() {
      for (const fn of Array.from(STORE.listeners)) {
        try {
          fn()
        } catch (err) {
          console.warn('[dsh-work-tree] store listener 出错:', err)
        }
      }
    }

    function setStore(patch) {
      Object.assign(STORE, patch)
      emitStore()
    }

    function subscribeStore(fn) {
      STORE.listeners.add(fn)
      return () => STORE.listeners.delete(fn)
    }

    /** 把 rev 对齐到最新，但不覆盖本地已有坐标（避免另一个面板刚载入就抹掉你的摆放）。 */
    async function storeLoad() {
      if (STORE.loading) return STORE.loading
      STORE.loading = (async () => {
        setStore({ phase: 'loading' })
        try {
          const res = await fetch(API, { cache: 'no-store' })
          if (!res.ok) throw new Error('HTTP ' + res.status)
          const payload = await res.json()
          const incoming = payload.doc
          let migrated = false
          if (incoming && Array.isArray(incoming.trees)) {
            for (const t of incoming.trees) migrated = ensurePositions(t) || migrated
            // 修补老的 roots 不一致（parent=null 却没进 roots），
            // 否则那些节点既不是根也不是孤节点，同步时会漏掉。
            for (const t of incoming.trees) migrated = repairRoots(t) || migrated
            migrated = rebuildMirrors(incoming) || migrated
          }
          STORE.rev = payload.rev || 0
          setStore({
            doc: incoming,
            phase: 'ready',
            error: '',
            conflict: false,
          })
          if (migrated) storeScheduleSave()
          return incoming
        } catch (err) {
          setStore({ phase: 'failed', error: String((err && err.message) || err) })
          return null
        } finally {
          STORE.loading = null
        }
      })()
      return STORE.loading
    }

    function storeScheduleSave() {
      if (STORE.saveTimer) clearTimeout(STORE.saveTimer)
      STORE.saveTimer = setTimeout(() => void storePersist(), 350)
    }

    async function storePersist() {
      const current = STORE.doc
      if (!current) return
      setStore({ saving: true })
      try {
        const res = await fetch(API, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ rev: STORE.rev, doc: current }),
        })
        if (res.status === 409) {
          // 409 只可能来自「另一个窗口/标签页也开着同一份数据」，
          // 同一窗口内不同对话现在共享 store，不会再撞。
          setStore({ conflict: true, saving: false })
          return
        }
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}))
          throw new Error(payload.error || 'HTTP ' + res.status)
        }
        const payload = await res.json()
        STORE.rev = payload.rev
        setStore({ error: '' })
      } catch (err) {
        setStore({ error: '保存失败：' + String((err && err.message) || err) })
      } finally {
        setStore({ saving: false })
      }
    }

    /** 所有改动都走这里 —— 不管哪个对话打开的面板，改的都是同一份。 */
    function storeCommit(mutator, options) {
      const prev = STORE.doc
      if (!prev) return null
      const next = clone(prev)
      const result = mutator(next)
      if (!options || options.sync !== false) {
        try {
          const changedTreeId = (options && options.treeId) || next.activeTreeId
          syncMirrors(next, changedTreeId)
        } catch (err) {
          setStore({ error: '同步失败：' + String((err && err.message) || err) })
        }
      }
      // ★ 记录操作日志（含同步后的最终结果，这样能看到同步把什么改坏了）
      try {
        const diff = diffDocs(prev, next)
        const treeBefore = (prev.trees || []).find((t) => t.id === prev.activeTreeId)
        const treeAfter = (next.trees || []).find((t) => t.id === next.activeTreeId)
        wtLog((options && options.label) || '操作', diff, {
          tree: treeAfter ? treeAfter.name : null,
          treeChangedFrom: treeBefore && treeAfter && treeBefore.id !== treeAfter.id
            ? treeBefore.name : undefined,
        })
      } catch (err) {
        console.warn('[工作树] 日志记录失败', err)
      }
      if (!options || options.undo !== false) {
        STORE.undo.push({ doc: prev, label: (options && options.label) || '操作' })
        if (STORE.undo.length > 60) STORE.undo.shift()
      }
      STORE.doc = next
      setStore({ doc: next })
      storeScheduleSave()
      return result
    }

    function storeUndo() {
      const entry = STORE.undo.pop()
      if (!entry) {
        setStore({ error: '没有可撤销的操作了' })
        setTimeout(() => {
          if (STORE.error === '没有可撤销的操作了') setStore({ error: '' })
        }, 1500)
        return
      }
      const prev = entry && entry.doc ? entry.doc : entry
      STORE.doc = prev
      setStore({ doc: prev, error: '已撤销：' + ((entry && entry.label) || '上一步操作') })
      storeScheduleSave()
      setTimeout(() => {
        if (String(STORE.error).indexOf('已撤销：') === 0) setStore({ error: '' })
      }, 1500)
    }

    // ------------------------------------------------------------ 面板主体

    function WorkTreeBody() {
      // 只保留「纯 UI、每个对话可以各自独立」的状态：
      // 选中、编辑、视图（缩放平移）、hover、菜单。
      // doc / rev / 撤销 / 剪贴板 / 全屏 都在 STORE 里共享。
      const [, forceRender] = useState(0)
      const [sel, setSel] = useState(null)
      const [editing, setEditing] = useState(null)
      const [renaming, setRenaming] = useState(false)
      const [view, setView] = useState({ x: 20, y: 20, k: 1 })
      const [panning, setPanning] = useState(false)
      const [drag, setDrag] = useState(null)
      const [menu, setMenu] = useState(null)
      const [hoverEdge, setHoverEdge] = useState(null)
      const [linking, setLinking] = useState(null)
      // 工作树下拉里每一行的折叠状态。放在组件状态而不是 menu 里，
      // 否则菜单一关就忘了，展开状态会自己弹回去。
      const [treeFolded, setTreeFolded] = useState(() => ({}))

      const doc = STORE.doc
      const phase = STORE.phase
      const error = STORE.error
      const conflict = STORE.conflict
      const saving = STORE.saving
      const clip = STORE.clip
      const undoDepth = STORE.undo.length

      const setClip = useCallback((value) => setStore({ clip: value }), [])
      const setError = useCallback((value) => setStore({ error: value }), [])
      const setPhase = useCallback((value) => setStore({ phase: value }), [])

      const saveTimer = useRef(null)
      const canvasRef = useRef(null)
      const fitRef = useRef(null)
      const panRef = useRef(null)
      const dragRef = useRef(null)
      const clickTimer = useRef(null)
      const toggleRef = useRef(null)
      const fittedFor = useRef(null)
      const menuRef = useRef(null)
      const runMenuActionRef = useRef(null)

      // 订阅全局 store：任何实例改了，所有实例都重渲染
      useEffect(() => {
        const off = subscribeStore(() => forceRender((n) => n + 1))
        return () => {
          off()
        }
      }, [])

      useEffect(() => {
        menuRef.current = menu
      }, [menu])

      const tree = getTree(doc)

      // -------------------------------------------------------- 载入 / 保存
      // 全部转调模块级 store，保证不同对话里的面板看到的是同一份数据。

      const persist = useCallback(async () => storePersist(), [])
      const scheduleSave = useCallback(() => storeScheduleSave(), [])
      const commit = useCallback((mutator, options) => storeCommit(mutator, options), [])
      const load = useCallback(async () => {
        const incoming = await storeLoad()
        const first = getTree(incoming)
        setSel((current) => current || (first && first.focusId) || null)
      }, [])
      const undo = useCallback(() => {
        storeUndo()
        const t = getTree(STORE.doc)
        setSel(t && t.focusId && t.nodes[t.focusId] ? t.focusId : null)
        setEditing(null)
      }, [])

      useEffect(() => {
        void load()
        return () => {
          if (clickTimer.current) clearTimeout(clickTimer.current)
        }
      }, [load])

      // -------------------------------------------------------- 视图

      const fitAll = useCallback(() => {
        const el = canvasRef.current
        if (!el) return
        const width = el.clientWidth
        const height = el.clientHeight
        if (!width || !height) return
        const t = getTree(STORE.doc)
        // 折叠起来的节点不参与取景，否则画面会被看不见的东西撑开。
        const b = boundsOf(t, hiddenSet(t))
        const bw = Math.max(b.maxX - b.minX, 1)
        const bh = Math.max(b.maxY - b.minY, 1)
        const k = clamp(Math.min((width - 50) / bw, (height - 50) / bh), 0.3, 1.2)
        setView({
          x: width / 2 - ((b.minX + b.maxX) / 2) * k,
          y: height / 2 - ((b.minY + b.maxY) / 2) * k,
          k,
        })
      }, [])

      fitRef.current = fitAll

      useEffect(() => {
        if (phase !== 'ready' || !tree) return
        if (fittedFor.current === tree.id) return
        fittedFor.current = tree.id
        const t = setTimeout(() => fitRef.current && fitRef.current(), 40)
        return () => clearTimeout(t)
      }, [phase, tree])

      const zoomAt = useCallback((mx, my, factor) => {
        setView((prev) => {
          const k = clamp(prev.k * factor, 0.2, 2.4)
          const wx = (mx - prev.x) / prev.k
          const wy = (my - prev.y) / prev.k
          return { x: mx - wx * k, y: my - wy * k, k }
        })
      }, [])

      useEffect(() => {
        const el = canvasRef.current
        if (!el) return
        const onWheel = (event) => {
          event.preventDefault()
          const rect = el.getBoundingClientRect()
          zoomAt(event.clientX - rect.left, event.clientY - rect.top, Math.exp(-event.deltaY * 0.0016))
        }
        el.addEventListener('wheel', onWheel, { passive: false })
        return () => el.removeEventListener('wheel', onWheel)
      }, [zoomAt])

      // -------------------------------------------------------- 画布平移

      const startPan = useCallback(
        (event) => {
          if (event.button !== 0 && event.button !== 1) return
          panRef.current = {
            startX: event.clientX,
            startY: event.clientY,
            baseX: view.x,
            baseY: view.y,
          }
          setPanning(true)
        },
        [view.x, view.y],
      )

      useEffect(() => {
        if (!panning) return
        const onMove = (event) => {
          const p = panRef.current
          if (!p) return
          setView((prev) => ({
            ...prev,
            x: p.baseX + (event.clientX - p.startX),
            y: p.baseY + (event.clientY - p.startY),
          }))
        }
        const onUp = () => {
          panRef.current = null
          setPanning(false)
        }
        window.addEventListener('mousemove', onMove)
        window.addEventListener('mouseup', onUp)
        return () => {
          window.removeEventListener('mousemove', onMove)
          window.removeEventListener('mouseup', onUp)
        }
      }, [panning])

      // -------------------------------------------------------- 节点拖动

      const beginDrag = useCallback(
        (event, node) => {
          if (event.button !== 0) return
          const t = getTree(STORE.doc)
          if (!t) return
          const ids = collectSubtree(t, node.id, [])
          const base = new Map()
          for (const id of ids) {
            const n = t.nodes[id]
            if (n) base.set(id, { x: n.x, y: n.y })
          }
          dragRef.current = {
            ids,
            base,
            startX: event.clientX,
            startY: event.clientY,
            k: view.k,
            moved: false,
            nodeId: node.id,
            dx: 0,
            dy: 0,
          }
        },
        [view.k],
      )

      useEffect(() => {
        const onMove = (event) => {
          const d = dragRef.current
          if (!d) return
          const dx = (event.clientX - d.startX) / d.k
          const dy = (event.clientY - d.startY) / d.k
          if (!d.moved && Math.abs(dx) * d.k < DRAG_THRESHOLD && Math.abs(dy) * d.k < DRAG_THRESHOLD) {
            return
          }
          d.moved = true
          d.dx = dx
          d.dy = dy
          setDrag({ ids: d.ids, dx, dy, nodeId: d.nodeId })
        }
        const onUp = () => {
          const d = dragRef.current
          dragRef.current = null
          setDrag(null)
          if (!d) return
          if (!d.moved) {
            // 单击 = 切换完成状态。延迟一点执行，
            // 好在双击改名时能把这一次单击取消掉。
            if (clickTimer.current) clearTimeout(clickTimer.current)
            clickTimer.current = setTimeout(() => {
              clickTimer.current = null
              const fn = toggleRef.current
              if (fn) fn(d.nodeId)
            }, CLICK_DELAY)
            return
          }
          const dx = d.dx || 0
          const dy = d.dy || 0
          commit((next) => {
            const t = getTree(next)
            if (!t) return
            for (const id of d.ids) {
              const node = t.nodes[id]
              const b = d.base.get(id)
              if (!node || !b) continue
              node.x = Math.round(b.x + dx)
              node.y = Math.round(b.y + dy)
            }
            t.updatedAt = Date.now()
          }, { label: '拖动节点' })
        }
        window.addEventListener('mousemove', onMove)
        window.addEventListener('mouseup', onUp)
        return () => {
          window.removeEventListener('mousemove', onMove)
          window.removeEventListener('mouseup', onUp)
        }
      }, [commit])

      // -------------------------------------------------------- 操作

      const setFocus = useCallback(
        (id) => {
          setSel(id)
          if (!STORE.doc) return
          commit((next) => {
            const t = getTree(next)
            if (t && t.nodes[id]) t.focusId = id
          }, { undo: false })
        },
        [commit],
      )

      const toggleDone = useCallback(
        (id) => {
          commit((next) => {
            const t = getTree(next)
            if (!t || !t.nodes[id]) return
            const node = t.nodes[id]
            const nextDone = !isDone(node)
            node.done = nextDone
            node.status = nextDone ? 'done' : 'todo'
            t.updatedAt = Date.now()
          })
        },
        [commit],
      )

      toggleRef.current = toggleDone
      void toggleRef

      /** 新节点的落点：父节点右下方一点，避免盖住父节点。 */
      const childSpot = (parentNode) => {
        if (!parentNode) return { x: 0, y: 0 }
        const size = nodeSize(parentNode)
        return { x: parentNode.x + size.w / 2 + 50, y: parentNode.y + size.h / 2 + 34 }
      }

      const createSibling = useCallback(
        (afterId) => {
          const created = commit((next) => {
            const t = getTree(next)
            if (!t) return null
            const anchor = afterId ? t.nodes[afterId] : null
            const parentId = anchor ? anchor.parent : null
            const spot = anchor
              ? { x: anchor.x, y: anchor.y + nodeSize(anchor).h / 2 + NODE_H / 2 + 14 }
              : { x: 40, y: 40 }
            const node = makeNode(parentId, '', spot.x, spot.y)
            const list = parentId ? t.nodes[parentId].children : t.roots
            const index = anchor ? list.indexOf(anchor.id) + 1 : list.length
            t.nodes[node.id] = node
            list.splice(index, 0, node.id)
            t.focusId = node.id
            t.updatedAt = Date.now()
            return node.id
          }, { label: '新建同级' })
          if (created) {
            setSel(created)
            setEditing(created)
          }
        },
        [commit],
      )

      const createChild = useCallback(
        (parentId) => {
          const created = commit((next) => {
            const t = getTree(next)
            if (!t || !t.nodes[parentId]) return null
            const parent = t.nodes[parentId]
            const spot = childSpot(parent)
            const node = makeNode(parentId, '', spot.x, spot.y)
            t.nodes[node.id] = node
            parent.children.push(node.id)
            parent.collapsed = false
            t.focusId = node.id
            t.updatedAt = Date.now()
            return node.id
          }, { label: '新建下级' })
          if (created) {
            setSel(created)
            setEditing(created)
          }
        },
        [commit],
      )

      /**
       * 在画布上某个位置新建一个**孤立空白节点**：
       * 没有父、没有子，因此显示为红色（还没归类）。
       * 用户可以之后用 ^ 改父节点把它挂到某处。
       */
      const createOrphanNode = useCallback(
        (wx, wy) => {
          const created = commit((next) => {
            const t = getTree(next)
            if (!t) return null
            const node = makeNode(null, '', wx, wy)
            t.nodes[node.id] = node
            t.roots.push(node.id)
            t.focusId = node.id
            t.updatedAt = Date.now()
            return node.id
          }, { label: '新建空白节点' })
          if (created) {
            setSel(created)
            setEditing(created)
            setError('已新建空白节点（红色表示还没归类，用 ^ 把它挂到某处）')
            setTimeout(() => setError(''), 3000)
          }
          return created
        },
        [commit],
      )

      const removeNode = useCallback(
        (id) => {
          const nextSel = commit((next) => {
            const t = getTree(next)
            if (!t || !t.nodes[id]) return null
            const node = t.nodes[id]
            const list = siblingList(t, node)
            const index = list.indexOf(id)
            for (const gone of collectSubtree(t, id)) delete t.nodes[gone]
            if (index >= 0) list.splice(index, 1)
            if (t.roots.length === 0) {
              t.focusId = null
              return null
            }
            if (!t.nodes[t.focusId]) t.focusId = t.roots[0]
            const sibling = list[Math.min(index, list.length - 1)]
            return sibling || t.roots[0]
          }, { label: '删除节点' })
          setSel(nextSel)
        },
        [commit],
      )

      const commitText = useCallback(
        (id, text) => {
          const trimmed = String(text || '').trim()
          setEditing(null)
          if (!trimmed) {
            removeNode(id)
            return
          }
          commit((next) => {
            const t = getTree(next)
            if (!t || !t.nodes[id]) return
            t.nodes[id].text = trimmed
            t.updatedAt = Date.now()
          }, { label: '修改文字' })
        },
        [commit, removeNode],
      )

      const relayout = useCallback(() => {
        commit((next) => {
          const t = getTree(next)
          if (!t) return
          const laid = tidyPositions(t)
          for (const [id, p] of laid) {
            const node = t.nodes[id]
            if (node) {
              node.x = Math.round(p.x)
              node.y = Math.round(p.y)
            }
          }
          t.updatedAt = Date.now()
        }, { label: '自动排版' })
        setTimeout(() => fitRef.current && fitRef.current(), 30)
      }, [commit])

      const switchTree = useCallback(
        (treeId) => {
          commit((next) => {
            next.activeTreeId = treeId
            const t = getTree(next)
            if (t) {
              ensurePositions(t)
              t.focusId = t.focusId && t.nodes[t.focusId] ? t.focusId : t.roots[0] || null
            }
          }, { undo: false })
          const t = STORE.doc ? getTree(STORE.doc) : null
          setSel(t ? t.focusId : null)
          setEditing(null)
          fittedFor.current = null
        },
        [commit],
      )

      const addProject = useCallback(
        (parentTreeId) => {
          const created = commit((next) => {
            const rootId = newId('n')
            const node = makeNode(null, '', 60, 60)
            node.id = rootId
            const treeId = newId('t')
            const tree = {
              id: treeId,
              name: '新项目 ' + next.trees.length,
              roots: [rootId],
              nodes: { [rootId]: node },
              focusId: rootId,
              stack: [],
              updatedAt: Date.now(),
            }
            const parent = parentTreeId && next.trees.some((t) => t.id === parentTreeId)
              ? parentTreeId
              : null
            if (parent) tree.parentTreeId = parent
            next.trees.push(tree)
            next.activeTreeId = treeId
            return rootId
          }, { label: '新建工作树' })
          setSel(created)
          setEditing(created)
          fittedFor.current = null
        },
        [commit],
      )

      /** 删除整棵工作树。镜像关系会一并清理，避免留下指向空树的分级引用。 */
      const deleteTree = useCallback(
        (treeId) => {
          commit((next) => {
            if (!Array.isArray(next.trees)) return
            const target = next.trees.find((t) => t.id === treeId)
            if (!target) return
            if (next.trees.length <= 1) {
              setError('至少要保留一个工作树')
              setTimeout(() => setError(''), 1800)
              return
            }
            const children = next.trees.filter((t) => t.parentTreeId === treeId)
            // 子级上提一层，不要连带删掉别人的东西
            for (const c of children) {
              if (target.parentTreeId) c.parentTreeId = target.parentTreeId
              else delete c.parentTreeId
            }
            // 指向这棵树的镜像关系全部解除
            for (const t of next.trees) {
              if (t.mirror && t.mirror.treeId === treeId) t.mirror = null
            }
            next.trees = next.trees.filter((t) => t.id !== treeId)
            if (next.activeTreeId === treeId) {
              const first = next.trees[0]
              next.activeTreeId = first ? first.id : null
            }
          }, { label: '删除工作树' })
          const t = STORE.doc ? getTree(STORE.doc) : null
          setSel(t ? t.focusId || t.roots[0] || null : null)
          setEditing(null)
          fittedFor.current = null
        },
        [commit],
      )

      /** 调整工作树的层级（拖进别的树下面 / 提到根级）。 */
      const setTreeParent = useCallback(
        (treeId, parentTreeId) => {
          commit((next) => {
            const t = next.trees.find((x) => x.id === treeId)
            if (!t) return
            if (!parentTreeId) {
              delete t.parentTreeId
              return
            }
            if (parentTreeId === treeId) return
            // 不能挂到自己的子孙下面，否则分级成环
            if (descendantTreeIds(next, treeId).has(parentTreeId)) {
              setError('不能把工作树挂到它自己的子级下面')
              setTimeout(() => setError(''), 2200)
              return
            }
            if (!next.trees.some((x) => x.id === parentTreeId)) return
            t.parentTreeId = parentTreeId
          }, { label: '调整工作树层级' })
        },
        [commit],
      )

      const renameProject = useCallback(
        (name) => {
          const trimmed = String(name || '').trim()
          setRenaming(false)
          if (!trimmed) return
          commit((next) => {
            const t = getTree(next)
            if (t) {
              t.name = trimmed.slice(0, 60)
              t.updatedAt = Date.now()
            }
          }, { label: '重命名工作树' })
        },
        [commit],
      )

      const toggleFold = useCallback(
        (id) => {
          commit((next) => {
            const t = getTree(next)
            if (!t || !t.nodes[id]) return
            const node = t.nodes[id]
            if (!node.children.length) return
            node.collapsed = !node.collapsed
            t.updatedAt = Date.now()
          }, { label: '折叠/展开' })
        },
        [commit],
      )

      const setAllFolded = useCallback(
        (folded) => {
          commit((next) => {
            const t = getTree(next)
            if (!t) return
            for (const node of Object.values(t.nodes)) {
              node.collapsed = Boolean(folded) && node.children.length > 0
            }
            t.updatedAt = Date.now()
          }, { label: '全部折叠/展开' })
        },
        [commit],
      )

      /**
       * 以某个节点为根，把它的整棵子树另存为一个新的工作树。
       *
       * 和上一版的区别：现在会建立**镜像关系**（mirror），
       * 之后两边任何一侧改了内容都会自动同步到另一侧。
       * 新树会挂到原树的下面（parentTreeId），于是下拉框里显示成子级。
       */
      const extractSubtree = useCallback(
        (rootId, name) => {
          let depthError = false
          const newTreeId = commit((next) => {
            const t = getTree(next)
            if (!t || !t.nodes[rootId]) return null
            // ★ 新树应该挂到「这块内容已经归属的那棵树」下面，而不是无脑挂当前树。
            const parentTreeId = findTreeParentForNode(next, t.id, rootId)
            // 层级上限：已经在最深层就不许再往下套
            if (treeDepth(next, parentTreeId) + 1 > MAX_TREE_DEPTH) {
              depthError = true
              return null
            }
            const ids = collectSubtree(t, rootId, [])
            // 以原树里子树的最小左上角为基准平移，新树从 (60,60) 开始摆。
            let minX = Infinity
            let minY = Infinity
            for (const id of ids) {
              const n = t.nodes[id]
              minX = Math.min(minX, n.x || 0)
              minY = Math.min(minY, n.y || 0)
            }
            if (!Number.isFinite(minX)) minX = 0
            if (!Number.isFinite(minY)) minY = 0
            const OFF_X = 60 - minX
            const OFF_Y = 60 - minY

            const nodes = {}
            for (const id of ids) {
              const src = t.nodes[id]
              const copy = clone(src)
              copy.id = src.id // 镜像要求 id 相同，靠它认「同一个节点」
              copy.x = Math.round((src.x || 0) + OFF_X)
              copy.y = Math.round((src.y || 0) + OFF_Y)
              if (id === rootId) copy.parent = null
              nodes[id] = copy
            }

            const treeId = newId('t')
            const rootText = String(t.nodes[rootId].text || '').trim()
            next.trees.push({
              id: treeId,
              name: (name || rootText || '拆出的子树').slice(0, 60),
              roots: [rootId],
              nodes,
              focusId: rootId,
              stack: [],
              updatedAt: Date.now(),
              // 分级：挂到内容真正归属的那棵树下面
              parentTreeId,
              // 镜像：与源树的这个节点双向同步
              mirror: { treeId: t.id, nodeId: rootId },
            })
            next.activeTreeId = treeId
            return treeId
          }, { label: '另存为新工作树', treeId: null })
          if (depthError) {
            setError('工作树层级已达上限（' + MAX_TREE_DEPTH + ' 层），不能再往下分了')
            setTimeout(() => setError(''), 3000)
            return null
          }
          if (newTreeId) {
            setSel(rootId)
            setEditing(null)
            fittedFor.current = null
          }
          return newTreeId
        },
        [commit],
      )

      /** 把一个节点（含子树）从当前树里彻底剪掉，等同「分离出主树」。 */
      const detachSubtree = useCallback(
        (id) => {
          const nextSel = commit((next) => {
            const t = getTree(next)
            if (!t || !t.nodes[id]) return null
            const node = t.nodes[id]
            if (!node.parent) return null // 本来就是根，没地方分离
            const list = t.nodes[node.parent].children
            const index = list.indexOf(id)
            // 只断开这一条边，子树整体搬去当新的根，不删数据。
            if (index >= 0) list.splice(index, 1)
            node.parent = null
            t.roots.push(id)
            t.updatedAt = Date.now()
            return id
          }, { label: '从主树分离' })
          setSel(nextSel)
        },
        [commit],
      )

      /**
       * 断开某条父子连线：把 childId 从 parentId 下面摘出来，变成独立根。
       * 只断这一个孩子，parentId 的其它孩子不受影响。
       */
      const cutEdge = useCallback(
        (parentId, childId) => {
          commit((next) => {
            const t = getTree(next)
            if (!t || !t.nodes[parentId] || !t.nodes[childId]) return
            const parent = t.nodes[parentId]
            const child = t.nodes[childId]
            if (child.parent !== parentId) return
            const ix = parent.children.indexOf(childId)
            if (ix >= 0) parent.children.splice(ix, 1)
            child.parent = null
            if (t.roots.indexOf(childId) === -1) t.roots.push(childId)
            t.updatedAt = Date.now()
          }, { label: '断开父子关系' })
          setError('已断开，这个节点现在是顶层节点')
          setTimeout(() => setError(''), 1800)
        },
        [commit],
      )

      /**
       * 改父节点：把 nodeId 挂到 newParentId 下面。
       * 会先把它从旧父那里摘掉，并且拒绝成环（不能挂到自己的后代下面）。
       */
      const reparent = useCallback(
        (nodeId, newParentId) => {
          if (!nodeId || !newParentId || nodeId === newParentId) return false
          let ok = false
          commit((next) => {
            const t = getTree(next)
            if (!t || !t.nodes[nodeId] || !t.nodes[newParentId]) return
            // 不能挂到自己的子孙下面，否则关系成环
            const sub = collectSubtree(t, nodeId, [])
            if (sub.indexOf(newParentId) !== -1) {
              setError('不能挂到它自己的下级里')
              setTimeout(() => setError(''), 2000)
              return
            }
            const node = t.nodes[nodeId]
            // 先从旧父/roots 里摘掉
            unlinkFromParent(t, nodeId)
            const rx = t.roots.indexOf(nodeId)
            if (rx >= 0) t.roots.splice(rx, 1)
            // 挂到新父下面
            node.parent = newParentId
            const target = t.nodes[newParentId]
            if (target.children.indexOf(nodeId) === -1) target.children.push(nodeId)
            target.collapsed = false
            t.updatedAt = Date.now()
            ok = true
          }, { label: '修改父节点' })
          if (ok) {
            setError('已改挂到新的父节点下')
            setTimeout(() => setError(''), 1800)
          }
          return ok
        },
        [commit],
      )

      /**
       * 合并：把**另一棵工作树**整个并进当前树里，挂到某个节点下。
       * 走的是「复制」语义（源树保持不动），节点全部换新 id。
       * 合并进来的树若不空，会被归入当前树的分级（parentTreeId）。
       */
      const mergeTreeInto = useCallback(
        (sourceTreeId, targetParentId) => {
          const merged = commit((next) => {
            const target = getTree(next)
            if (!target) return null
            const source = next.trees.find((t) => t.id === sourceTreeId)
            if (!source) return null
            if (source.id === target.id) return null

            // 源树可能有多个根：全部并进来，第一个挂到目标节点下，其余作为新根
            const idMap = new Map()
            for (const node of Object.values(source.nodes)) idMap.set(node.id, newId('n'))
            const added = {}
            for (const node of Object.values(source.nodes)) {
              const nid = idMap.get(node.id)
              added[nid] = Object.assign({}, clone(node), { id: nid })
            }
            for (const n of Object.values(added)) {
              n.parent = n.parent && idMap.has(n.parent) ? idMap.get(n.parent) : null
              n.children = (n.children || []).filter((c) => idMap.has(c)).map((c) => idMap.get(c))
            }
            for (const [nid, n] of Object.entries(added)) target.nodes[nid] = n

            // 坐标：整块挪到落点附近
            const srcBounds = boundsOf({ nodes: added, roots: source.roots.map((r) => idMap.get(r)).filter(Boolean) })
            let ax = 80
            let ay = 80
            if (targetParentId && target.nodes[targetParentId]) {
              const p = target.nodes[targetParentId]
              ax = p.x + nodeSize(p).w / 2 + 70
              ay = p.y + nodeSize(p).h / 2 + 70
            } else {
              const tb = boundsOf(target, hiddenSet(target))
              ax = tb.minX
              ay = tb.maxY + 80
            }
            const dx = ax - srcBounds.minX
            const dy = ay - srcBounds.minY

            source.roots.forEach((oldRoot, index) => {
              const nid = idMap.get(oldRoot)
              const rootNode = added[nid]
              if (!rootNode) return
              // 第一个根挂到目标节点下（如果有），其余作为目标树的新根
              if (index === 0 && targetParentId && target.nodes[targetParentId]) {
                rootNode.parent = targetParentId
                target.nodes[targetParentId].children.push(nid)
                target.nodes[targetParentId].collapsed = false
              } else {
                rootNode.parent = null
                target.roots.push(nid)
              }
            })
            for (const n of Object.values(added)) {
              n.x = Math.round((n.x || 0) + dx)
              n.y = Math.round((n.y || 0) + dy)
            }

            // 分级：合并进来的源树成为当前树的子级
            source.parentTreeId = target.id
            delete source.mirror
            target.focusId = target.roots[0] || null
            target.updatedAt = Date.now()
            return true
          }, { label: '合并工作树' })
          if (merged) {
            setError('已把整棵树合并进来')
            setTimeout(() => setError(''), 2000)
          }
          return merged
        },
        [commit],
      )

      // -------------------------------------------------------- 关联对话
      // 数据与跳转都走 DSH 官方的 client service，不再走后端 HTTP：
      //   ctx.sessions.list        —— 会话列表快照，每行自带 title / cwd / updatedAt
      //   ctx.uiWorkspace.openSession —— 同步切换主区到指定会话
      // 两者都是「有就用、没有就降级」的可选依赖，缺了不崩。

      const [sessions, setSessions] = useState(null)
      const [sessionError, setSessionError] = useState('')

      /** 从官方快照里挤出给菜单用的精简行，顺便套用侧栏同款过滤规则。 */
      const readSessionRows = useCallback(() => {
        const ctx = __ctx
        const svc = ctx && typeof ctx.get === 'function' ? ctx.get('sessions') : null
        if (!svc || !svc.list || typeof svc.list.getSnapshot !== 'function') {
          setSessions([])
          setSessionError('本版本 DSH 没有提供会话列表服务')
          return []
        }
        let snap
        try {
          snap = svc.list.getSnapshot()
        } catch (err) {
          setSessions([])
          setSessionError('读取会话列表失败：' + String((err && err.message) || err))
          return []
        }
        const ids = Array.isArray(snap && snap.ids) ? snap.ids : []
        const byId = (snap && snap.byId) || {}
        // 已归档的会话不该出现在「关联」候选里。
        let archived = new Set()
        try {
          const ws = ctx.get('workspaces')
          const wsnap = ws && ws.list && typeof ws.list.getSnapshot === 'function'
            ? ws.list.getSnapshot()
            : null
          const list = wsnap && Array.isArray(wsnap.archivedSessionIds) ? wsnap.archivedSessionIds : []
          archived = new Set(list)
        } catch {}

        const rows = []
        for (const id of ids) {
          const row = byId[id]
          if (!row) continue
          if (archived.has(id)) continue
          if (row.blank) continue // 侧栏也隐藏空会话
          if (row.origin === 'subagent') continue // 子代理会话不是「我的工作对话」
          const cwd = row.cwd || ''
          rows.push({
            id,
            title: row.title || row.displayTitle || id,
            workspace: cwd,
            workspaceName: cwd ? String(cwd).replace(/[/\\]+$/, '').split(/[/\\]/).pop() : '',
            updatedAt: row.updatedAt || 0,
            running: Boolean(row.running),
          })
        }
        rows.sort((a, b) => b.updatedAt - a.updatedAt)
        setSessions(rows)
        setSessionError('')
        return rows
      }, [])

      const loadSessions = useCallback(() => readSessionRows(), [readSessionRows])

      /** 打开会话：优先官方导航服务，退而求其次试几个旧名字。 */
      const openSession = useCallback((sessionId) => {
        const ctx = __ctx
        const nav = ctx && typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : null
        try {
          if (nav && typeof nav.openSession === 'function') {
            nav.openSession(sessionId)
            return true
          }
          const ws = ctx && typeof ctx.get === 'function' ? ctx.get('workspaces') : null
          if (ws && typeof ws.openSession === 'function') {
            ws.openSession(sessionId)
            return true
          }
        } catch (err) {
          // 未知 / 已删除的会话，retain 会直接抛错
          setError('打开对话失败：' + String((err && err.message) || err))
          return false
        }
        setError('打开对话失败：本版本 DSH 没有可用的会话导航接口')
        return false
      }, [])

      // 面板挂载时先取一次；同时订阅官方快照，新对话建好后列表自动跟上。
      useEffect(() => {
        readSessionRows()
        const ctx = __ctx
        const svc = ctx && typeof ctx.get === 'function' ? ctx.get('sessions') : null
        const store = svc && svc.list
        if (!store || typeof store.subscribe !== 'function') return undefined
        const off = store.subscribe(() => {
          try {
            readSessionRows()
          } catch {}
        })
        return () => {
          try {
            if (typeof off === 'function') off()
          } catch {}
        }
      }, [readSessionRows])

      const linkSession = useCallback(
        (nodeId, session) => {
          commit((next) => {
            const t = getTree(next)
            if (!t || !t.nodes[nodeId]) return
            const node = t.nodes[nodeId]
            if (!Array.isArray(node.links)) node.links = []
            if (node.links.some((l) => l.id === session.id)) return
            node.links.push({
              id: session.id,
              title: String(session.title || '').slice(0, 200),
              workspace: session.workspace || '',
              workspaceName: session.workspaceName || '',
              updatedAt: session.updatedAt || 0,
            })
            t.updatedAt = Date.now()
          })
        },
        [commit],
      )

      const unlinkSession = useCallback(
        (nodeId, linkId) => {
          commit((next) => {
            const t = getTree(next)
            if (!t || !t.nodes[nodeId]) return
            const node = t.nodes[nodeId]
            if (!Array.isArray(node.links)) return
            node.links = node.links.filter((l) => l.id !== linkId)
            t.updatedAt = Date.now()
          })
        },
        [commit],
      )

      // -------------------------------------------------------- 跨树复制 / 剪切 / 粘贴
      //
      // 剪贴板放在内存里（不进 doc，不跨会话持久化 —— 用户要的是「这次搬一下」）。
      // 复制出来的节点全部换新 id，避免和目标树里已有的节点撞。

      /** 选中节点整棵子树复制（或剪切）到内存剪贴板。 */
      const copySubtree = useCallback(
        (id, cut) => {
          const t = STORE.doc ? getTree(STORE.doc) : null
          if (!t || !t.nodes[id]) return
          // 每次都重新生成 id：同一份内容粘多次，每次都是独立副本。
          const idMap = new Map()
          const makeId = (oldId) => {
            if (!idMap.has(oldId)) idMap.set(oldId, newId('n'))
            return idMap.get(oldId)
          }
          const ids = collectSubtree(t, id, [])
          const bundle = {
            sourceTreeId: t.id,
            sourceTreeName: t.name,
            rootText: String(t.nodes[id].text || '').trim(),
            count: ids.length,
            cut: Boolean(cut),
            nodes: {},
            rootId: null,
          }
          // 先把所有 id 映射建好，再生成节点，保证顺序无关
          for (const nid of ids) makeId(nid)
          const exported = exportSubtree(t, id, (oldId) => idMap.get(oldId))
          bundle.nodes = exported.nodes
          bundle.rootId = exported.rootId
          setClip(bundle)

          if (cut) {
            commit((next) => {
              const tt = getTree(next)
              if (!tt || !tt.nodes[id]) return
              const node = tt.nodes[id]
              unlinkFromParent(tt, id)
              const ix = tt.roots.indexOf(id)
              if (ix >= 0) tt.roots.splice(ix, 1)
              for (const gone of collectSubtree(tt, id, [])) delete tt.nodes[gone]
              tt.focusId = tt.roots[0] || null
              tt.updatedAt = Date.now()
            }, { label: '剪切子树' })
            setSel(null)
            setError('已剪切（' + bundle.count + ' 个节点），去目标树里粘贴')
            setTimeout(() => setError(''), 2500)
          } else {
            setError('已复制（' + bundle.count + ' 个节点），去目标树里粘贴')
            setTimeout(() => setError(''), 2500)
          }
        },
        [commit],
      )

      /**
       * 把剪贴板内容粘进当前树。
       * parentId 为空 = 作为一个新的根；否则挂到该节点下当子节点。
       */
      const pasteSubtree = useCallback(
        (bundle, parentId) => {
          if (!bundle || !bundle.nodes) return null
          const pasted = commit((next) => {
            const t = getTree(next)
            if (!t) return null
            // 每次粘贴重新换 id：同一个剪贴板可以反复粘，不会互相覆盖
            const idMap = new Map()
            const nodes = {}
            for (const n of Object.values(bundle.nodes)) {
              const nid = newId('n')
              idMap.set(n.id, nid)
              nodes[nid] = Object.assign({}, clone(n), { id: nid })
            }
            for (const n of Object.values(nodes)) {
              n.parent = n.parent && idMap.has(n.parent) ? idMap.get(n.parent) : null
              n.children = (n.children || [])
                .filter((c) => idMap.has(c))
                .map((c) => idMap.get(c))
            }
            const rootId = idMap.get(bundle.rootId)
            const root = nodes[rootId]
            if (!root) return null
            root.parent = null
            if (parentId && t.nodes[parentId] && !nodes[parentId]) {
              root.parent = parentId
            }
            // 写进树
            for (const [nid, n] of Object.entries(nodes)) t.nodes[nid] = n
            if (root.parent) {
              t.nodes[root.parent].children.push(rootId)
              t.nodes[root.parent].collapsed = false
            } else {
              t.roots.push(rootId)
            }
            // 坐标：贴着落点放，别飞到画布外面去
            const pb = boundsOf({ nodes, roots: [rootId] })
            let ax = 60
            let ay = 60
            if (root.parent) {
              const p = t.nodes[root.parent]
              ax = p.x + nodeSize(p).w / 2 + 60
              ay = p.y + nodeSize(p).h / 2 + 60
            } else {
              const tb = boundsOf(t, hiddenSet(t))
              ax = tb.minX
              ay = tb.maxY + 70
            }
            const dx = ax - pb.minX
            const dy = ay - pb.minY
            for (const n of Object.values(nodes)) {
              n.x = Math.round((n.x || 0) + dx)
              n.y = Math.round((n.y || 0) + dy)
            }
            t.focusId = rootId
            t.updatedAt = Date.now()
            return rootId
          }, { label: '粘贴子树' })

          if (pasted) {
            setSel(pasted)
            setError(
              '已粘贴到「' + (getTree(STORE.doc) || {}).name + '」' +
              (bundle.cut ? '（剪切）' : ''),
            )
            setTimeout(() => setError(''), 2000)
          }
          return pasted
        },
        [commit],
      )

      // -------------------------------------------------------- 右键菜单

      const openMenu = useCallback((event, node) => {
        event.preventDefault()
        event.stopPropagation()
        setSel(node.id)
        setMenu({ type: 'node', x: event.clientX, y: event.clientY, id: node.id })
      }, [])

      useEffect(() => {
        if (!menu) return
        // React 的 stopPropagation 拦不住 window 上的原生监听，
        // 所以这里自己判断点击是否落在菜单里，否则菜单会在 click 之前被卸载，
        // 「删除」这类按钮就永远点不中。
        const onDown = (event) => {
          const target = event.target
          if (target && typeof target.closest === 'function' && target.closest('.wt-menu')) return
          // 点在弹出菜单的触发行自身（例如项目下拉里的一行）也不关，
          // 否则右键打开的子菜单会被这一行自己的 mousedown 立刻关掉。
          if (target && typeof target.closest === 'function' && target.closest('[data-tree],[data-act]')) return
          setMenu(null)
        }
        const onResize = () => setMenu(null)
        const onKey = (event) => {
          if (event.key === 'Escape') setMenu(null)
        }
        window.addEventListener('mousedown', onDown)
        window.addEventListener('resize', onResize)
        window.addEventListener('keydown', onKey)
        return () => {
          window.removeEventListener('mousedown', onDown)
          window.removeEventListener('resize', onResize)
          window.removeEventListener('keydown', onKey)
        }
      }, [menu])

      // 菜单项用原生监听派发：不经过 React 的合成事件，
      // 也就没有事件委托、冒泡、卸载时序这些问题。
      useEffect(() => {
        if (!menu) return
        const onClick = (event) => {
          const el = event.target
          if (!el || typeof el.closest !== 'function') return
          const item = el.closest('.wt-menu-item')
          if (!item) return
          if (item.classList.contains('disabled')) return
          event.preventDefault()
          event.stopPropagation()

          // ★ 小三角折叠必须放在「切树」判断之前：
          //   三角是切树按钮内部的一个 span，如果先走 data-tree 分支，
          //   点三角就会变成切树，永远折不起来。
          const caret = el.closest('[data-act="toggleTreeFold"]')
          if (caret) {
            const tid = caret.getAttribute('data-id')
            setTreeFolded((prev) => Object.assign({}, prev, { [tid]: !prev[tid] }))
            return
          }

          const treeId = item.getAttribute('data-tree')
          if (treeId) {
            setMenu(null)
            if (!tree || tree.id !== treeId) switchTree(treeId)
            return
          }

          // 取消关联：× 按钮
          const unlinkId = el.closest('[data-unlink]')
          if (unlinkId) {
            const lid = unlinkId.getAttribute('data-unlink')
            if (menu.id && lid) unlinkSession(menu.id, lid)
            return
          }

          // 已关联列表里点某一行 = 跳过去
          const openId = item.getAttribute('data-open')
          if (openId) {
            setMenu(null)
            void openSession(openId)
            return
          }

          // 关联对话列表里点某一个
          const sessionId = item.getAttribute('data-session')
          if (sessionId) {
            const title = item.getAttribute('data-title') || ''
            const ws = item.getAttribute('data-ws') || ''
            linkSession(menu.id, { id: sessionId, title, workspace: ws })
            setMenu(null)
            return
          }

          const act = item.getAttribute('data-act')
          if (!act) return

          if (act === 'newProject') {
            setMenu(null)
            addProject()
            return
          }
          if (act === 'newChildProject') {
            const parentId = item.getAttribute('data-id') || null
            setMenu(null)
            addProject(parentId)
            return
          }
          if (act === 'renameTree') {
            const tid = item.getAttribute('data-id')
            setMenu(null)
            if (tid) {
              // 切到目标树再进入重命名，避免改错树
              const target = doc && doc.trees ? doc.trees.find((x) => x.id === tid) : null
              if (target) {
                if (!tree || tree.id !== tid) switchTree(tid)
                setRenaming(true)
              }
            }
            return
          }
          if (act === 'deleteTree') {
            const tid = item.getAttribute('data-id')
            setMenu(null)
            if (tid) deleteTree(tid)
            return
          }
          if (act === 'mergeTree') {
            const tid = item.getAttribute('data-id')
            setMenu(null)
            // 直接把整棵树并进当前树，作为顶层根（不挂到具体节点下）
            if (tid) mergeTreeInto(tid, null)
            return
          }
          if (act === 'moveTreeTo') {
            // 把某棵树挂到另一棵下（分级），或提到根级（data-parent 为空）
            // ★ 注意：这里不能用 data-tree —— 上面的「切树」分支会先截胡。
            const tid = item.getAttribute('data-move-tree')
            const pid = item.getAttribute('data-parent') || null
            setMenu(null)
            if (tid) setTreeParent(tid, pid)
            return
          }
          if (act === 'refreshSessions') {
            setMenu(null)
            void loadSessions()
            return
          }
          if (act === 'linkSession') {
            const id = menu.id
            setMenu(null)
            void loadSessions()
            setMenu({ type: 'sessions', x: menu.x, y: menu.y, id })
            return
          }
          if (act === 'manageLinks') {
            setMenu({ type: 'links', x: menu.x, y: menu.y, id: menu.id })
            return
          }
          if (act === 'copySubtree') {
            const id = menu.id
            setMenu(null)
            copySubtree(id, false)
            return
          }
          if (act === 'cutSubtree') {
            const id = menu.id
            setMenu(null)
            copySubtree(id, true)
            return
          }
          if (act === 'pasteRoot') {
            setMenu(null)
            if (clip) pasteSubtree(clip, null)
            return
          }
          if (act === 'pasteInto') {
            const id = menu.id
            setMenu(null)
            if (clip) pasteSubtree(clip, id)
            return
          }

          // ★ 节点 id 优先从菜单项自己的 data-id 上读，而不是闭包里的 menu.id。
          // 原因：切树 / 重开菜单时，click 监听器的 effect 可能还没重跑，
          // 闭包里的 menu 还是上一个（例如 projects 下拉），menu.id 因此是 undefined，
          // 会导致「另存为」「删除」这类需要 id 的动作静默失效。
          const domId = item.getAttribute('data-id')
          const id = domId || (menu && menu.id) || null
          if (!id && (act === 'extract' || act === 'delete' || act === 'detach' || act === 'startLink')) {
            setError('没取到节点 id，请再试一次')
            setTimeout(() => setError(''), 2000)
            setMenu(null)
            return
          }
          runMenuActionRef.current(act, id)
        }
        // 用 click 阶段捕获：mousedown 已被关闭逻辑用掉
        document.addEventListener('click', onClick, true)
        return () => document.removeEventListener('click', onClick, true)
      }, [
        menu,
        tree,
        doc,
        clip,
        switchTree,
        addProject,
        loadSessions,
        linkSession,
        unlinkSession,
        openSession,
        setMenu,
        deleteTree,
        mergeTreeInto,
        setTreeParent,
        copySubtree,
        pasteSubtree,
        setTreeFolded,
      ])

      // -------------------------------------------------------- 键盘
      //
      // ★ 必须挂在 document 上，不能挂在画布 div 上。
      // 挂在画布上时只有画布持焦点才收得到 keydown，而用户点过工具栏按钮、
      // 输入框、菜单之后焦点就跑了 —— 这就是「Ctrl+Z 没效果」的真正原因。

      const onKeyDown = useCallback(
        (event) => {
          if (editing) return
          // 焦点在输入框/文本域里时不抢（除了明确的撤销）。
          const tag = event.target && event.target.tagName
          const inField = tag === 'INPUT' || tag === 'TEXTAREA' || (event.target && event.target.isContentEditable)
          const meta = event.ctrlKey || event.metaKey
          const key = String(event.key || '').toLowerCase()

          if (meta && key === 'z' && !event.shiftKey) {
            if (inField) return // 输入框里让浏览器自己撤销
            event.preventDefault()
            undo()
            return
          }
          if (inField) return

          // 复制 / 剪切 / 粘贴（只在面板内部、且有选中节点时接管）
          if (meta && (key === 'c' || key === 'x')) {
            if (!sel || !tree || !tree.nodes[sel]) return
            event.preventDefault()
            copySubtree(sel, key === 'x')
            return
          }
          if (meta && key === 'v') {
            if (!clip) return
            const win = typeof window !== 'undefined' && window.getSelection && window.getSelection()
            if (win && String(win).length && !sel) return // 有文字选区时别抢
            event.preventDefault()
            pasteSubtree(clip, sel)
            return
          }

          // Escape 放在最前面：它的作用不依赖「有没有选中节点」。
          if (event.key === 'Escape') {
            if (menu) {
              event.preventDefault()
              setMenu(null)
              return
            }
            if (linking) {
              event.preventDefault()
              setLinking(null)
              return
            }
            if (sel) {
              event.preventDefault()
              setSel(null)
            }
            return
          }

          if (!sel || !tree) return
          const node = tree.nodes[sel]
          if (!node) return

          if (event.key === 'Enter') {
            event.preventDefault()
            if (meta) createChild(sel)
            else createSibling(sel)
            return
          }
          if (event.key === 'Tab') {
            event.preventDefault()
            createChild(sel)
            return
          }
          if (event.key === 'F2') {
            event.preventDefault()
            setEditing(sel)
            return
          }
          if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault()
            removeNode(sel)
            return
          }
          if (event.key === ' ') {
            event.preventDefault()
            toggleDone(sel)
            return
          }
          if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
            event.preventDefault()
            if (node.parent) setFocus(node.parent)
            return
          }
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            if (node.children.length) setFocus(node.children[0])
            return
          }
          if (event.key === 'ArrowRight') {
            event.preventDefault()
            const list = siblingList(tree, node)
            const idx = list.indexOf(sel)
            if (list[idx + 1]) setFocus(list[idx + 1])
          }
        },
        [
          clip, createChild, createSibling, editing, menu, pasteSubtree,
          removeNode, sel, setFocus, toggleDone, tree, undo, copySubtree,
          linking, setMenu, setLinking, setSel,
        ],
      )

      useEffect(() => {
        // 只在面板处于挂载状态时接管。capture 阶段，先于页面其它监听。
        document.addEventListener('keydown', onKeyDown, false)
        return () => document.removeEventListener('keydown', onKeyDown, false)
      }, [onKeyDown])

      // -------------------------------------------------------- 渲染

      const selectedPath = useMemo(() => {
        const set = new Set()
        if (!tree || !sel) return set
        for (const n of pathOf(tree, sel)) set.add(n.id)
        return set
      }, [tree, sel])

      /** 选中节点的整棵子树（含自己），用来做浅蓝高亮。 */
      const selectedSubtree = useMemo(() => {
        const set = new Set()
        if (!tree || !sel || !tree.nodes[sel]) return set
        for (const id of collectSubtree(tree, sel, [])) set.add(id)
        return set
      }, [tree, sel])

      const hidden = useMemo(() => hiddenSet(tree), [tree])

      const posOf = useCallback(
        (id) => {
          const node = tree && tree.nodes[id]
          if (!node) return null
          if (hidden.has(id)) return null
          let x = typeof node.x === 'number' ? node.x : 0
          let y = typeof node.y === 'number' ? node.y : 0
          if (drag && drag.ids.indexOf(id) !== -1) {
            x += drag.dx
            y += drag.dy
          }
          const size = nodeSize(node)
          return { x, y, w: size.w, h: size.h }
        },
        [tree, drag, hidden],
      )

      const pending = tree
        ? Object.values(tree.nodes).filter(
            (n) => !isDone(n) && String(n.text || '').trim() && !hidden.has(n.id),
          )
        : []

      const edges = []
      // 每条连线上悬浮出来的「断开」按钮的坐标（用来渲染 .wt-edge-cut）
      const edgeCuts = []
      if (tree) {
        for (const node of Object.values(tree.nodes)) {
          const p = posOf(node.id)
          if (!p) continue
          for (const childId of node.children) {
            const c = posOf(childId)
            if (!c) continue
            const onPath = selectedPath.has(node.id) && selectedPath.has(childId)
            let d
            // 连线中点：用来摆「断开」按钮
            let mx
            let my
            if (c.y >= p.y + p.h / 2) {
              const y1 = p.y + p.h / 2
              const y2 = c.y - c.h / 2
              const mid = (y1 + y2) / 2
              d = 'M ' + p.x + ' ' + y1 + ' C ' + p.x + ' ' + mid + ', ' + c.x + ' ' + mid +
                ', ' + c.x + ' ' + y2
              // 三次贝塞尔的 t=0.5 点
              mx = (p.x + 3 * p.x + 3 * c.x + c.x) / 8
              my = (y1 + 3 * mid + 3 * mid + y2) / 8
            } else {
              // 子节点被拖到父节点上方或侧面：改成横向连接
              const x1 = c.x >= p.x ? p.x + p.w / 2 : p.x - p.w / 2
              const x2 = c.x >= p.x ? c.x - c.w / 2 : c.x + c.w / 2
              const mid = (x1 + x2) / 2
              d = 'M ' + x1 + ' ' + p.y + ' C ' + mid + ' ' + p.y + ', ' + mid + ' ' +
                c.y + ', ' + x2 + ' ' + c.y
              mx = (x1 + 3 * mid + 3 * mid + x2) / 8
              my = (p.y + 3 * p.y + 3 * c.y + c.y) / 8
            }
            edges.push(
              h('path', {
                key: node.id + '>' + childId,
                className: 'wt-edge' + (onPath ? ' onpath' : ''),
                d,
              }),
            )
            edgeCuts.push({ parentId: node.id, childId, x: mx, y: my })
          }
        }
      }

      const nodes = []
      if (tree) {
        for (const node of Object.values(tree.nodes)) {
          const p = posOf(node.id)
          if (!p) continue
          const done = isDone(node)
          const isSel = sel === node.id
          const isEditing = editing === node.id
          const isDragging = drag && drag.nodeId === node.id
          const inSub = selectedSubtree.has(node.id) && !isSel
          const label = String(node.text || '').trim()
          const folded = Boolean(node.collapsed && node.children.length)
          const linkCount = Array.isArray(node.links) ? node.links.length : 0
          // ★ 孤节点：完全没有连接 —— 没有父节点、也没有任何子节点。
          // 语义是「先记下来，还没想好归到哪」。画成红色提醒用户去归类。
          const isOrphan = !node.parent && (!Array.isArray(node.children) || node.children.length === 0)
          nodes.push(
            h(
              'div',
              {
                key: node.id,
                className:
                  'wt-node' +
                  (isSel ? ' sel' : '') +
                  (inSub ? ' sub' : '') +
                  (done ? ' done' : '') +
                  (isOrphan ? ' orphan' : '') +
                  (isDragging ? ' dragging' : '') +
                  (!label && !isEditing ? ' empty' : ''),
                style: { left: p.x - p.w / 2, top: p.y - p.h / 2, width: p.w, height: p.h },
                'data-tip':
                  (label || '（空）') +
                  (done ? ' · 已完成' : ' · 未完成') +
                  (isOrphan ? ' · 还没归类（连到任意节点就不红了）' : '') +
                  (linkCount ? ' · 关联 ' + linkCount + ' 个对话' : '') +
                  (folded ? ' · 已折叠 ' + countDescendants(tree, node.id) + ' 个下级' : ''),
                onMouseDown: (event) => {
                  event.stopPropagation()
                  if (canvasRef.current) canvasRef.current.focus()
                  if (menuRef.current) setMenu(null)
                  if (editing && editing !== node.id) setEditing(null)
                  // 连线模式：点某个节点 = 把之前按 ^ 的那个节点挂到它下面
                  if (linking) {
                    if (linking.nodeId !== node.id) {
                      reparent(linking.nodeId, node.id)
                    }
                    setLinking(null)
                    event.preventDefault()
                    return
                  }
                  if (sel !== node.id) setFocus(node.id)
                  beginDrag(event, node)
                },
                onDoubleClick: (event) => {
                  event.stopPropagation()
                  if (clickTimer.current) {
                    clearTimeout(clickTimer.current)
                    clickTimer.current = null
                  }
                  setEditing(node.id)
                },
                onContextMenu: (event) => openMenu(event, node),
              },
              isEditing
                ? h(EditBox, {
                    initial: node.text,
                    onCommit: (value) => commitText(node.id, value),
                    onCancel: () => {
                      setEditing(null)
                      if (!String(node.text || '').trim()) removeNode(node.id)
                    },
                  })
                : h('span', { className: 'wt-label' }, label || '（空）'),
              // 「改父节点」按钮：节点正上方悬浮的 ^，点了进入连线模式
              !isEditing
                ? h(
                    'span',
                    {
                      className:
                        'wt-reparent' +
                        (linking && linking.nodeId === node.id ? ' active' : ''),
                      'data-tip': '改父节点：点这里再点一个新父节点（相当于连一条新线）',
                      onMouseDown: (event) => {
                        event.stopPropagation()
                        event.preventDefault()
                        if (clickTimer.current) {
                          clearTimeout(clickTimer.current)
                          clickTimer.current = null
                        }
                        if (linking && linking.nodeId === node.id) {
                          setLinking(null)
                          return
                        }
                        setLinking({ nodeId: node.id })
                        setError('点你想挂上去的新父节点（Esc 取消）')
                      },
                    },
                    '^',
                  )
                : null,
              // 折叠按钮：有下级才出现，位置在节点正下方（跟 ＋ / × 一组悬浮件）。
              // 折叠状态常显，一眼看得出这里有东西被收起来了。
              !isEditing && node.children.length
                ? h(
                    'span',
                    {
                      className: 'wt-fold',
                      'data-tip': folded
                        ? '展开 ' + countDescendants(tree, node.id) + ' 个下级'
                        : '折叠下级（右键菜单里也有）',
                      onMouseDown: (event) => {
                        event.stopPropagation()
                        event.preventDefault()
                        toggleFold(node.id)
                      },
                    },
                    folded ? '+' : '−',
                  )
                : null,
              !isEditing && node.children.length && folded
                ? h(
                    'span',
                    { className: 'wt-fold-cnt', 'data-tip': '有 ' + countDescendants(tree, node.id) + ' 个下级被折叠' },
                    countDescendants(tree, node.id),
                  )
                : null,
              // 关联对话按钮：点它是「跳转」，不是「选中」。
              !isEditing && linkCount
                ? h(
                    'span',
                    {
                      className: 'wt-link',
                      title:
                        (linkCount > 1
                          ? '关联了 ' + linkCount + ' 段对话 · 点击打开第 1 段'
                          : '关联的对话：' + (node.links[0].title || '') + ' · 点击跳转'),
                      onMouseDown: (event) => {
                        event.stopPropagation()
                        event.preventDefault()
                        if (clickTimer.current) {
                          clearTimeout(clickTimer.current)
                          clickTimer.current = null
                        }
                        const first = node.links[0]
                        if (first) void openSession(first.id)
                      },
                    },
                    h(ChatGlyph, { size: 12 }),
                    linkCount > 1 ? h('span', { className: 'cnt' }, linkCount) : null,
                  )
                : null,
              isEditing
                ? null
                : h(
                    'span',
                    {
                      className: 'wt-add',
                      'data-tip': '新建下级（Tab）',
                      onMouseDown: (event) => {
                        event.stopPropagation()
                        event.preventDefault()
                        createChild(node.id)
                      },
                    },
                    '＋',
                  ),
              isEditing
                ? null
                : h(
                    'span',
                    {
                      className: 'wt-del',
                      'data-tip': '删除这个节点（右键菜单里也有）',
                      onMouseDown: (event) => {
                        event.stopPropagation()
                        event.preventDefault()
                        removeNode(node.id)
                      },
                    },
                    '×',
                  ),
            ),
          )
        }
      }

      const zoomPct = Math.round(view.k * 100)
      const zoomCenter = (factor) => {
        const el = canvasRef.current
        if (!el) return
        zoomAt(el.clientWidth / 2, el.clientHeight / 2, factor)
      }

      const menuNode = menu && menu.type === 'node' && tree ? tree.nodes[menu.id] : null

      // 菜单动作集中在这里，由菜单容器上的原生监听派发。
      const runMenuAction = (action, id) => {
        setMenu(null)
        if (action === 'edit') setEditing(id)
        else if (action === 'child') createChild(id)
        else if (action === 'sibling') createSibling(id)
        else if (action === 'toggle') toggleDone(id)
        else if (action === 'fold') toggleFold(id)
        else if (action === 'extract') extractSubtree(id)
        else if (action === 'detach') detachSubtree(id)
        else if (action === 'startLink') {
          setLinking({ nodeId: id })
          setError('点你想挂上去的新父节点（Esc 取消）')
        }
        else if (action === 'delete') removeNode(id)
      }

      runMenuActionRef.current = runMenuAction

      // 项目下拉：自绘，避免原生 select 在 Windows 上强制白底
      // 菜单项一律只用 data-* 标注意图，点击由挂载后的原生监听派发，
      // 完全绕开 React 合成事件（这条路上踩了两次坑）。
      //
      // ★ key 和 data-act 必须分开：
      //   同一个菜单里可能有多行同 act（例如多个「归到某树」），
      //   如果 React key 也用 act，就会重复 key，React 只保留第一行，
      //   后面的点击全部落空。所以 React key 单独用唯一值。
      let menuRowSeq = 0
      const menuRow = (key, label, hint, danger, extraClass, attrs) => {
        menuRowSeq += 1
        return h(
          'button',
          Object.assign(
            {
              key: key + '#' + menuRowSeq,
              type: 'button',
              'data-act': key,
              // ★ 把当前操作的节点 id 挂在每一项上。
              // 这样点击时能直接从 DOM 取，不依赖闭包里的 menu（见派发处的注释）。
              'data-id': menuNode && menuNode.id ? menuNode.id : undefined,
              className: 'wt-menu-item' + (danger ? ' danger' : '') + (extraClass || ''),
            },
            attrs || {},
          ),
          h('span', { className: 'wt-menu-name' }, label),
          hint ? h('span', { className: 'key' }, hint) : null,
        )
      }

      // 项目下拉：按 parentTreeId 分级显示，像文件管理器一样缩进。
      // 每行可以折叠；右键单行出「重命名 / 删除 / 合并 / 调整层级」。
      const treeRows = doc ? flattenTrees(doc) : []
      const foldedMap = treeFolded

      // 有折叠祖先的行不显示
      const visibleTreeRows = (() => {
        const out = []
        const hiddenBy = new Set()
        for (const row of treeRows) {
          if (row.tree.parentTreeId && hiddenBy.has(row.tree.parentTreeId)) {
            hiddenBy.add(row.tree.id)
            continue
          }
          out.push(row)
          if (foldedMap[row.tree.id]) hiddenBy.add(row.tree.id)
        }
        return out
      })()

      const projectsEl =
        menu && menu.type === 'projects'
          ? h(
              'div',
              {
                className: 'wt-menu',
                'data-menu': 'projects',
                style: {
                  left: Math.max(8, Math.min(menu.x, (window.innerWidth || 800) - 320)),
                  top: Math.max(8, Math.min(menu.y, (window.innerHeight || 600) - 300)),
                  minWidth: Math.max(menu.width || 150, 230),
                },
              },
              h(
                'div',
                { className: 'wt-menu-scroll' },
                visibleTreeRows.map((row) => {
                  const t = row.tree
                  const hasKids = treeRows.some((r) => r.tree.parentTreeId === t.id)
                  const isFolded = Boolean(foldedMap[t.id])
                  const isCurrent = tree && tree.id === t.id
                  return h(
                    'button',
                    {
                      key: t.id,
                      type: 'button',
                      'data-tree': t.id,
                      'data-id': t.id,
                      className: 'wt-menu-item wt-tree-row' + (isCurrent ? ' current' : ''),
                      'data-tip': t.name + (t.mirror ? '（与另一棵树同步）' : '') + '　右键可重命名/删除/调整层级',
                      onContextMenu: (event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        setMenu({ type: 'treeCtx', x: event.clientX, y: event.clientY, id: t.id })
                      },
                    },
                    // 折叠箭头（只有有子级时才可点）
                    h(
                      'span',
                      {
                        className: 'wt-tree-caret' + (hasKids ? '' : ' empty'),
                        'data-act': hasKids ? 'toggleTreeFold' : null,
                        'data-id': hasKids ? t.id : null,
                      },
                      hasKids ? (isFolded ? '▸' : '▾') : '',
                    ),
                    // 缩进
                    h('span', { className: 'wt-tree-indent', style: { width: row.depth * 14 } }),
                    h('span', { className: 'wt-menu-name' }, t.name),
                    t.mirror ? h('span', { className: 'wt-tree-badge', 'data-tip': '与源树同步' }, '⇄') : null,
                    isCurrent ? h('span', { className: 'key' }, '✓') : null,
                  )
                }),
              ),
              h('div', { className: 'wt-menu-sep' }),
              menuRow('newProject', '新建工作树（顶层）', '＋'),
              menuRow(
                'newChildProject',
                '在「' + ((tree && tree.name) || '当前') + '」下新建子级',
                '',
                false,
                '',
                { 'data-id': tree ? tree.id : null },
              ),
            )
          : null

      // 项目行右键 / 点「⋯」后的操作菜单
      const treeCtxEl =
        menu && menu.type === 'treeCtx'
          ? (() => {
              const target = doc && doc.trees ? doc.trees.find((t) => t.id === menu.id) : null
              if (!target) return null
              const others = (doc.trees || []).filter((t) => t.id !== target.id)
              return h(
                'div',
                {
                  className: 'wt-menu',
                  'data-menu': 'treeCtx',
                  style: {
                    left: Math.max(8, Math.min(menu.x, (window.innerWidth || 800) - 300)),
                    top: Math.max(8, Math.min(menu.y, (window.innerHeight || 600) - 400)),
                    minWidth: 250,
                  },
                },
                h('div', { className: 'wt-menu-title' }, target.name),
                menuRow('renameTree', '重命名', '', false, '', { 'data-id': target.id }),
                menuRow('newChildProject', '在此树下新建子级', '＋', false, '', { 'data-id': target.id }),
                h('div', { className: 'wt-menu-sep' }),
                h('div', { className: 'wt-menu-title' }, '把这个工作树归到…'),
                menuRow('moveTreeTo', '顶层（不归属任何树）', '', false, '', {
                  'data-move-tree': target.id,
                  'data-parent': '',
                }),
                others.length
                  ? h(
                      'div',
                      { className: 'wt-menu-scroll' },
                      others.map((o) =>
                        menuRow(
                          'moveTreeTo',
                          o.name,
                          target.parentTreeId === o.id ? '✓' : '',
                          false,
                          '',
                          { 'data-move-tree': target.id, 'data-parent': o.id },
                        ),
                      ),
                    )
                  : null,
                h('div', { className: 'wt-menu-sep' }),
                others.length
                  ? menuRow(
                      'mergeTree',
                      '把「' + target.name + '」整个合并进当前树',
                      '',
                      false,
                      '',
                      { 'data-id': target.id, 'data-tip': '复制它的全部节点到当前树，源树保留' },
                    )
                  : null,
                menuRow('deleteTree', '删除这棵工作树', '', true, '', { 'data-id': target.id }),
              )
            })()
          : null

      const sessionsEl =
        menu && menu.type === 'sessions'
          ? h(
              'div',
              {
                className: 'wt-menu',
                'data-menu': 'sessions',
                style: {
                  left: Math.max(8, Math.min(menu.x, (window.innerWidth || 800) - 320)),
                  top: Math.max(8, Math.min(menu.y, (window.innerHeight || 600) - 340)),
                  width: 300,
                },
              },
              h('div', { className: 'wt-menu-title' }, '关联一个对话到这个节点'),
              h(
                'div',
                { className: 'wt-menu-scroll' },
                sessions === null
                  ? h('div', { className: 'wt-menu-title' }, '正在读取对话列表…')
                  : sessions.length === 0
                    ? h(
                        'div',
                        { className: 'wt-menu-title' },
                        sessionError
                          ? '读不到对话列表：' + sessionError
                          : '这个设备上还没有任何对话',
                      )
                    : sessions.map((s) => {
                        const linked =
                          menuNode && Array.isArray(menuNode.links)
                            ? menuNode.links.some((l) => l.id === s.id)
                            : false
                        return h(
                          'button',
                          {
                            key: s.id,
                            type: 'button',
                            'data-session': s.id,
                            'data-title': String(s.title || ''),
                            'data-ws': String(s.workspace || ''),
                            className:
                              'wt-menu-item' + (linked ? ' current' : '') + (linked ? ' disabled' : ''),
                          },
                          h('span', { className: 'wt-menu-name' }, s.title || '（无标题）'),
                          linked
                            ? h('span', { className: 'key' }, '已关联')
                            : s.workspaceName
                              ? h('span', { className: 'sub' }, s.workspaceName)
                              : null,
                        )
                      }),
              ),
              h('div', { className: 'wt-menu-sep' }),
              menuRow('refreshSessions', '重新读取对话列表', '↻'),
            )
          : null

      // 已关联对话的管理菜单
      const linksEl =
        menu && menu.type === 'links' && menuNode
          ? h(
              'div',
              {
                className: 'wt-menu',
                'data-menu': 'links',
                style: {
                  left: Math.max(8, Math.min(menu.x, (window.innerWidth || 800) - 300)),
                  top: Math.max(8, Math.min(menu.y, (window.innerHeight || 600) - 320)),
                  width: 280,
                },
              },
              h('div', { className: 'wt-menu-title' }, '这个节点关联的对话'),
              h(
                'div',
                { className: 'wt-menu-scroll' },
                (menuNode.links || []).map((l) =>
                  h(
                    'button',
                    {
                      key: l.id,
                      type: 'button',
                      'data-open': l.id,
                      className: 'wt-menu-item',
                    },
                    h('span', { className: 'wt-menu-name' }, l.title || l.id),
                    h(
                      'span',
                      {
                        className: 'key',
                        'data-unlink': l.id,
                        title: '取消关联',
                        style: { marginLeft: 8 },
                      },
                      '×',
                    ),
                  ),
                ),
              ),
            )
          : null

      const menuEl = menuNode
        ? h(
            'div',
            {
              className: 'wt-menu',
              'data-menu': 'node',
              style: {
                left: Math.max(8, Math.min(menu.x, (window.innerWidth || 800) - 210)),
                top: Math.max(8, Math.min(menu.y, (window.innerHeight || 600) - 340)),
              },
            },
            menuRow('edit', '编辑文字', 'F2'),
            menuRow('child', '新建下级', 'Tab'),
            menuRow('sibling', '新建同级', 'Enter'),
            menuRow('toggle', isDone(menuNode) ? '标记为未完成' : '标记为已完成', '空格'),
            h('div', { className: 'wt-menu-sep' }),
            // 跨树搬运
            menuRow('copySubtree', '复制这棵子树', 'Ctrl+C'),
            menuRow('cutSubtree', '剪切这棵子树', 'Ctrl+X'),
            clip
              ? menuRow('pasteInto', '把剪贴板粘到这里（作为下级）', 'Ctrl+V')
              : menuRow('pasteInto', '剪贴板是空的', '', false, ' disabled'),
            clip
              ? menuRow('pasteRoot', '把剪贴板粘到本树顶层', '', false, '', { 'data-id': 'root' })
              : null,
            h('div', { className: 'wt-menu-sep' }),
            menuRow(
              'linkSession',
              '关联对话…',
              '',
              false,
              '',
              { 'data-id': menuNode.id },
            ),
            menuNode.links && menuNode.links.length
              ? menuRow('manageLinks', '管理关联（' + menuNode.links.length + '）', '')
              : null,
            h('div', { className: 'wt-menu-sep' }),
            menuNode.children.length
              ? menuRow('fold', menuNode.collapsed ? '展开下级' : '折叠下级', '')
              : null,
            menuRow(
              'extract',
              '以它为根另存为新工作树（自动同步）',
              '',
              false,
              '',
              { 'data-id': menuNode.id, 'data-tip': '原树保留，两边内容以后互相同步；坐标各自独立' },
            ),
            menuNode.parent
              ? menuRow(
                  'detach',
                  '从主树分离（成为独立根）',
                  '',
                  false,
                  '',
                  { 'data-id': menuNode.id, 'data-tip': '不断数据，只断开与父节点的连接' },
                )
              : null,
            h('div', { className: 'wt-menu-sep' }),
            // 改父节点：进入连线模式（也可以直接点节点上方那个 ^）
            menuRow(
              'startLink',
              '改父节点…（点这里再点新父节点）',
              '',
              false,
              '',
              { 'data-id': menuNode.id, 'data-tip': '选好后点任意一个节点，就挂到它下面' },
            ),
            menuRow(
              'delete',
              menuNode.children.length ? '删除（含下级）' : '删除节点',
              'Del',
              true,
            ),
          )
        : null

      const panel = h(
        'div',
        { className: 'wt-root' + (linking ? ' wt-linking' : '') },
        h('style', null, CSS),
        h(
          'div',
          { className: 'wt-top' },
          renaming
            ? h(EditBox, {
                initial: tree ? tree.name : '',
                placeholder: '项目名',
                multiline: false, // 项目名只需要一行
                onCommit: renameProject,
                onCancel: () => setRenaming(false),
              })
            : h(
                'button',
                {
                  className: 'wt-proj',
                  type: 'button',
                  'data-tip': '切换工作树（右键某一行可以重命名/删除/调整层级）',
                  onMouseDown: (event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    const rect = event.currentTarget.getBoundingClientRect()
                    setMenu((prev) =>
                      prev && prev.type === 'projects'
                        ? null
                        : { type: 'projects', x: rect.left, y: rect.bottom + 4, width: rect.width },
                    )
                  },
                },
                h('span', { className: 'wt-proj-name' }, tree ? tree.name : '（无项目）'),
                tree && tree.mirror
                  ? h('span', { className: 'wt-tree-badge', 'data-tip': '与源树互相同步' }, '⇄')
                  : null,
                h('span', { className: 'wt-caret' }, '▾'),
              ),
          h(
            'button',
            {
              className: 'wt-btn icon',
              'data-tip': '新建工作树（顶层）',
              onClick: () => addProject(),
            },
            '＋',
          ),
          h(
            'button',
            {
              className: 'wt-btn icon',
              'data-tip': '重命名当前工作树',
              disabled: renaming || !tree,
              onClick: () => setRenaming(true),
            },
            '✎',
          ),
          h(
            'button',
            {
              className: 'wt-btn icon',
              'data-tip': '撤销（Ctrl+Z）' + (undoDepth ? ' · 可撤销 ' + undoDepth + ' 步' : ' · 无可撤销'),
              disabled: undoDepth === 0,
              onClick: undo,
            },
            '↶',
          ),
          h(
            'button',
            {
              className: 'wt-btn primary',
              'data-tip': '新建节点（Enter）',
              onClick: () => createSibling(sel),
            },
            '＋',
          ),
          h('button', { className: 'wt-btn icon', 'data-tip': '缩小', onClick: () => zoomCenter(1 / 1.2) }, '−'),
          h('span', { className: 'wt-zoom' }, zoomPct + '%'),
          h('button', { className: 'wt-btn icon', 'data-tip': '放大', onClick: () => zoomCenter(1.2) }, '＋'),
          h('button', { className: 'wt-btn icon', 'data-tip': '铺满画面', onClick: fitAll }, '⤢'),
          h(
            'button',
            { className: 'wt-btn icon', 'data-tip': '重新自动排版（会覆盖手动摆放）', onClick: relayout },
            '⇉',
          ),
          // 全屏按钮已移除：DSH 右侧栏自带「全屏 / 收起侧边栏」，
          // 我们再做一份就是重复且容易让人困惑。
        ),
        conflict
          ? h(
              'div',
              { className: 'wt-banner' },
              h('span', { style: { flex: 1 } }, '另一个窗口改过这份数据，本次没保存'),
              h('button', { className: 'wt-btn', onClick: () => void load() }, '载入最新'),
            )
          : null,
        // 剪贴板提示：有内容时才出现，点一下可以粘到顶层
        clip
          ? h(
              'div',
              { className: 'wt-clip' },
              h('span', null, '剪贴板：' + (clip.rootText || clip.sourceTreeName || '子树') +
                '（' + clip.count + ' 个节点' + (clip.cut ? '，已剪切' : '') + '）'),
              h('span', { style: { flex: 1 } }),
              h(
                'button',
                {
                  className: 'wt-btn',
                  'data-tip': '粘到当前树的顶层',
                  onMouseDown: (event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    pasteSubtree(clip, null)
                  },
                },
                '粘到顶层',
              ),
              h(
                'button',
                {
                  className: 'wt-btn icon',
                  'data-tip': '清空剪贴板',
                  onMouseDown: (event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setClip(null)
                  },
                },
                '×',
              ),
            )
          : null,
        h(
          'div',
          {
            className: 'wt-canvas' + (panning ? ' panning' : ''),
            ref: canvasRef,
            tabIndex: 0,
            onKeyDown,
            onMouseDown: (event) => {
              if (menuRef.current) setMenu(null)
              if (sel) setSel(null)
              if (event.button === 0 || event.button === 1) startPan(event)
            },
            onDragStart: (event) => event.preventDefault(),
            onContextMenu: (event) => {
              // 右键空白画布：在鼠标位置新建一个孤立的空白节点。
              // 这是「先记下来，还没想好归到哪」的入口。
              event.preventDefault()
              event.stopPropagation()
              if (!tree) return
              const el = canvasRef.current
              if (!el) return
              const rect = el.getBoundingClientRect()
              // 屏幕坐标 → 世界坐标
              const wx = (event.clientX - rect.left - view.x) / view.k
              const wy = (event.clientY - rect.top - view.y) / view.k
              createOrphanNode(wx, wy)
            },
          },
          phase === 'failed'
            ? h(
                'div',
                { className: 'wt-empty' },
                '读不到数据：' + error,
                h('button', { className: 'wt-btn', onClick: () => void load() }, '重试'),
              )
            : phase === 'loading'
              ? h('div', { className: 'wt-empty' }, '正在读取…')
              : !tree || Object.keys(tree.nodes).length === 0
                ? h(
                    'div',
                    { className: 'wt-empty' },
                    h('span', null, '空白画布'),
                    h(
                      'button',
                      { className: 'wt-btn primary', onClick: () => createSibling(null) },
                      '写下第一件事',
                    ),
                  )
                : h(
                    'div',
                    {
                      className: 'wt-world',
                      style: { transform: 'translate(' + view.x + 'px, ' + view.y + 'px) scale(' + view.k + ')' },
                    },
                    h('svg', { className: 'wt-edges' }, edges),
                    // 连线上的「断开」按钮：默认隐藏，鼠标靠近连线（或悬停按钮）才浮现。
                    // 用 hoverEdge 记录当前悬停的是哪条线。
                    edgeCuts.map((cut) =>
                      h(
                        'span',
                        {
                          key: 'cut:' + cut.parentId + '>' + cut.childId,
                          className:
                            'wt-edge-cut' +
                            (hoverEdge &&
                            hoverEdge.parentId === cut.parentId &&
                            hoverEdge.childId === cut.childId
                              ? ' show'
                              : ''),
                          style: { left: cut.x - 9, top: cut.y - 9 },
                          'data-tip': '断开这条父子关系（点错可以 Ctrl+Z 撤销）',
                          onMouseDown: (event) => {
                            event.stopPropagation()
                            event.preventDefault()
                            cutEdge(cut.parentId, cut.childId)
                          },
                          // 从按钮移开就取消高亮
                          onMouseLeave: () => setHoverEdge(null),
                        },
                        '×',
                      ),
                    ),
                    // 连线的「热区」：一条很粗的透明线，鼠标靠近就能带出断开按钮。
                    // 这样不用精确指到 1.4px 的细线上。
                    edgeCuts.map((cut) =>
                      h('span', {
                        key: 'hit:' + cut.parentId + '>' + cut.childId,
                        className: 'wt-edge-hit',
                        style: { left: cut.x - 22, top: cut.y - 22 },
                        onMouseEnter: () =>
                          setHoverEdge({ parentId: cut.parentId, childId: cut.childId }),
                        onMouseLeave: () =>
                          setHoverEdge((prev) =>
                            prev &&
                            prev.parentId === cut.parentId &&
                            prev.childId === cut.childId
                              ? null
                              : prev,
                          ),
                      }),
                    ),
                    nodes,
                  ),
        ),
        h(
          'div',
          { className: 'wt-foot' },
          h('span', null, pending.length ? pending.length + ' 项未完成' : '全部完成'),
          error ? h('span', { className: 'err' }, error) : null,
          h('span', { style: { flex: 1 } }),
          h(
            'span',
            {
              'data-tip':
                '单击节点切换完成 · 拖动移动 · 右键菜单 · Tab 下级 · Enter 同级 · ' +
                '双击改名 · Ctrl+C/X/V 复制剪切粘贴 · Ctrl+Z 撤销 · 滚轮缩放',
            },
            saving ? '保存中…' : '已保存',
          ),
          undoDepth > 0
            ? h(
                'button',
                {
                  className: 'wt-btn icon',
                  'data-tip': '撤销（Ctrl+Z）· 可撤销 ' + undoDepth + ' 步',
                  style: { width: 20, height: 18, fontSize: 12 },
                  onClick: undo,
                },
                '↶',
              )
            : null,
        ),
      )

      const extras = [menuEl, projectsEl, sessionsEl, linksEl, treeCtxEl].filter(Boolean)
      return extras.length ? h(React.Fragment, null, panel, ...extras) : panel
    }

    // ------------------------------------------------------------ 入口按钮

    let __ctx = null

    function HeaderButton() {
      return h(
        'button',
        {
          type: 'button',
          title: '工作树',
          'aria-label': '工作树',
          onClick: () => {
            try {
              const sr = __ctx && typeof __ctx.get === 'function' ? __ctx.get('sidebarRight') : null
              if (!sr) return
              let activeKind = null
              try {
                const active = typeof sr.active === 'function' ? sr.active() : null
                activeKind = active && active.kind ? active.kind : null
              } catch {}
              const isOpen = typeof sr.isExpanded === 'function' ? sr.isExpanded() : false
              if (isOpen && activeKind === KIND) {
                if (typeof sr.toggleExpanded === 'function') sr.toggleExpanded()
              } else {
                sr.openTab(KIND)
              }
            } catch (error) {
              console.warn('[dsh-work-tree] 打开面板失败:', error)
            }
          },
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 26,
            height: 26,
            border: 'none',
            borderRadius: 6,
            background: 'transparent',
            color: 'inherit',
            cursor: 'pointer',
          },
        },
        h(TreeGlyph, { size: 15 }),
      )
    }

    // ------------------------------------------------------------ 注册

    return {
      // sessions / uiWorkspace / workspaces 都是可选增强：
      // 用 ctx.get 读取（它不要求写在 inject 里），缺了只是关联对话功能降级，
      // 不影响工作树本身。这样在旧版本 DSH 上也不会整块注册失败。
      inject: ['slots', 'sidebarRightTabs'],
      apply(ctx) {
        __ctx = ctx
        // 自绘提示框只装一次（模块级去重），负责所有 data-tip 元素
        try {
          installTipDelegation()
        } catch (err) {
          console.warn('[dsh-work-tree] tooltip 初始化失败:', err)
        }
        // 操作日志工具挂到 window 上，方便出问题时在控制台导出给我
        try {
          installLogTools()
        } catch (err) {
          console.warn('[dsh-work-tree] 操作日志初始化失败:', err)
        }
        try {
          console.info('[dsh-work-tree] client ready — 右侧栏「工作树」面板已注册')
        } catch {}

        ctx.effect(
          () =>
            ctx.sidebarRightTabs.register({
              id: PKG_ID,
              kind: KIND,
              priority: 'extension',
              keepMounted: true,
              title: () => '工作树',
              guide: [
                {
                  id: 'work-tree',
                  order: 40,
                  title: () => '工作树',
                  description: () => '自由摆放的节点图，手工记录',
                },
              ],
            }),
          'work-tree: tab type',
        )

        ctx.effect(
          () =>
            ctx.slots.inject('sidebar.right.pane.tab', () =>
              ctx.slots.register({ name: 'sidebar.right.pane.tab', key: PKG_ID }, WorkTreeBody),
            ),
          'work-tree: tab body',
        )

        ctx.effect(
          () =>
            ctx.slots.inject('conversation.session.header.actions', () =>
              ctx.slots.register(
                { name: 'conversation.session.header.actions', id: 'dsh-work-tree-open', order: 60 },
                HeaderButton,
              ),
            ),
          'work-tree: header button',
        )
      },
    }
  },
})
