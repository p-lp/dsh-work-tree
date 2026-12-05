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
    const MAX_W = 210
    const FONT = 13
    const LINE_H = 18 // 每行文字占的高度
    const PAD_X = 10 // 节点左右内边距
    const PAD_Y = 7 // 节点上下内边距
    const MAX_ROWS = 8 // 最多显示几行，再多就裁掉
    const LINK_W = 22 // 右侧「关联对话」色块占用的宽度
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

    /** 在 width 宽度内这一行会折成几行（估算，不量 DOM）。 */
    function wrapCount(line, avail) {
      const s = String(line)
      if (!s) return 1
      let rows = 1
      let cur = 0
      for (const ch of s) {
        const w = charW(ch.codePointAt(0))
        if (cur + w > avail && cur > 0) {
          rows += 1
          cur = w
        } else {
          cur += w
        }
      }
      return rows
    }

    function hasLinks(node) {
      return Boolean(node && Array.isArray(node.links) && node.links.length)
    }

    /**
     * 节点的尺寸。宽度按最长的一行算（有上限），高度按折行后的行数算。
     * 有横向关联对话块时，右侧预留它的位置。
     */
    function nodeSize(node) {
      const raw = node ? node.text : ''
      const lines = textLines(raw)
      const longest = lines.reduce((m, line) => Math.max(m, textWidth(line)), 0)
      const reserve = hasLinks(node) ? LINK_W : 0
      const w = clamp(Math.round(longest) + PAD_X * 2 + 10 + reserve, MIN_W, MAX_W)
      const avail = Math.max(24, w - PAD_X * 2 - reserve)
      let rows = 0
      for (const line of lines) rows += wrapCount(line, avail)
      rows = clamp(rows, 1, MAX_ROWS)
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
      return {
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
      '  --wt-danger:var(--dsw-alias-state-error-primary,#e5484d);',
      '  color:var(--wt-fg)}',
      '.wt-root{display:flex;flex-direction:column;height:100%;min-height:0;',
      '  --wt-canvas:color-mix(in srgb, #7c8496 7%, var(--wt-bg));',
      '  --wt-dot:color-mix(in srgb, #7c8496 26%, transparent);',
      '  font-size:13px}',
      '.wt-root.wt-full{position:fixed;inset:0;z-index:9999;background:var(--wt-bg);',
      '  box-shadow:0 0 0 1px var(--wt-line)}',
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
      '.wt-node.dragging{box-shadow:0 8px 20px rgba(0,0,0,.22);opacity:.95;',
      '  cursor:grabbing;z-index:5}',
      /* 多行文字：不限 white-space，超出行数上限才裁 */
      '.wt-label{flex:1;min-width:0;overflow:hidden;line-height:18px;',
      '  white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}',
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
      /* 关联对话色块：贴在节点最右侧 */
      '.wt-link{flex:none;margin-left:6px;width:14px;height:18px;border-radius:4px;',
      '  cursor:pointer;position:relative;',
      '  background:linear-gradient(180deg,#5c7cff,#3f5be0);',
      '  box-shadow:0 0 0 1px rgba(255,255,255,.22) inset,0 1px 4px rgba(77,107,254,.5)}',
      '.wt-link:hover{background:linear-gradient(180deg,#7b95ff,#4d6bfe);',
      '  box-shadow:0 0 0 1px rgba(255,255,255,.3) inset,0 0 9px rgba(77,107,254,.75)}',
      '.wt-link .cnt{position:absolute;right:-5px;top:-5px;min-width:12px;height:12px;',
      '  border-radius:6px;background:var(--wt-blue);color:#fff;font-size:9px;line-height:12px;',
      '  text-align:center;padding:0 2px;box-shadow:0 0 0 1.5px var(--wt-panel)}',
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
    ].join('\n')

    // ------------------------------------------------------------ 面板主体

    function WorkTreeBody() {
      const [doc, setDoc] = useState(null)
      const [phase, setPhase] = useState('loading')
      const [error, setError] = useState('')
      const [sel, setSel] = useState(null)
      const [editing, setEditing] = useState(null)
      const [conflict, setConflict] = useState(false)
      const [saving, setSaving] = useState(false)
      const [renaming, setRenaming] = useState(false)
      const [view, setView] = useState({ x: 20, y: 20, k: 1 })
      const [panning, setPanning] = useState(false)
      const [expanded, setExpanded] = useState(false)
      const [drag, setDrag] = useState(null)
      const [menu, setMenu] = useState(null)

      const docRef = useRef(null)
      const revRef = useRef(0)
      const undoRef = useRef([])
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

      useEffect(() => {
        docRef.current = doc
      }, [doc])

      useEffect(() => {
        menuRef.current = menu
      }, [menu])

      const tree = getTree(doc)

      // -------------------------------------------------------- 载入 / 保存

      const persist = useCallback(async () => {
        const current = docRef.current
        if (!current) return
        setSaving(true)
        try {
          const res = await fetch(API, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ rev: revRef.current, doc: current }),
          })
          if (res.status === 409) {
            setConflict(true)
            setSaving(false)
            return
          }
          if (!res.ok) {
            const payload = await res.json().catch(() => ({}))
            throw new Error(payload.error || 'HTTP ' + res.status)
          }
          const payload = await res.json()
          revRef.current = payload.rev
          setError('')
        } catch (err) {
          setError('保存失败：' + String((err && err.message) || err))
        } finally {
          setSaving(false)
        }
      }, [])

      const scheduleSave = useCallback(() => {
        if (saveTimer.current) clearTimeout(saveTimer.current)
        saveTimer.current = setTimeout(() => void persist(), 350)
      }, [persist])

      const commit = useCallback(
        (mutator, options) => {
          const prev = docRef.current
          if (!prev) return null
          const next = clone(prev)
          const result = mutator(next)
          if (!options || options.undo !== false) {
            undoRef.current.push(prev)
            if (undoRef.current.length > 60) undoRef.current.shift()
          }
          docRef.current = next
          setDoc(next)
          scheduleSave()
          return result
        },
        [scheduleSave],
      )

      const load = useCallback(async () => {
        setPhase('loading')
        try {
          const res = await fetch(API, { cache: 'no-store' })
          if (!res.ok) throw new Error('HTTP ' + res.status)
          const payload = await res.json()
          revRef.current = payload.rev || 0

          // 老数据没有坐标：补一次初始摆放
          const incoming = payload.doc
          let migrated = false
          if (incoming && Array.isArray(incoming.trees)) {
            for (const t of incoming.trees) migrated = ensurePositions(t) || migrated
          }

          docRef.current = incoming
          setDoc(incoming)
          setPhase('ready')
          setError('')
          setConflict(false)
          const first = getTree(incoming)
          setSel((current) => current || (first && first.focusId) || null)
          if (migrated) scheduleSave()
        } catch (err) {
          setPhase('failed')
          setError(String((err && err.message) || err))
        }
      }, [scheduleSave])

      useEffect(() => {
        void load()
        return () => {
          if (saveTimer.current) clearTimeout(saveTimer.current)
          if (clickTimer.current) clearTimeout(clickTimer.current)
        }
      }, [load])

      const undo = useCallback(() => {
        const prev = undoRef.current.pop()
        if (!prev) return
        docRef.current = prev
        setDoc(prev)
        scheduleSave()
      }, [scheduleSave])

      // -------------------------------------------------------- 视图

      const fitAll = useCallback(() => {
        const el = canvasRef.current
        if (!el) return
        const width = el.clientWidth
        const height = el.clientHeight
        if (!width || !height) return
        const t = getTree(docRef.current)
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

      useEffect(() => {
        const t = setTimeout(() => fitRef.current && fitRef.current(), 60)
        return () => clearTimeout(t)
      }, [expanded])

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
          const t = getTree(docRef.current)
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
          })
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
          if (!docRef.current) return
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
          })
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
          })
          if (created) {
            setSel(created)
            setEditing(created)
          }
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
          })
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
          })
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
        })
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
          const t = docRef.current ? getTree(docRef.current) : null
          setSel(t ? t.focusId : null)
          setEditing(null)
          fittedFor.current = null
        },
        [commit],
      )

      const addProject = useCallback(() => {
        const created = commit((next) => {
          const rootId = newId('n')
          const node = makeNode(null, '', 40, 40)
          node.id = rootId
          const treeId = newId('t')
          next.trees.push({
            id: treeId,
            name: '新项目 ' + next.trees.length,
            roots: [rootId],
            nodes: { [rootId]: node },
            focusId: rootId,
            stack: [],
            updatedAt: Date.now(),
          })
          next.activeTreeId = treeId
          return rootId
        })
        setSel(created)
        setEditing(created)
        fittedFor.current = null
      }, [commit])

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
          })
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
          })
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
          })
        },
        [commit],
      )

      /**
       * 以某个节点为根，把它的整棵子树另存为一个新的工作树。
       * 原工作树保持不变 —— 用户要的是「同一份记录，多一个独立视角」。
       */
      const extractSubtree = useCallback(
        (rootId, name) => {
          const newTreeId = commit((next) => {
            const t = getTree(next)
            if (!t || !t.nodes[rootId]) return null
            const ids = collectSubtree(t, rootId, [])
            // 以原树里子树的最小左上角为基准平移，新树从 (40,40) 开始摆。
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
              copy.id = src.id // 节点 id 保留，链接与撤销栈都更好懂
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
              origin: { treeId: t.id, nodeId: rootId },
              stack: [],
              updatedAt: Date.now(),
            })
            next.activeTreeId = treeId
            return treeId
          })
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
          })
          setSel(nextSel)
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

          const id = menu.id
          runMenuActionRef.current(act, id)
        }
        // 用 click 阶段捕获：mousedown 已被关闭逻辑用掉
        document.addEventListener('click', onClick, true)
        return () => document.removeEventListener('click', onClick, true)
      }, [
        menu,
        tree,
        switchTree,
        addProject,
        loadSessions,
        linkSession,
        unlinkSession,
        openSession,
        setMenu,
      ])

      // -------------------------------------------------------- 键盘

      const onKeyDown = useCallback(
        (event) => {
          if (editing) return
          const meta = event.ctrlKey || event.metaKey

          if (meta && event.key.toLowerCase() === 'z') {
            event.preventDefault()
            undo()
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
          if (event.key === 'Escape') {
            event.preventDefault()
            if (expanded) setExpanded(false)
            else setSel(null)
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
        [createChild, createSibling, editing, expanded, removeNode, sel, setFocus, toggleDone, tree, undo],
      )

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
      if (tree) {
        for (const node of Object.values(tree.nodes)) {
          const p = posOf(node.id)
          if (!p) continue
          for (const childId of node.children) {
            const c = posOf(childId)
            if (!c) continue
            const onPath = selectedPath.has(node.id) && selectedPath.has(childId)
            let d
            if (c.y >= p.y + p.h / 2) {
              const y1 = p.y + p.h / 2
              const y2 = c.y - c.h / 2
              const mid = (y1 + y2) / 2
              d = 'M ' + p.x + ' ' + y1 + ' C ' + p.x + ' ' + mid + ', ' + c.x + ' ' + mid +
                ', ' + c.x + ' ' + y2
            } else {
              // 子节点被拖到父节点上方或侧面：改成横向连接
              const x1 = c.x >= p.x ? p.x + p.w / 2 : p.x - p.w / 2
              const x2 = c.x >= p.x ? c.x - c.w / 2 : c.x + c.w / 2
              const mid = (x1 + x2) / 2
              d = 'M ' + x1 + ' ' + p.y + ' C ' + mid + ' ' + p.y + ', ' + mid + ' ' +
                c.y + ', ' + x2 + ' ' + c.y
            }
            edges.push(
              h('path', {
                key: node.id + '>' + childId,
                className: 'wt-edge' + (onPath ? ' onpath' : ''),
                d,
              }),
            )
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
                  (isDragging ? ' dragging' : '') +
                  (!label && !isEditing ? ' empty' : ''),
                style: { left: p.x - p.w / 2, top: p.y - p.h / 2, width: p.w, height: p.h },
                title:
                  (label || '（空）') +
                  (done ? ' · 已完成' : ' · 未完成') +
                  (linkCount ? ' · 关联 ' + linkCount + ' 个对话' : '') +
                  (folded ? ' · 已折叠 ' + countDescendants(tree, node.id) + ' 个下级' : ''),
                onMouseDown: (event) => {
                  event.stopPropagation()
                  if (canvasRef.current) canvasRef.current.focus()
                  if (menuRef.current) setMenu(null)
                  if (editing && editing !== node.id) setEditing(null)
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
              // 折叠按钮：有下级才出现，位置在节点正下方（跟 ＋ / × 一组悬浮件）。
              // 折叠状态常显，一眼看得出这里有东西被收起来了。
              !isEditing && node.children.length
                ? h(
                    'span',
                    {
                      className: 'wt-fold',
                      title: folded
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
                    { className: 'wt-fold-cnt', title: '有 ' + countDescendants(tree, node.id) + ' 个下级被折叠' },
                    countDescendants(tree, node.id),
                  )
                : null,
              // 关联对话色块：点它是「跳转」，不是「选中」。
              !isEditing && linkCount
                ? h(
                    'span',
                    {
                      className: 'wt-link',
                      title:
                        '跳到关联对话' +
                        (linkCount > 1 ? '（共 ' + linkCount + ' 个，点击打开第 1 个）' : ''),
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
                    linkCount > 1 ? h('span', { className: 'cnt' }, linkCount) : null,
                  )
                : null,
              isEditing
                ? null
                : h(
                    'span',
                    {
                      className: 'wt-add',
                      title: '新建下级（Tab）',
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
                      title: '删除这个节点（右键菜单里也有）',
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
        else if (action === 'delete') removeNode(id)
      }

      runMenuActionRef.current = runMenuAction

      // 项目下拉：自绘，避免原生 select 在 Windows 上强制白底
      // 菜单项一律只用 data-* 标注意图，点击由挂载后的原生监听派发，
      // 完全绕开 React 合成事件（这条路上踩了两次坑）。
      const menuRow = (key, label, hint, danger, extraClass, attrs) =>
        h(
          'button',
          Object.assign(
            {
              key,
              type: 'button',
              'data-act': key,
              className: 'wt-menu-item' + (danger ? ' danger' : '') + (extraClass || ''),
            },
            attrs || {},
          ),
          h('span', { className: 'wt-menu-name' }, label),
          hint ? h('span', { className: 'key' }, hint) : null,
        )

      const projectsEl =
        menu && menu.type === 'projects'
          ? h(
              'div',
              {
                className: 'wt-menu',
                'data-menu': 'projects',
                style: {
                  left: Math.max(8, Math.min(menu.x, (window.innerWidth || 800) - 200)),
                  top: Math.max(8, Math.min(menu.y, (window.innerHeight || 600) - 240)),
                  minWidth: Math.max(menu.width || 150, 150),
                },
              },
              (doc ? doc.trees : []).map((t) =>
                h(
                  'button',
                  {
                    key: t.id,
                    type: 'button',
                    'data-tree': t.id,
                    className: 'wt-menu-item' + (tree && tree.id === t.id ? ' current' : ''),
                  },
                  h('span', { className: 'wt-menu-name' }, t.name),
                  tree && tree.id === t.id ? h('span', { className: 'key' }, '✓') : null,
                ),
              ),
              h('div', { className: 'wt-menu-sep' }),
              menuRow('newProject', '新建项目', '＋'),
            )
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
              '以它为根另存为新工作树',
              '',
              false,
              '',
              { 'data-id': menuNode.id, title: '复制整棵子树成一个独立项目，原树保留' },
            ),
            menuNode.parent
              ? menuRow(
                  'detach',
                  '从主树分离（成为独立根）',
                  '',
                  false,
                  '',
                  { 'data-id': menuNode.id, title: '不断数据，只断开与父节点的连接' },
                )
              : null,
            h('div', { className: 'wt-menu-sep' }),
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
        { className: 'wt-root' + (expanded ? ' wt-full' : '') },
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
                  title: '切换项目',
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
                h('span', { className: 'wt-caret' }, '▾'),
              ),
          h('button', { className: 'wt-btn icon', title: '新建项目', onClick: addProject }, '＋'),
          h(
            'button',
            {
              className: 'wt-btn icon',
              title: '重命名当前项目',
              disabled: renaming || !tree,
              onClick: () => setRenaming(true),
            },
            '✎',
          ),
          h(
            'button',
            {
              className: 'wt-btn primary',
              title: '新建节点（Enter）',
              onClick: () => createSibling(sel),
            },
            '＋',
          ),
          h('button', { className: 'wt-btn icon', title: '缩小', onClick: () => zoomCenter(1 / 1.2) }, '−'),
          h('span', { className: 'wt-zoom' }, zoomPct + '%'),
          h('button', { className: 'wt-btn icon', title: '放大', onClick: () => zoomCenter(1.2) }, '＋'),
          h('button', { className: 'wt-btn icon', title: '铺满画面', onClick: fitAll }, '⤢'),
          h(
            'button',
            { className: 'wt-btn icon', title: '重新自动排版（会覆盖手动摆放）', onClick: relayout },
            '⇉',
          ),
          h(
            'button',
            {
              className: 'wt-btn icon',
              title: expanded ? '退出全屏（Esc）' : '全屏展开',
              onClick: () => setExpanded(!expanded),
            },
            expanded ? '⤡' : '⛶',
          ),
        ),
        conflict
          ? h(
              'div',
              { className: 'wt-banner' },
              h('span', { style: { flex: 1 } }, '另一处改过，本次没保存'),
              h('button', { className: 'wt-btn', onClick: () => void load() }, '载入最新'),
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
            onContextMenu: (event) => event.preventDefault(),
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
            { title: '单击节点切换完成 · 拖动节点移动位置 · 右键出菜单 · Tab 下级 · Enter 同级 · 双击改名 · 滚轮缩放' },
            saving ? '保存中…' : '已保存',
          ),
        ),
      )

      const extras = [menuEl, projectsEl, sessionsEl, linksEl].filter(Boolean)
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
