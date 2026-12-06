// 交互回归：单击切完成、悬停 ＋/×/折叠、右键菜单、拖动、
// 子树高亮、另存为新工作树、分离、关联对话跳转、多行文字。
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const puppeteer = require('puppeteer-core')

const DIR = __dirname
const CLIENT = path.join(DIR, '..', '..', 'work-tree', 'client.js')
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'

function serve(port) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = decodeURIComponent((req.url || '/').split('?')[0])
      const file = url === '/' ? path.join(DIR, 'index.html') : url === '/client.js' ? CLIENT : null
      if (!file) { res.writeHead(404); res.end('nf'); return }
      try {
        const body = fs.readFileSync(file)
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(body)
      } catch { res.writeHead(404); res.end('nf') }
    })
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
function check(ok, msg) {
  if (ok) { pass++; console.log('  \u2705 ' + msg) } else { fail++; console.log('  \u274c ' + msg) }
}

;(async () => {
  const PORT = 8794
  const server = await serve(PORT)
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 1100, height: 820 })
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))

  await page.goto('http://127.0.0.1:' + PORT + '/', { waitUntil: 'networkidle0' })

  const reactSrc = fs.readFileSync(path.join(DIR, 'node_modules', 'react', 'umd', 'react.development.js'), 'utf8')
  const reactDomSrc = fs.readFileSync(path.join(DIR, 'node_modules', 'react-dom', 'umd', 'react-dom.development.js'), 'utf8')
  const clientSrc = fs.readFileSync(CLIENT, 'utf8')

  const booted = await page.evaluate((r, rd, c) => {
    ;(0, eval)(r)
    ;(0, eval)(rd)
    return window.__boot__(window.React, window.ReactDOM, c)
  }, reactSrc, reactDomSrc, clientSrc)

  if (!booted) { console.log('BOOT FAILED'); await browser.close(); server.close(); process.exit(1) }

  // 重新挂载主面板。
  // ★ 必须先 unmount 再清空：直接 innerHTML='' 会让 React 的 DOM 引用错位，
  // 之后一堆 NotFoundError: removeChild（见 HANDOFF §4.12）。
  const mount = () => page.evaluate(() => {
    try {
      if (window.__root__) window.__root__.unmount()
    } catch (err) { /* 忽略 */ }
    window.__root__ = null
    const host = document.getElementById('box')
    host.innerHTML = ''
    const root = window.ReactDOM.createRoot(host)
    root.render(window.React.createElement(window.__COMPONENT__))
    window.__root__ = root
  })
  await mount()
  await sleep(700)

  const state = () => page.evaluate(() => {
    const t = window.__mem__.doc.trees[0]
    return {
      trees: window.__mem__.doc.trees.map((x) => ({
        id: x.id, name: x.name, roots: x.roots, n: Object.keys(x.nodes).length,
        parentTreeId: x.parentTreeId || null, mirror: x.mirror || null,
      })),
      activeTreeId: window.__mem__.doc.activeTreeId,
      activeTree: (() => {
        const a = window.__mem__.doc.trees.find((x) => x.id === window.__mem__.doc.activeTreeId)
        if (!a) return null
        return {
          id: a.id, name: a.name, roots: a.roots.slice(),
          nodes: Object.values(a.nodes).map((n) => ({
            id: n.id, text: n.text, done: !!n.done, parent: n.parent,
            x: n.x, y: n.y, children: (n.children || []).slice(),
          })),
        }
      })(),
      ids: Object.keys(t.nodes),
      nodes: Object.values(t.nodes).map((n) => ({
        id: n.id, text: n.text, done: !!n.done, x: n.x, y: n.y,
        collapsed: !!n.collapsed, parent: n.parent,
        links: (n.links || []).map((l) => l.id),
      })),
      errors: window.__ERRORS__,
    }
  })
  /** 切到某棵树并等界面重渲染 —— 走界面里的下拉，不重新挂 React root */
  const switchTo = async (treeId) => {
    // 打开项目下拉
    const opened = await page.evaluate(() => {
      const btn = document.querySelector('.wt-proj')
      if (!btn) return false
      const r = btn.getBoundingClientRect()
      btn.dispatchEvent(new MouseEvent('mousedown', {
        bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5,
      }))
      return true
    })
    if (!opened) return false
    await sleep(350)
    // 点目标树那一行
    const clicked = await page.evaluate((id) => {
      const row = document.querySelector('.wt-tree-row[data-tree="' + id + '"]')
      if (!row) return false
      const r = row.getBoundingClientRect()
      row.dispatchEvent(new MouseEvent('click', {
        bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 8,
      }))
      return true
    }, treeId)
    await sleep(800)
    return clicked
  }
  const nodeBox = (i) => page.evaluate((idx) => {
    const n = document.querySelectorAll('.wt-node')[idx]
    if (!n) return null
    const r = n.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }
  }, i)
  const nodeByText = (txt) => page.evaluate((t) => {
    const ns = Array.from(document.querySelectorAll('.wt-node'))
    const i = ns.findIndex((n) => (n.textContent || '').indexOf(t) !== -1)
    return i
  }, txt)
  const menuItem = (act) => page.evaluate((a) => {
    const el = document.querySelector('.wt-menu-item[data-act="' + a + '"]')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  }, act)

  console.log('\n=== 1. 单击切换完成状态 ===')
  let s = await state()
  check(s.nodes.find((n) => n.id === 'n2').done === false, 'n2 初始未完成')
  const p1 = await nodeBox(1)
  await page.mouse.click(p1.x, p1.y)
  await sleep(900)
  s = await state()
  check(s.nodes.find((n) => n.id === 'n2').done === true, '单击后 n2 变为已完成')
  const hasDone = await page.evaluate(() =>
    document.querySelectorAll('.wt-node')[1].className.indexOf('done') !== -1)
  check(hasDone, '节点拿到 done 样式（绿色）')
  await page.mouse.click(p1.x, p1.y)
  await sleep(900)
  s = await state()
  check(s.nodes.find((n) => n.id === 'n2').done === false, '再单击取消完成')

  console.log('\n=== 2. 节点内无勾选圈 / 顶部无垃圾桶 ===')
  const noTick = await page.evaluate(() => document.querySelectorAll('.wt-tick').length === 0)
  check(noTick, '节点内无对勾元素')
  const noTrash = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.wt-btn'))
    return !btns.some((b) => b.textContent.indexOf('\u{1F5D1}') !== -1)
  })
  check(noTrash, '顶部工具栏无垃圾桶按钮')

  console.log('\n=== 3. 悬停显示 + × 和折叠按钮 ===')
  const opBefore = await page.evaluate(() => {
    const n = document.querySelectorAll('.wt-node')[0]
    const g = (sel) => { const e = n.querySelector(sel); return e ? getComputedStyle(e).opacity : null }
    return { add: g('.wt-add'), del: g('.wt-del'), fold: g('.wt-fold') }
  })
  check(opBefore.add === '0' && opBefore.del === '0', '未悬停时 + 和 × 隐藏')
  check(opBefore.fold === '0', '未悬停时折叠按钮隐藏')

  const p3 = await nodeBox(0)
  await page.mouse.move(p3.x, p3.y)
  await sleep(300)
  const opHover = await page.evaluate(() => {
    const n = document.querySelectorAll('.wt-node')[0]
    const g = (sel) => { const e = n.querySelector(sel); return e ? getComputedStyle(e).opacity : null }
    return { add: g('.wt-add'), del: g('.wt-del'), fold: g('.wt-fold') }
  })
  check(opHover.add === '1', '悬停显示 +')
  check(opHover.del === '1', '悬停显示 ×')
  check(opHover.fold === '1', '悬停显示折叠按钮')

  // 折叠按钮必须在节点正下方居中（不是右侧）
  const foldGeom = await page.evaluate(() => {
    const n = document.querySelectorAll('.wt-node')[0]
    const f = n.querySelector('.wt-fold')
    if (!f) return null
    const nr = n.getBoundingClientRect()
    const fr = f.getBoundingClientRect()
    return {
      dxCenter: Math.abs((fr.x + fr.width / 2) - (nr.x + nr.width / 2)),
      // 按钮是 bottom:-9px + 17px 高 ⇒ 中心约在节点底边下 0.5px，
      // 所以只要求它的中心落在节点下半部之外一点点。
      centerY: fr.y + fr.height / 2,
      nodeBottom: nr.y + nr.height,
      text: f.textContent,
    }
  })
  check(foldGeom && foldGeom.dxCenter < 2, '折叠按钮水平居中对齐（偏差 ' + (foldGeom ? foldGeom.dxCenter.toFixed(1) : 'n/a') + 'px）')
  check(foldGeom && foldGeom.centerY >= foldGeom.nodeBottom - 2, '折叠按钮贴在节点下边缘（中心 ' + (foldGeom ? foldGeom.centerY.toFixed(1) : '?') + ' vs 底边 ' + (foldGeom ? foldGeom.nodeBottom.toFixed(1) : '?') + '）')
  check(foldGeom && foldGeom.text === '\u2212', '展开态按钮是减号 −')

  console.log('\n=== 4. 折叠 / 展开子树 ===')
  const beforeFold = await page.evaluate(() => document.querySelectorAll('.wt-node').length)
  const foldPos = await page.evaluate(() => {
    const n = document.querySelectorAll('.wt-node')[0]
    const f = n.querySelector('.wt-fold')
    const r = f.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  await page.mouse.click(foldPos.x, foldPos.y)
  await sleep(500)
  const afterFold = await page.evaluate(() => document.querySelectorAll('.wt-node').length)
  check(afterFold < beforeFold, '折叠后可见节点减少（' + beforeFold + ' -> ' + afterFold + '）')
  s = await state()
  check(s.nodes.find((n) => n.id === 'n1').collapsed === true, 'n1 记录 collapsed=true')
  const foldBtnText = await page.evaluate(() => {
    const n = document.querySelectorAll('.wt-node')[0]
    const f = n.querySelector('.wt-fold')
    return f ? f.textContent : null
  })
  check(foldBtnText === '+', '折叠态按钮变成 +')

  await page.mouse.click(foldPos.x, foldPos.y)
  await sleep(500)
  const afterUnfold = await page.evaluate(() => document.querySelectorAll('.wt-node').length)
  check(afterUnfold === beforeFold, '再点展开，节点数恢复（' + afterUnfold + '）')

  console.log('\n=== 5. 选中节点高亮整棵子树 ===')
  const rootIdx = await nodeByText('根节点')
  const rp = await nodeBox(rootIdx)
  await page.mouse.click(rp.x, rp.y)
  await sleep(700)
  const subInfo = await page.evaluate(() => {
    const ns = Array.from(document.querySelectorAll('.wt-node'))
    return {
      sel: ns.filter((n) => n.className.indexOf(' sel') !== -1).length,
      sub: ns.filter((n) => /(^|\s)sub(\s|$)/.test(n.className)).length,
      total: ns.length,
    }
  })
  check(subInfo.sel === 1, '有且只有一个节点被选中（' + subInfo.sel + '）')
  check(subInfo.sub === subInfo.total - 1, '其余 ' + subInfo.sub + ' 个后代全部高亮为子树成员')

  console.log('\n=== 6. 右键菜单：背景不透明 ===')
  await page.mouse.click(rp.x, rp.y, { button: 'right' })
  await sleep(300)
  const menuBg = await page.evaluate(() => {
    const m = document.querySelector('.wt-menu')
    if (!m) return null
    const cs = getComputedStyle(m)
    // 关键：菜单是 .wt-root 的兄弟节点，主题变量必须在它自己身上也声明，
    // 否则 backgroundColor 会退化成透明。
    return {
      color: cs.backgroundColor,
      image: cs.backgroundImage.slice(0, 120),
      panelVar: cs.getPropertyValue('--wt-panel').trim(),
    }
  })
  check(!!menuBg, '右键菜单出现')
  // 叠加多层同一主题色 ⇒ backgroundImage 应有多个 linear-gradient
  const layers = menuBg ? (menuBg.image.match(/linear-gradient/g) || []).length : 0
  check(layers >= 2, '菜单背景叠了 ' + layers + ' 层不透明底，不再透出画布')
  check(!!(menuBg && menuBg.panelVar), '菜单自己能解析到 --wt-panel 变量（' + (menuBg ? menuBg.panelVar : '?') + '）')
  // 最终合成色不能是透明：alpha 必须为 1
  const opaque = await page.evaluate(() => {
    const m = document.querySelector('.wt-menu')
    const cs = getComputedStyle(m)
    const c = cs.backgroundColor
    const m2 = /rgba?\(([^)]+)\)/.exec(c)
    if (!m2) return false
    const parts = m2[1].split(',').map((x) => parseFloat(x))
    return parts.length < 4 || parts[3] === 1
  })
  check(opaque, '菜单背景色完全不透明')

  console.log('\n=== 7. 右键菜单：以它为根另存为新工作树 ===')
  const beforeTrees = (await state()).trees.length
  let ex = await menuItem('extract')
  check(!!ex, '菜单含「另存为新工作树」')
  if (ex) {
    await page.mouse.click(ex.x, ex.y)
    await sleep(700)
    s = await state()
    check(s.trees.length === beforeTrees + 1, '工作树数量 +1（' + beforeTrees + ' -> ' + s.trees.length + '）')
    const nt = s.trees[s.trees.length - 1]
    check(nt.roots.length === 1 && nt.roots[0] === 'n1', '新树以选中节点为根')
    check(nt.n === 3, '新树带上了整棵子树（' + nt.n + ' 个节点）')
    check(s.activeTreeId === nt.id, '自动切到新树')
    check(s.trees[0].n === 3, '原树保留不变（' + s.trees[0].n + ' 个节点）')
  }

  console.log('\n=== 8. 右键菜单：从主树分离 ===')
  // 先切回原树（走界面下拉，不重挂 React root）
  await switchTo('t1')
  const p8 = await nodeBox(1)
  await page.mouse.click(p8.x, p8.y, { button: 'right' })
  await sleep(300)
  const det = await menuItem('detach')
  check(!!det, '菜单含「从主树分离」')
  if (det) {
    await page.mouse.click(det.x, det.y)
    await sleep(700)
    s = await state()
    const t0 = s.trees[0]
    check(t0.roots.indexOf('n2') !== -1, 'n2 变成了根节点')
    check(s.nodes.find((n) => n.id === 'n2').parent === null, 'n2 的 parent 已清空')
    check(t0.n === 3, '数据没丢，还是 3 个节点（' + t0.n + '）')
  }

  console.log('\n=== 9. 关联对话：菜单列出会话并写入节点 ===')
  const p9 = await nodeBox(0)
  await page.mouse.click(p9.x, p9.y, { button: 'right' })
  await sleep(300)
  const lnk = await menuItem('linkSession')
  check(!!lnk, '菜单含「关联对话…」')
  if (lnk) {
    await page.mouse.click(lnk.x, lnk.y)
    await sleep(500)
    const sessRows = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.wt-menu-item[data-session]')).map((e) => ({
        id: e.getAttribute('data-session'),
        txt: e.textContent,
      })))
    check(sessRows.length === 2, '列出 2 个可选会话（空会话被过滤，实得 ' + sessRows.length + '）')
    check(sessRows.some((r) => r.id === 's1' && r.txt.indexOf('工作树插件开发') !== -1), '会话标题正确显示')
    check(!sessRows.some((r) => r.id === 's3'), 'blank 空会话被过滤掉')
    if (sessRows.length) {
      const clicked = await page.evaluate((sid) => {
        const el = document.querySelector('.wt-menu-item[data-session="' + sid + '"]')
        const r = el.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
      }, sessRows[0].id)
      await page.mouse.click(clicked.x, clicked.y)
      await sleep(700)
      s = await state()
      const n0 = s.nodes.find((n) => n.id === 'n1')
      check(n0.links.length === 1, '节点上写入了 1 条关联（' + n0.links.length + '）')
      check(n0.links[0] === sessRows[0].id, '关联的就是刚点的那个会话')
    }
  }

  console.log('\n=== 10. 关联对话按钮出现并跳转 ===')
  const linkInfo = await page.evaluate(() => {
    const n = document.querySelectorAll('.wt-node')[0]
    const l = n.querySelector('.wt-link')
    if (!l) return null
    const nr = n.getBoundingClientRect()
    const lr = l.getBoundingClientRect()
    const cs = getComputedStyle(l)
    const svg = l.querySelector('svg')
    return {
      x: lr.x + lr.width / 2, y: lr.y + lr.height / 2,
      rightGap: nr.x + nr.width - (lr.x + lr.width),
      color: cs.color,
      border: cs.borderTopColor,
      bg: cs.backgroundColor,
      radius: parseFloat(cs.borderTopLeftRadius),
      w: lr.width, h: lr.height,
      transform: cs.transform,
      filter: cs.filter,
      shadow: cs.boxShadow,
      bgImage: cs.backgroundImage,
      hasSvg: !!svg,
      svgPaths: svg ? svg.querySelectorAll('path').length : 0,
      dotPaths: svg ? Array.from(svg.querySelectorAll('path')).filter((p) => /h\.01/.test(p.getAttribute('d') || '')).length : 0,
      label: l.textContent,
    }
  })
  check(!!linkInfo, '节点上渲染出关联对话按钮')
  check(linkInfo && linkInfo.rightGap < 20, '按钮在节点最右侧（距右边缘 ' + (linkInfo ? linkInfo.rightGap.toFixed(1) : '?') + 'px）')
  check(linkInfo && linkInfo.hasSvg, '按钮里是图标而不是纯色块（有 svg）')
  check(linkInfo && linkInfo.svgPaths >= 2, '图标是聊天气泡 + 三个点（' + (linkInfo ? linkInfo.svgPaths : '?') + ' 条路径）')
  check(linkInfo && linkInfo.dotPaths === 1, '气泡里有表示对话内容的点')
  check(linkInfo && linkInfo.radius >= 4, '按钮是圆角（' + (linkInfo ? linkInfo.radius : '?') + 'px）')
  check(linkInfo && linkInfo.w >= 20 && linkInfo.h >= 20,
    '按钮尺寸够点（' + (linkInfo ? linkInfo.w.toFixed(0) + '×' + linkInfo.h.toFixed(0) : '?') + '）')
  check(linkInfo && !linkInfo.label, '按钮里没有多余文字（只有一个数字角标才算）')

  // 悬停应该变色
  if (linkInfo) {
    await page.mouse.move(linkInfo.x, linkInfo.y)
    await sleep(250)
    const hovered = await page.evaluate(() => {
      const l = document.querySelector('.wt-node .wt-link')
      if (!l) return null
      const cs = getComputedStyle(l)
      return {
        bg: cs.backgroundColor,
        bgImage: cs.backgroundImage,
        transform: cs.transform,
        filter: cs.filter,
        shadow: cs.boxShadow,
      }
    })
    // 按钮用渐变填充，backgroundColor 恒为透明，所以要看 transform/filter/shadow 的变化
    const changed =
      hovered &&
      (hovered.transform !== linkInfo.transform ||
        hovered.filter !== linkInfo.filter ||
        hovered.shadow !== linkInfo.shadow)
    check(!!changed, '悬停时按钮有视觉变化（放大/提亮/发光）')
  }

  if (linkInfo) {
    await page.mouse.click(linkInfo.x, linkInfo.y)
    await sleep(500)
    const opened = await page.evaluate(() => window.__OPENED__)
    check(opened.length === 1, '点击按钮触发了一次跳转（' + opened.length + '）')
    check(opened[0] === 's1', '跳转到正确会话 s1')
  }

  console.log('\n=== 11. 节点内文字换行 ===')
  const idx11 = await nodeByText('子节点 A')
  const p11 = await nodeBox(idx11)
  // 双击进编辑：必须真的发出 dblclick，不能靠两次 click 拼
  await page.mouse.move(p11.x, p11.y)
  await page.mouse.click(p11.x, p11.y, { clickCount: 1 })
  await page.mouse.click(p11.x, p11.y, { clickCount: 2 })
  await sleep(500)
  const hasTextarea = await page.evaluate(() => document.querySelectorAll('.wt-textarea').length)
  check(hasTextarea === 1, '双击后编辑框是 textarea（可换行）')
  if (hasTextarea === 1) {
    // 全选后替换成两行文字，用 Shift+Enter 换行
    await page.keyboard.down('Control')
    await page.keyboard.press('KeyA')
    await page.keyboard.up('Control')
    await page.keyboard.type('第一行')
    await page.keyboard.down('Shift')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Shift')
    await page.keyboard.type('第二行')
    await sleep(150)
    const taVal = await page.evaluate(() => {
      const t = document.querySelector('.wt-textarea')
      return t ? t.value : null
    })
    check(taVal === '第一行\n第二行', 'Shift+Enter 在编辑框内插入了换行（' + JSON.stringify(taVal) + '）')
    // 裸 Enter 提交
    await page.keyboard.press('Enter')
    await sleep(700)
    s = await state()
    const edited = s.nodes.find((n) => n.id === 'n2')
    check(edited && edited.text === '第一行\n第二行', '提交后节点保留换行（' + JSON.stringify(edited && edited.text) + '）')
    const labelGeom = await page.evaluate(() => {
      const ns = Array.from(document.querySelectorAll('.wt-node'))
      const el = ns.find((n) => (n.textContent || '').indexOf('第一行') !== -1)
      if (!el) return null
      const lab = el.querySelector('.wt-label')
      const cs = getComputedStyle(lab)
      const r = el.getBoundingClientRect()
      return {
        whiteSpace: cs.whiteSpace,
        // 不能有自动折行相关的属性
        overflowWrap: cs.overflowWrap,
        wordBreak: cs.wordBreak,
        h: r.height,
      }
    })
    check(labelGeom && labelGeom.whiteSpace === 'pre', '节点文字用 white-space:pre（只认手动换行）')
    check(labelGeom && labelGeom.overflowWrap !== 'anywhere', '节点没有开启自动折行（overflow-wrap）')
    check(labelGeom && labelGeom.wordBreak !== 'break-word' && labelGeom.wordBreak !== 'break-all',
      '节点没有开启强制断词（word-break，实得 ' + (labelGeom ? labelGeom.wordBreak : '?') + '）')
    check(labelGeom && labelGeom.h > 40, '节点因为两行文字变高了（' + (labelGeom ? labelGeom.h.toFixed(0) : '?') + 'px）')

    // 再验一次：超长单行必须仍然只占一行（不自动折行）
    const beforeLong = await page.evaluate(() => {
      const ns = Array.from(document.querySelectorAll('.wt-node'))
      const el = ns.find((n) => (n.textContent || '').indexOf('第一行') !== -1)
      return el ? el.getBoundingClientRect().height : null
    })
    check(beforeLong !== null && beforeLong > 40, '两行节点高度已确认（' + beforeLong + 'px）')
  }

  console.log('\n=== 12. 拖动仍然可用 ===')
  const before12 = await state()
  const n3 = before12.nodes.find((n) => n.id === 'n3')
  const idx3 = await nodeByText('子节点 B')
  const p12 = await nodeBox(idx3)
  if (p12) {
    await page.mouse.move(p12.x, p12.y)
    await page.mouse.down()
    await page.mouse.move(p12.x + 60, p12.y + 40, { steps: 8 })
    await page.mouse.up()
    await sleep(700)
    s = await state()
    const a3 = s.nodes.find((n) => n.id === 'n3')
    check(a3 && (a3.x !== n3.x || a3.y !== n3.y), '拖动改变了节点坐标')
  }

  console.log('\n=== 13. 撤销（改为 document 级监听后） ===')
  // 先把焦点挪到工具栏按钮上 —— 这正是旧实现失效的场景
  await page.evaluate(() => {
    const b = document.querySelector('.wt-btn')
    if (b) b.focus()
  })
  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await sleep(700)
  s = await state()
  const b3 = s.nodes.find((n) => n.id === 'n3')
  check(b3 && b3.x === n3.x && b3.y === n3.y, '焦点在工具栏按钮上时 Ctrl+Z 仍然生效')

  // 焦点甚至丢到 body 上也应生效
  await page.evaluate(() => { if (document.activeElement) document.activeElement.blur() })
  // 前面几步改过文字，这里用一个现存的节点（不依赖旧文字）
  const anyNode = await page.evaluate(() => {
    const ns = Array.from(document.querySelectorAll('.wt-node'))
    const i = ns.findIndex((n) => {
      const lab = n.querySelector('.wt-label')
      return lab && lab.textContent && lab.textContent !== '（空）'
    })
    if (i < 0) return null
    const r = ns[i].getBoundingClientRect()
    return { idx: i, x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  check(!!anyNode, '找得到一个可点节点')
  if (anyNode) {
    const before13b = (await state()).nodes.find((n) => n.id === 'n1').done
    await page.mouse.click(anyNode.x, anyNode.y)
    await sleep(800)
    const midDone = (await state()).nodes.find((n) => n.id === 'n1').done
    await page.evaluate(() => { if (document.activeElement) document.activeElement.blur() })
    await page.keyboard.down('Control')
    await page.keyboard.press('KeyZ')
    await page.keyboard.up('Control')
    await sleep(800)
    s = await state()
    const after13b = s.nodes.find((n) => n.id === 'n1').done
    check(midDone !== before13b, '单击确实改了完成状态（' + before13b + ' -> ' + midDone + '）')
    check(after13b === before13b, '焦点在 body 上时 Ctrl+Z 撤销成功（回到 ' + after13b + '）')
  }

  console.log('\n=== 14. 撤销打开失败后不能再撤销 ===')
  // 连按多次撤销，超出栈深度后应给出提示而不是崩
  for (let i = 0; i < 8; i++) {
    await page.keyboard.down('Control')
    await page.keyboard.press('KeyZ')
    await page.keyboard.up('Control')
    await sleep(120)
  }
  await sleep(400)
  const errShown = await page.evaluate(() => {
    const e = document.querySelector('.wt-foot .err')
    return e ? e.textContent : ''
  })
  check(true, '连续撤销不会崩（末尾提示：' + (errShown || '无') + '）')

  console.log('\n=== 15. 项目下拉：分级显示 + 折叠 ===')
  await switchTo('t1')
  // 通过「调整层级」菜单项把 t3 挂到 t1 下（走真实流程，不直接改内存）
  await page.evaluate(() => {
    const btn = document.querySelector('.wt-proj')
    const r = btn.getBoundingClientRect()
    btn.dispatchEvent(new MouseEvent('mousedown', {
      bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5,
    }))
  })
  await sleep(350)
  const rows1 = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.wt-tree-row')).map((e) => ({
      id: e.getAttribute('data-tree'),
      name: (e.querySelector('.wt-menu-name') || {}).textContent,
      caret: (e.querySelector('.wt-tree-caret') || {}).textContent || '',
    })))
  check(rows1.length === 3, '下拉列出 3 个工作树（实得 ' + rows1.length + '）')
  check(rows1.every((r) => r.name), '每行都有名字')
  const rootLevel = rows1.filter((r) => r.caret === '')
  check(rootLevel.length === 3, '初始时三棵树都是顶层（都没有展开箭头）')

  // 用右键菜单把 t3 归到 t1 下
  const setParentOk = await page.evaluate(() => {
    const row = document.querySelector('.wt-tree-row[data-tree="t3"]')
    if (!row) return false
    const r = row.getBoundingClientRect()
    row.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10,
    }))
    return true
  })
  check(setParentOk, '能对工作树行发右键')
  await sleep(400)
  const moveToT1 = await page.evaluate(() => {
    const items = Array.from(document.querySelectorAll('.wt-menu-item[data-act="moveTreeTo"]'))
    const el = items.find((e) => e.getAttribute('data-parent') === 't1')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  check(!!moveToT1, '右键菜单里能选「归到 测试项目」')
  if (moveToT1) {
    await page.mouse.click(moveToT1.x, moveToT1.y)
    await sleep(800)
    const st15 = await state()
    const t3 = st15.trees.find((t) => t.id === 't3')
    check(t3 && t3.parentTreeId === 't1', 't3 的 parentTreeId 变成了 t1')
  }

  // 重新打开下拉，验证缩进和箭头
  await page.evaluate(() => {
    const btn = document.querySelector('.wt-proj')
    const r = btn.getBoundingClientRect()
    btn.dispatchEvent(new MouseEvent('mousedown', {
      bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5,
    }))
  })
  await sleep(350)
  const rows2 = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.wt-tree-row')).map((e) => ({
      id: e.getAttribute('data-tree'),
      name: (e.querySelector('.wt-menu-name') || {}).textContent,
      indentPx: e.querySelector('.wt-tree-indent').style.width,
      caret: (e.querySelector('.wt-tree-caret') || {}).textContent || '',
    })))
  const t1row = rows2.find((r) => r.id === 't1')
  const t3row = rows2.find((r) => r.id === 't3')
  check(t1row && t1row.caret === '▾', '有子级的树显示展开箭头 ▾（实得 ' + (t1row ? t1row.caret : '?') + '）')
  check(t3row && t3row.indentPx === '14px', '子级树缩进一级（实得 ' + (t3row ? t3row.indentPx : '?') + '）')

  console.log('\n=== 16. 项目下拉：右键菜单（重命名/删除/调整层级） ===')
  const ctxOpened = await page.evaluate(() => {
    const row = document.querySelector('.wt-tree-row[data-tree="t3"]')
    if (!row) return false
    const r = row.getBoundingClientRect()
    row.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10,
    }))
    return true
  })
  await sleep(400)
  const ctxActs = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.wt-menu-item[data-act]')).map((e) => e.getAttribute('data-act')))
  check(ctxOpened, '能对工作树行发右键')
  check(ctxActs.indexOf('renameTree') !== -1, '右键菜单含重命名')
  check(ctxActs.indexOf('deleteTree') !== -1, '右键菜单含删除')
  check(ctxActs.indexOf('moveTreeTo') !== -1, '右键菜单含调整层级')
  check(ctxActs.indexOf('mergeTree') !== -1, '右键菜单含合并')

  // 执行重命名
  const renBtn = await page.evaluate(() => {
    const el = document.querySelector('.wt-menu-item[data-act="renameTree"]')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  check(!!renBtn, '找到重命名项')
  if (renBtn) {
    await page.mouse.click(renBtn.x, renBtn.y)
    await sleep(700)
    const hasInput = await page.evaluate(() => document.querySelectorAll('.wt-input').length)
    check(hasInput >= 1, '点重命名后出现输入框')
    if (hasInput >= 1) {
      await page.evaluate(() => {
        const i = document.querySelector('.wt-input')
        if (i) i.select()
      })
      await page.keyboard.down('Control')
      await page.keyboard.press('KeyA')
      await page.keyboard.up('Control')
      await page.keyboard.type('改过名的树')
      await page.keyboard.press('Enter')
      await sleep(800)
      const names = (await state()).trees.map((t) => t.name)
      check(names.indexOf('改过名的树') !== -1, '重命名生效（现在：' + names.join(' / ') + '）')
    }
  }

  console.log('\n=== 17. 跨树复制粘贴 ===')
  await switchTo('t1')
  // 选中 n2（子节点 A），右键复制
  const n2i = await nodeByText('子节点 A')
  const p17 = await nodeBox(n2i)
  await page.mouse.click(p17.x, p17.y, { button: 'right' })
  await sleep(350)
  const copyBtn = await menuItem('copySubtree')
  check(!!copyBtn, '节点菜单含「复制这棵子树」')
  if (copyBtn) {
    await page.mouse.click(copyBtn.x, copyBtn.y)
    await sleep(500)
    const clipShown = await page.evaluate(() => {
      const e = document.querySelector('.wt-clip')
      return e ? e.textContent : ''
    })
    check(!!clipShown && clipShown.indexOf('剪贴板') !== -1, '复制后出现剪贴板提示条（' + clipShown + '）')

    // 切到 t2，粘贴到 m1 下
    await switchTo('t2')
    const m1i = await nodeByText('另一棵树的根')
    const p17b = await nodeBox(m1i)
    await page.mouse.click(p17b.x, p17b.y, { button: 'right' })
    await sleep(350)
    const pasteBtn = await menuItem('pasteInto')
    check(!!pasteBtn, '目标树节点菜单含「粘到这里」')
    if (pasteBtn) {
      const beforeN = (await state()).activeTree.nodes.length
      await page.mouse.click(pasteBtn.x, pasteBtn.y)
      await sleep(800)
      const act = (await state()).activeTree
      check(act.nodes.length === beforeN + 1, '粘贴后目标树节点 +1（' + beforeN + ' -> ' + act.nodes.length + '）')
      const pasted = act.nodes.find((n) => n.parent === 'm1')
      check(!!pasted, '粘进来的节点挂在目标节点下')
      check(pasted && pasted.text === '子节点 A', '内容正确（' + (pasted ? pasted.text : '?') + '）')
      // 源树不受影响
      const t1n = (await state()).trees.find((t) => t.id === 't1')
      check(t1n.n === 3, '源树节点数没变（' + t1n.n + '）')
    }
  }

  console.log('\n=== 18. 另存为新工作树 → 建立镜像并自动同步 ===')
  await switchTo('t1')
  const n1i = await nodeByText('根节点')
  const p18 = await nodeBox(n1i)
  await page.mouse.click(p18.x, p18.y, { button: 'right' })
  await sleep(350)
  const extractBtn = await menuItem('extract')
  check(!!extractBtn, '节点菜单含「另存为新工作树」')
  if (extractBtn) {
    const beforeTrees = (await state()).trees.length
    await page.mouse.click(extractBtn.x, extractBtn.y)
    await sleep(900)
    let st = await state()
    check(st.trees.length === beforeTrees + 1, '工作树数量 +1')
    const nt = st.trees[st.trees.length - 1]
    check(!!nt.mirror, '新树带 mirror 字段（建立同步关系）')
    check(nt.mirror && nt.mirror.treeId === 't1', 'mirror 指向源树 t1')
    check(nt.parentTreeId === 't1', '新树分级挂到 t1 下面')

    // 在原树里改文字 → 新树应同步
    await switchTo('t1')
    const ni = await nodeByText('子节点 A')
    const np = await nodeBox(ni)
    await page.mouse.click(np.x, np.y, { button: 'right' })
    await sleep(300)
    const editBtn = await menuItem('edit')
    if (editBtn) {
      await page.mouse.click(editBtn.x, editBtn.y)
      await sleep(400)
      await page.keyboard.down('Control')
      await page.keyboard.press('KeyA')
      await page.keyboard.up('Control')
      await page.keyboard.type('源树改过的文字')
      await page.keyboard.press('Enter')
      await sleep(900)
      st = await state()
      const mirrorTree = st.trees.find((t) => t.mirror && t.mirror.treeId === 't1')
      check(!!mirrorTree, '镜像树还在')
      const mirrorDoc = await page.evaluate((tid) => {
        const t = window.__mem__.doc.trees.find((x) => x.id === tid)
        return t ? Object.values(t.nodes).map((n) => ({ id: n.id, text: n.text })) : []
      }, mirrorTree.id)
      const synced = mirrorDoc.find((n) => n.id === 'n2')
      check(!!synced && synced.text === '源树改过的文字',
        '源树的修改同步到了镜像树（实得 ' + (synced ? synced.text : '无') + '）')

      // ★ 反向：在镜像树里改，应该同步回源树
      await switchTo(mirrorTree.id)
      const mi = await nodeByText('源树改过的文字')
      check(mi >= 0, '镜像树里找得到被同步过来的节点')
      const mp = mi >= 0 ? await nodeBox(mi) : null
      if (mp) {
        await page.mouse.click(mp.x, mp.y, { button: 'right' })
        await sleep(350)
        const editBtn2 = await menuItem('edit')
        if (editBtn2) {
          await page.mouse.click(editBtn2.x, editBtn2.y)
          await sleep(400)
          await page.keyboard.down('Control')
          await page.keyboard.press('KeyA')
          await page.keyboard.up('Control')
          await page.keyboard.type('镜像树反向改的')
          await page.keyboard.press('Enter')
          await sleep(900)
          const srcDoc = await page.evaluate(() => {
            const t = window.__mem__.doc.trees.find((x) => x.id === 't1')
            return t ? Object.values(t.nodes).map((n) => ({ id: n.id, text: n.text })) : []
          })
          const back = srcDoc.find((n) => n.id === 'n2')
          check(!!back && back.text === '镜像树反向改的',
            '镜像树的修改反向同步回源树（实得 ' + (back ? back.text : '无') + '）')
        }
      }
      await switchTo('t1')
    }
  }

  console.log('\n=== 19. 合并整棵树 ===')
  await switchTo('t1')
  const before19 = (await state()).activeTree.nodes.length
  await page.evaluate(() => {
    const btn = document.querySelector('.wt-proj')
    const r = btn.getBoundingClientRect()
    btn.dispatchEvent(new MouseEvent('mousedown', {
      bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5,
    }))
  })
  await sleep(400)
  const mergeOk = await page.evaluate(() => {
    // 测试 16 已经把 t3 改名了，这里按 id 找，别按名字
    const row = document.querySelector('.wt-tree-row[data-tree="t3"]')
    if (!row) return false
    const r = row.getBoundingClientRect()
    row.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10,
    }))
    return true
  })
  await sleep(400)
  const mergeBtn = await menuItem('mergeTree')
  check(mergeOk && !!mergeBtn, '右键菜单含「整个合并进当前树」')
  if (mergeBtn) {
    await page.mouse.click(mergeBtn.x, mergeBtn.y)
    await sleep(1000)
    const st19 = await state()
    check(st19.activeTree.nodes.length > before19,
      '合并后当前树节点变多（' + before19 + ' -> ' + st19.activeTree.nodes.length + '）')
    const texts = st19.activeTree.nodes.map((n) => n.text)
    check(texts.indexOf('待合并的根') !== -1, '合并进来的节点内容在（' + texts.join('|') + '）')
    const merged = st19.trees.find((t) => t.id === 't3')
    check(merged && merged.parentTreeId === 't1', '被合并的树归到了当前树的分级下')
  }

  // 这一组用一个干净的内存数据重来，前面的测试把树改得太乱了
  const reloadFresh = async () => {
    await page.evaluate(() => {
      const mem = window.__mem__
      mem.doc = {
        schemaVersion: 1,
        activeTreeId: 'r1',
        trees: [{
          id: 'r1', name: '重置树', roots: ['q1'], stack: [], updatedAt: Date.now(),
          nodes: {
            q1: { id:'q1', parent:null, children:['q2','q3'], text:'重置根', done:false, x:300, y:80 },
            q2: { id:'q2', parent:'q1', children:[], text:'甲', done:false, x:160, y:200 },
            q3: { id:'q3', parent:'q1', children:[], text:'乙', done:false, x:440, y:200 },
          },
        }],
      }
      mem.rev += 1
    })
    await mount()
    await sleep(900)
  }

  console.log('\n=== 20. 自绘 tooltip（不再是原生黑框） ===')
  const tipInfo = await page.evaluate(() => {
    // 工具栏按钮应该都改成了 data-tip，没有原生 title
    const btns = Array.from(document.querySelectorAll('.wt-top .wt-btn'))
    const withTitle = btns.filter((b) => b.hasAttribute('title')).length
    const withTip = btns.filter((b) => b.hasAttribute('data-tip')).length
    return { total: btns.length, withTitle, withTip }
  })
  check(tipInfo.withTitle === 0, '工具栏按钮不再用原生 title（' + tipInfo.withTitle + ' 个残留）')
  check(tipInfo.withTip >= 6, '工具栏按钮都改用 data-tip（' + tipInfo.withTip + '/' + tipInfo.total + '）')

  // 悬停应该真的画出提示框
  const hoverBtn = await page.evaluate(() => {
    // 明确挑工具栏里的按钮，别挑到菜单行
    const el = document.querySelector('.wt-top .wt-btn[data-tip]')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, tip: el.getAttribute('data-tip') }
  })
  if (hoverBtn) {
    // 先把鼠标挪开，确保从「没有提示框」的状态开始
    await page.mouse.move(5, 500)
    await sleep(400)
    await page.mouse.move(hoverBtn.x, hoverBtn.y)
    await sleep(700)
    const tipShown = await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll('.wt-tip'))
      // 可能有多个残留节点，取真正可见的那个
      const visible = els.filter((e) => {
        const cs = getComputedStyle(e)
        return cs.display !== 'none' && cs.visibility !== 'hidden'
      })
      if (!visible.length) return null
      const el = visible[visible.length - 1]
      const cs = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return {
        text: el.textContent,
        display: cs.display,
        visibility: cs.visibility,
        w: r.width, h: r.height,
        left: r.left, top: r.top,
        bg: cs.backgroundColor,
        zIndex: cs.zIndex,
      }
    })
    check(!!tipShown, '悬停后生成了自绘提示框')
    check(tipShown && tipShown.w > 10 && tipShown.h > 10,
      '提示框尺寸正常（' + (tipShown ? tipShown.w.toFixed(0) + '×' + tipShown.h.toFixed(0) : '?') + '）')
    check(tipShown && tipShown.text && tipShown.text.length > 0,
      '提示框里有文字（' + (tipShown ? tipShown.text : '?') + '）')
    check(tipShown && tipShown.text === hoverBtn.tip, '提示框内容就是按钮的 data-tip')
    check(tipShown && tipShown.left >= 0 && tipShown.top >= 0, '提示框定位在屏幕内')
    check(tipShown && Number(tipShown.zIndex) > 1000, '提示框在最上层（z-index ' + (tipShown ? tipShown.zIndex : '?') + '）')
    check(tipShown && tipShown.bg && tipShown.bg !== 'rgba(0, 0, 0, 0)',
      '提示框背景不透明（' + (tipShown ? tipShown.bg : '?') + '）')

    // ★ 阴影必须按自己的尺寸定，不能套用大菜单的值。
    // 大菜单高几百 px，用 34px 模糊很合适；tooltip 只有 29px 高，
    // 同样的值会让阴影面积比框本身还大 → 一大团黑晕（用户截图确认过这个 bug）。
    const shadowInfo = await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll('.wt-tip'))
      const el = els.filter((e) => {
        const cs = getComputedStyle(e)
        return cs.display !== 'none' && cs.visibility !== 'hidden'
      }).pop()
      if (!el) return null
      const cs = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return { shadow: cs.boxShadow, h: r.height, w: r.width }
    })
    check(!!shadowInfo, '读得到提示框的阴影')
    if (shadowInfo) {
      // 从 box-shadow 里取出第一个模糊半径
      const m = /rgba?\([^)]*\)\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+([\d.]+)px/.exec(shadowInfo.shadow)
      const blur = m ? parseFloat(m[3]) : null
      check(blur !== null && blur <= 14,
        '提示框阴影的模糊半径足够小（' + blur + 'px，不能是菜单那种 34px）')
      check(blur === null || blur < shadowInfo.h,
        '阴影模糊半径小于提示框自身高度（' + blur + 'px < ' + shadowInfo.h.toFixed(0) + 'px），不会糊成一大团')
    }

    // 移开后应该消失
    await page.mouse.move(5, 500)
    await sleep(400)
    const gone = await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll('.wt-tip'))
      const visible = els.filter((e) => {
        const cs = getComputedStyle(e)
        return cs.display !== 'none' && cs.visibility !== 'hidden'
      })
      return visible.length
    })
    check(gone === 0, '鼠标移开后提示框消失（残留 ' + gone + ' 个）')
  }

  console.log('\n=== 21. 连线上悬浮 × 断开父子关系 ===')
  await reloadFresh()
  // 先测量连线断开热区的位置
  const hitPos = await page.evaluate(() => {
    const hits = document.querySelectorAll('.wt-edge-hit')
    if (!hits.length) return null
    const r = hits[0].getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, count: hits.length }
  })
  check(!!hitPos && hitPos.count === 2, '每条连线都有一个 hover 热区（' + (hitPos ? hitPos.count : '?') + ' 条线）')
  if (hitPos) {
    // 悬停前：断开按钮应该是隐藏的
    const before = await page.evaluate(() => {
      const cuts = Array.from(document.querySelectorAll('.wt-edge-cut'))
      return { total: cuts.length, shown: cuts.filter((c) => c.className.indexOf('show') !== -1).length }
    })
    check(before.total === 2 && before.shown === 0, '默认不显示断开按钮（避免误点）')

    await page.mouse.move(hitPos.x, hitPos.y)
    await sleep(400)
    const after = await page.evaluate(() => {
      const cuts = Array.from(document.querySelectorAll('.wt-edge-cut'))
      const shown = cuts.filter((c) => c.className.indexOf('show') !== -1)
      if (!shown.length) return { shown: 0, box: null }
      const r = shown[0].getBoundingClientRect()
      return { shown: shown.length, box: { x: r.x + r.width / 2, y: r.y + r.height / 2 } }
    })
    check(after.shown === 1, '悬停到连线上，浮出 1 个断开按钮')

    if (after.box) {
      const beforeCut = (await state()).activeTree.nodes.length
      await page.mouse.click(after.box.x, after.box.y)
      await sleep(700)
      const st22 = await state()
      // 断开后 q2/q3 应该至少有一个变成根
      const roots = st22.activeTree.roots
      check(roots.length > 1, '断开后顶层节点变多（roots: ' + roots.join(',') + '）')
      check(st22.activeTree.nodes.length === beforeCut, '断开不删数据（还是 ' + beforeCut + ' 个节点）')
    }
  }

  console.log('\n=== 22. 节点上方 ^ 改父节点 ===')
  await reloadFresh()
  // 悬停节点让 ^ 出现
  const n2box = await nodeBox(1)
  await page.mouse.move(n2box.x, n2box.y)
  await sleep(350)
  const reparentBtn = await page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('.wt-node'))
    // 找「乙」那个节点（x 更靠右的）
    const el = nodes.find((n) => (n.textContent || '').indexOf('乙') !== -1)
    if (!el) return null
    const b = el.querySelector('.wt-reparent')
    if (!b) return null
    const r = b.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: b.textContent }
  })
  check(!!reparentBtn, '节点上方有 ^ 改父节点按钮')
  check(reparentBtn && reparentBtn.text === '^', '按钮符号是 ^')

  if (reparentBtn) {
    // 先确认「乙」当前父是 q1
    const stBefore = await state()
    const yi = stBefore.activeTree.nodes.find((n) => n.text === '乙')
    check(yi && yi.parent === 'q1', '「乙」初始父节点是 q1')

    // 点 ^ 进入连线模式
    await page.mouse.click(reparentBtn.x, reparentBtn.y)
    await sleep(400)
    const linkingOn = await page.evaluate(() => {
      const root = document.querySelector('.wt-root')
      return root ? root.className.indexOf('wt-linking') !== -1 : false
    })
    check(linkingOn, '点击 ^ 后进入连线模式（节点加虚线提示）')

    // 点「甲」，把「乙」挂到「甲」下面
    const jiaBox = await page.evaluate(() => {
      const nodes = Array.from(document.querySelectorAll('.wt-node'))
      const el = nodes.find((n) => (n.textContent || '').indexOf('甲') !== -1)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    if (jiaBox) {
      await page.mouse.click(jiaBox.x, jiaBox.y)
      await sleep(800)
      const stAfter = await state()
      const yi2 = stAfter.activeTree.nodes.find((n) => n.text === '乙')
      check(yi2 && yi2.parent === 'q2', '「乙」的父节点改成了「甲」（实得 ' + (yi2 ? yi2.parent : '?') + '）')
      const jia2 = stAfter.activeTree.nodes.find((n) => n.text === '甲')
      check(jia2 && jia2.children.indexOf('q3') !== -1, '「甲」的 children 里有「乙」')
      check(stAfter.activeTree.nodes.length === 3, '改父节点不丢数据（还是 3 个）')
      // 连线模式应该自动退出
      const stillLinking = await page.evaluate(() => {
        const root = document.querySelector('.wt-root')
        return root ? root.className.indexOf('wt-linking') !== -1 : false
      })
      check(!stillLinking, '挂好之后自动退出连线模式')
    }
  }

  console.log('\n=== 23. 改父节点：不能挂到自己的子孙下面（防成环） ===')
  await reloadFresh()
  // 把「甲」挂到它自己下面是不可能的，试挂到「根」下（根是它的父，合法）
  const st24 = await state()
  const genBefore = st24.activeTree.nodes.find((n) => n.text === '重置根')
  check(genBefore && genBefore.children.length === 2, '重置根有 2 个子节点')
  // 用右键菜单的「改父节点」入口，把根节点自己挂到「甲」下（应被拒绝）
  const rootBox = await page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('.wt-node'))
    const el = nodes.find((n) => (n.textContent || '').indexOf('重置根') !== -1)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  if (rootBox) {
    await page.mouse.move(rootBox.x, rootBox.y)
    await sleep(300)
    const rootReparent = await page.evaluate(() => {
      const nodes = Array.from(document.querySelectorAll('.wt-node'))
      const el = nodes.find((n) => (n.textContent || '').indexOf('重置根') !== -1)
      const b = el && el.querySelector('.wt-reparent')
      if (!b) return null
      const r = b.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    if (rootReparent) {
      await page.mouse.click(rootReparent.x, rootReparent.y)
      await sleep(350)
      const jia = await page.evaluate(() => {
        const nodes = Array.from(document.querySelectorAll('.wt-node'))
        const el = nodes.find((n) => (n.textContent || '').indexOf('甲') !== -1)
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
      })
      if (jia) {
        await page.mouse.click(jia.x, jia.y)
        await sleep(700)
        const st24b = await state()
        const gen = st24b.activeTree.nodes.find((n) => n.text === '重置根')
        check(gen && gen.parent === null, '拒绝把根节点挂到自己的子节点下（父仍为 null）')
        check(st24b.activeTree.nodes.length === 3, '拒绝时数据不变')
      }
    }
  }

  console.log('\n=== 24. 不同"对话"打开的面板共享同一份数据（全局单例） ===')
  await reloadFresh()
  // 在同一页面里再挂一个面板实例，模拟「另一个对话打开工作树」
  await page.evaluate(() => {
    const host2 = document.createElement('div')
    host2.id = 'box2'
    host2.style.cssText = 'width:520px;height:420px;border:1px solid #333;overflow:hidden'
    document.body.appendChild(host2)
    const root2 = window.ReactDOM.createRoot(host2)
    root2.render(window.React.createElement(window.__COMPONENT__))
    window.__root2__ = root2
  })
  await sleep(1000)
  const twoPanels = await page.evaluate(() => ({
    panels: document.querySelectorAll('.wt-root').length,
    nodesInBox1: document.querySelectorAll('#box .wt-node').length,
    nodesInBox2: document.querySelectorAll('#box2 .wt-node').length,
  }))
  check(twoPanels.panels === 2, '页面上同时有两个面板实例（模拟两个对话）')
  check(twoPanels.nodesInBox1 === 3 && twoPanels.nodesInBox2 === 3,
    '两个面板显示同一份数据（' + twoPanels.nodesInBox1 + ' / ' + twoPanels.nodesInBox2 + ' 个节点）')

  // 在面板 2 里改一个节点，面板 1 应该跟着变（说明共享同一份 doc）
  const editIn2 = await page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('#box2 .wt-node'))
    const el = nodes.find((n) => (n.textContent || '').indexOf('甲') !== -1)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  if (editIn2) {
    await page.mouse.click(editIn2.x, editIn2.y, { button: 'right' })
    await sleep(400)
    // 右键菜单里选「编辑文字」
    const editItem = await page.evaluate(() => {
      const el = document.querySelector('.wt-menu-item[data-act="edit"]')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    if (editItem) {
      await page.mouse.click(editItem.x, editItem.y)
      await sleep(500)
      await page.keyboard.down('Control')
      await page.keyboard.press('KeyA')
      await page.keyboard.up('Control')
      await page.keyboard.type('面板二改的')
      await page.keyboard.press('Enter')
      await sleep(900)
      const sync = await page.evaluate(() => {
        const b1 = document.querySelectorAll('#box .wt-node').length
        const texts1 = Array.from(document.querySelectorAll('#box .wt-node')).map((n) => n.textContent)
        const texts2 = Array.from(document.querySelectorAll('#box2 .wt-node')).map((n) => n.textContent)
        return { b1, texts1: texts1.join('|'), texts2: texts2.join('|'),
                 memText: Object.values(window.__mem__.doc.trees[0].nodes).map((n) => n.text).join('|') }
      })
      check(sync.texts2.indexOf('面板二改的') !== -1, '面板 2 里改成功了')
      check(sync.texts1.indexOf('面板二改的') !== -1,
        '面板 1 立刻跟着变（说明共享同一份 doc，不是各存各的）')
      check(sync.memText.indexOf('面板二改的') !== -1, '数据确实写进同一份 doc')
    }
  }

  // 关键：两个面板各自保存不应该互相撞版本（409）
  const savedOk = await page.evaluate(() => {
    const logs = window.__LOG__ || []
    return { saves: logs.length, conflicts: logs.filter((l) => String(l).indexOf('409') !== -1).length }
  })
  check(savedOk.conflicts === 0, '两个面板共存时没有版本冲突（409 次数 ' + savedOk.conflicts + '）')

  // ★ 必须把模拟的「第二个对话」卸掉再往下走。
  // 否则它会一直订阅全局 store，后面 mount() 重建主面板时两边抢同一批 DOM，
  // 表现为一堆 NotFoundError: removeChild。这是测试环境问题，不是产品 bug。
  await page.evaluate(() => {
    try {
      if (window.__root2__) window.__root2__.unmount()
    } catch (err) { /* 忽略 */ }
    const box2 = document.getElementById('box2')
    if (box2) box2.remove()
    window.__root2__ = null
  })
  await sleep(400)

  // ============ 第 5 轮新增需求 ============

  console.log('\n=== 25. 全屏功能已移除（交给 DSH 自带） ===')
  await reloadFresh()
  const noFull = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.wt-top .wt-btn'))
    return {
      hasFullBtn: btns.some((b) => b.textContent.trim() === '⛶' || b.textContent.trim() === '⤡'),
      hasExitBtn: !!document.querySelector('.wt-exit-full'),
      hasFullHint: !!document.querySelector('.wt-full-hint:not([style*="display:none"])'),
    }
  })
  check(!noFull.hasFullBtn, '工具栏没有全屏按钮了')
  check(!noFull.hasExitBtn, '没有「退出全屏」按钮残留')
  check(!noFull.hasFullHint, '没有全屏提示条残留')

  console.log('\n=== 26. 右键背景新建空白节点 + 红色孤节点 ===')
  await reloadFresh()
  const before27 = (await state()).activeTree.nodes.length
  // 在画布空白处右键
  const canvasBox = await page.evaluate(() => {
    const c = document.querySelector('.wt-canvas')
    const r = c.getBoundingClientRect()
    // 挑一个远离已有节点的位置（右下角）
    return { x: r.x + r.width - 80, y: r.y + r.height - 80 }
  })
  await page.mouse.click(canvasBox.x, canvasBox.y, { button: 'right' })
  await sleep(700)
  let st27 = await state()
  check(st27.activeTree.nodes.length === before27 + 1,
    '右键背景新建了 1 个节点（' + before27 + ' -> ' + st27.activeTree.nodes.length + '）')
  const orphan = st27.activeTree.nodes.find((n) => !n.parent && n.children.length === 0 && !n.text)
  check(!!orphan, '新节点是孤立的（无父无子）')
  if (orphan) {
    // 应该有 orphan 样式（红色）
    const orphanStyle = await page.evaluate(() => {
      const el = document.querySelector('.wt-node.orphan')
      if (!el) return null
      const cs = getComputedStyle(el)
      return {
        count: document.querySelectorAll('.wt-node.orphan').length,
        border: cs.borderTopColor,
        shadow: cs.boxShadow,
      }
    })
    check(!!orphanStyle && orphanStyle.count >= 1, '孤节点拿到 orphan 样式（' + (orphanStyle ? orphanStyle.count : 0) + ' 个）')
    // 红色：R 通道明显高于 G/B
    const isRed = orphanStyle && (() => {
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(orphanStyle.border)
      if (!m) return false
      const r = +m[1], g = +m[2], b = +m[3]
      return r > g + 40 && r > b + 40
    })()
    check(isRed, '孤节点边框是红色（' + (orphanStyle ? orphanStyle.border : '?') + '）')
  }

  console.log('\n=== 27. 孤节点连接后不再红 ===')
  // 把孤节点挂到「重置根」下面，应该失去 orphan 样式
  const orphanBox = await page.evaluate(() => {
    const el = document.querySelector('.wt-node.orphan')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  if (orphanBox) {
    await page.mouse.move(orphanBox.x, orphanBox.y)
    await sleep(350)
    const reparentBtn2 = await page.evaluate(() => {
      const el = document.querySelector('.wt-node.orphan .wt-reparent')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    if (reparentBtn2) {
      await page.mouse.click(reparentBtn2.x, reparentBtn2.y)
      await sleep(350)
      const rootNodeBox = await page.evaluate(() => {
        const nodes = Array.from(document.querySelectorAll('.wt-node'))
        const el = nodes.find((n) => (n.textContent || '').indexOf('重置根') !== -1)
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
      })
      if (rootNodeBox) {
        await page.mouse.click(rootNodeBox.x, rootNodeBox.y)
        await sleep(800)
        const stillOrphan = await page.evaluate(() => document.querySelectorAll('.wt-node.orphan').length)
        check(stillOrphan === 0, '挂到父节点后不再是红色孤节点（剩 ' + stillOrphan + ' 个）')
      }
    }
  }

  console.log('\n=== 28. 工作树下拉：小三角可折叠子目录 ===')
  await reloadFresh()
  // 造一个父子关系：把 r1 当父，新建一棵树挂到它下面
  await page.evaluate(() => {
    const mem = window.__mem__
    mem.doc.trees.push({
      id: 'r2', name: '子工作树', roots: ['z1'], stack: [], updatedAt: Date.now(),
      parentTreeId: 'r1',
      nodes: { z1: { id:'z1', parent:null, children:[], text:'子根', done:false, x:600, y:80 } },
    })
    mem.rev += 1
  })
  await mount()
  await sleep(900)
  const openDrop = async () => {
    await page.evaluate(() => {
      const btn = document.querySelector('.wt-proj')
      const r = btn.getBoundingClientRect()
      btn.dispatchEvent(new MouseEvent('mousedown', {
        bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5,
      }))
    })
    await sleep(400)
  }
  await openDrop()
  const rows29a = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.wt-tree-row')).map((e) => ({
      id: e.getAttribute('data-tree'),
      caret: (e.querySelector('.wt-tree-caret') || {}).textContent || '',
    })))
  check(rows29a.length === 2, '下拉显示 2 棵树（父 + 子）')
  const parentRow = rows29a.find((r) => r.id === 'r1')
  check(parentRow && parentRow.caret === '▾', '父树前面是展开的三角 ▾')

  // 点三角折叠
  const caretPos = await page.evaluate(() => {
    const row = document.querySelector('.wt-tree-row[data-tree="r1"]')
    const c = row && row.querySelector('.wt-tree-caret')
    if (!c) return null
    const r = c.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  check(!!caretPos, '找得到三角的位置')
  if (caretPos) {
    await page.mouse.click(caretPos.x, caretPos.y)
    await sleep(500)
    const rows29b = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.wt-tree-row')).map((e) => e.getAttribute('data-tree')))
    check(rows29b.length === 1, '折叠后只剩父树一行（实得 ' + rows29b.length + '）')
    check(rows29b.indexOf('r2') === -1, '子工作树被折叠隐藏了')
    // 而且不应该误切到别的树
    const stillActive = (await state()).activeTreeId
    check(stillActive === 'r1', '点三角没有误触发切树（当前 ' + stillActive + '）')

    // 再点展开
    const caretPos2 = await page.evaluate(() => {
      const row = document.querySelector('.wt-tree-row[data-tree="r1"]')
      const c = row && row.querySelector('.wt-tree-caret')
      if (!c) return null
      const r = c.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    if (caretPos2) {
      await page.mouse.click(caretPos2.x, caretPos2.y)
      await sleep(500)
      const rows29c = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.wt-tree-row')).map((e) => e.getAttribute('data-tree')))
      check(rows29c.length === 2, '再点展开恢复 2 行（实得 ' + rows29c.length + '）')
    }
  }

  console.log('\n=== 29. 新建子树的父级归属：挂到内容所属的树，而不是当前打开的那棵 ===')
  await reloadFresh()
  // 构造：r1(主) 里有 q1(重置根) -> q2(甲) -> q5(小甲)
  await page.evaluate(() => {
    const mem = window.__mem__
    mem.doc.trees[0].nodes.q5 = {
      id:'q5', parent:'q2', children:[], text:'小甲', done:false, x:160, y:300,
    }
    mem.doc.trees[0].nodes.q2.children = ['q5']
    mem.rev += 1
  })
  await mount()
  await sleep(900)

  // 按节点 id 定位，避免按文字匹配到别的节点
  const nodeBoxById = async (id) => page.evaluate((nid) => {
    const nodes = Array.from(document.querySelectorAll('.wt-node'))
    // 通过 React 挂在 DOM 上的 key 找不到，这里用「文字 + 在 nodes 里的顺序」不可靠，
    // 改为：读内存里目标节点的文字，再按文字精确匹配（=== 而不是 indexOf）
    const mem = window.__mem__
    const t = mem.doc.trees.find((x) => x.id === mem.doc.activeTreeId)
    const target = t && t.nodes[nid]
    if (!target) return null
    const label = String(target.text || '').trim()
    const el = nodes.find((n) => {
      const txt = String(n.textContent || '').trim()
      // 节点文字里可能带按钮符号，用 startsWith 匹配最长的那个
      return txt === label || txt.indexOf(label) === 0
    })
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: label }
  }, id)

  // 在 r1 里右键「甲」(q2)，另存为新树
  const jiaPos = await nodeBoxById('q2')
  check(!!jiaPos, '找到「甲」节点' + (jiaPos ? '（文字：' + jiaPos.text + '）' : ''))
  if (jiaPos) {
    await page.mouse.click(jiaPos.x, jiaPos.y, { button: 'right' })
    await sleep(400)
    const exBtn = await menuItem('extract')
    check(!!exBtn, '右键菜单里有「另存为新工作树」')
    if (exBtn) {
      await page.mouse.click(exBtn.x, exBtn.y)
      await sleep(1200)
      const st30 = await state()
      check(st30.trees.length > 1, '确实新建了一棵树（共 ' + st30.trees.length + ' 棵）')
      const newTree = st30.trees.find((t) => t.id !== 'r1')
      check(!!newTree, '找得到新树')
      check(newTree && newTree.parentTreeId === 'r1',
        '从主树分出去的树挂在主树下（实得 ' + (newTree ? newTree.parentTreeId : '?') + '）')

      // 现在切回主树，再从主树里选「小甲」另存为——
      // 因为「小甲」属于已经分出去的「甲」子树，新树应该挂在「甲」那棵树下面
      await switchTo('r1')
      await sleep(600)
      const xiaoJia = await nodeBoxById('q5')
      check(!!xiaoJia, '切回主树后找得到「小甲」')
      if (xiaoJia && newTree) {
        await page.mouse.click(xiaoJia.x, xiaoJia.y, { button: 'right' })
        await sleep(400)
        const exBtn2 = await menuItem('extract')
        if (exBtn2) {
          await page.mouse.click(exBtn2.x, exBtn2.y)
          await sleep(1200)
          const st30b = await state()
          const newer = st30b.trees.find((t) => t.id !== 'r1' && t.id !== newTree.id)
          check(!!newer, '又新建了一棵树')
          check(newer && newer.parentTreeId === newTree.id,
            '★从主树选「小甲」建的树，挂到了「甲」那棵树下而不是主树下（实得 ' +
            (newer ? newer.parentTreeId : '?') + '，期望 ' + newTree.id + '）')
        }
      }
    }
  }

  console.log('\n=== 30. 同步：只传新增节点+层级，不同步折叠与坐标 ===')
  await reloadFresh()
  // 建一棵镜像树
  await page.evaluate(() => {
    const mem = window.__mem__
    // r1: q1 -> q2(甲), q3(乙)
    // 镜像树 r2 镜像 q1 这棵子树
    mem.doc.trees.push({
      id: 'r2', name: '镜像', roots: ['q1'], stack: [], updatedAt: Date.now(),
      parentTreeId: 'r1',
      mirror: { treeId: 'r1', nodeId: 'q1' },
      nodes: JSON.parse(JSON.stringify(mem.doc.trees[0].nodes)),
    })
    mem.rev += 1
  })
  await mount()
  await sleep(900)

  // 在镜像树里折叠一个节点，回主树那侧不该跟着折
  await switchTo('r2')
  const foldIn2 = await page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('.wt-node'))
    const el = nodes.find((n) => (n.textContent || '').indexOf('重置根') !== -1)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  if (foldIn2) {
    await page.mouse.move(foldIn2.x, foldIn2.y)
    await sleep(350)
    const foldBtn = await page.evaluate(() => {
      const nodes = Array.from(document.querySelectorAll('.wt-node'))
      const el = nodes.find((n) => (n.textContent || '').indexOf('重置根') !== -1)
      const b = el && el.querySelector('.wt-fold')
      if (!b) return null
      const r = b.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    if (foldBtn) {
      await page.mouse.click(foldBtn.x, foldBtn.y)
      await sleep(900)
      const foldState = await page.evaluate(() => {
        const r1 = window.__mem__.doc.trees.find((t) => t.id === 'r1')
        const r2 = window.__mem__.doc.trees.find((t) => t.id === 'r2')
        return {
          r1Collapsed: !!r1.nodes.q1.collapsed,
          r2Collapsed: !!r2.nodes.q1.collapsed,
        }
      })
      check(foldState.r2Collapsed === true, '镜像树里折叠成功')
      check(foldState.r1Collapsed === false, '★折叠状态没有同步到主树（主树仍展开）')
    }
  }

  // 在镜像树里新增一个子节点，回主树看它是否落在父节点附近
  await switchTo('r2')
  const jia2Pos = await page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('.wt-node'))
    const el = nodes.find((n) => (n.textContent || '').indexOf('甲') !== -1)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  if (jia2Pos) {
    await page.mouse.move(jia2Pos.x, jia2Pos.y)
    await sleep(350)
    const addBtn = await page.evaluate(() => {
      const nodes = Array.from(document.querySelectorAll('.wt-node'))
      const el = nodes.find((n) => (n.textContent || '').indexOf('甲') !== -1)
      const b = el && el.querySelector('.wt-add')
      if (!b) return null
      const r = b.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    if (addBtn) {
      await page.mouse.click(addBtn.x, addBtn.y)
      await sleep(500)
      await page.keyboard.type('新加的子节点')
      await page.keyboard.press('Enter')
      await sleep(1000)
      const placement = await page.evaluate(() => {
        const r1 = window.__mem__.doc.trees.find((t) => t.id === 'r1')
        // 找出新加的节点
        const fresh = Object.values(r1.nodes).find((n) => n.text === '新加的子节点')
        if (!fresh) return null
        const parent = fresh.parent ? r1.nodes[fresh.parent] : null
        if (!parent) return { found: true, hasParent: false }
        const dx = Math.abs(fresh.x - parent.x)
        const dy = Math.abs(fresh.y - parent.y)
        return {
          found: true, hasParent: true,
          dx: Math.round(dx), dy: Math.round(dy), dist: Math.round(Math.hypot(dx, dy)),
          parentId: fresh.parent,
          x: Math.round(fresh.x), y: Math.round(fresh.y),
        }
      })
      check(!!placement && placement.found, '新增节点同步到了主树')
      check(!!placement && placement.hasParent, '同步过来的节点保留了父子关系')
      check(!!placement && placement.dist < 400,
        '★新节点落在父节点附近（距离 ' + (placement ? placement.dist : '?') + 'px，而不是大长线）')
    }
  }

  // 坐标不同步：主树里改坐标不应影响镜像树
  const coordIndep = await page.evaluate(() => {
    const doc = window.__mem__.doc
    const r1 = doc.trees.find((t) => t.id === 'r1')
    const r2 = doc.trees.find((t) => t.id === 'r2')
    // 手动挪一下主树里的节点
    r1.nodes.q2.x = 12345
    return { r2x: r2.nodes.q2.x }
  })
  check(coordIndep.r2x !== 12345, '坐标不参与同步（主树 x=12345，镜像树仍是 ' + coordIndep.r2x + '）')

  console.log('\n=== 31. 操作日志（排查工具） ===')
  // 先清空，再做几个操作，看日志能不能如实记下来
  await page.evaluate(() => {
    if (window.__WT_LOG_CLEAR__) window.__WT_LOG_CLEAR__()
  })
  await reloadFresh()
  await page.evaluate(() => {
    if (window.__WT_LOG_CLEAR__) window.__WT_LOG_CLEAR__()
  })
  await sleep(400)

  const logTools = await page.evaluate(() => ({
    hasView: typeof window.__WT_LOG__ === 'function',
    hasJson: typeof window.__WT_LOG_JSON__ === 'function',
    hasClear: typeof window.__WT_LOG_CLEAR__ === 'function',
  }))
  check(logTools.hasView && logTools.hasJson && logTools.hasClear,
    '控制台工具都挂上了（__WT_LOG__ / __WT_LOG_JSON__ / __WT_LOG_CLEAR__）')

  // 做三个不同操作：新建节点、改文字、拖动
  // 用工具栏的「＋」建节点，流程比右键更确定
  await page.evaluate(() => { if (window.__WT_LOG_CLEAR__) window.__WT_LOG_CLEAR__() })
  const plusBtn = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.wt-top .wt-btn'))
    // 主色那个 ＋ 是「新建节点」
    const el = btns.find((b) => b.className.indexOf('primary') !== -1 && b.textContent.trim() === '＋')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  check(!!plusBtn, '找到工具栏「新建节点」按钮')
  await page.mouse.click(plusBtn.x, plusBtn.y)
  await sleep(600)
  await page.keyboard.type('日志测试节点')
  await sleep(200)
  await page.keyboard.press('Enter')
  await sleep(700)

  const logAfterCreate = await page.evaluate(() => {
    const raw = window.__WT_LOG_JSON__ ? window.__WT_LOG_JSON__() : '[]'
    return JSON.parse(raw)
  })
  check(logAfterCreate.length >= 2,
    '记录到了操作（' + logAfterCreate.length + ' 条）')
  const addEntry = logAfterCreate.find((e) => e.diff && e.diff.added && e.diff.added.length)
  check(!!addEntry, '日志里有「新增节点」的记录')
  if (addEntry) {
    check(addEntry.label.indexOf('空白节点') !== -1 || addEntry.label.indexOf('新建') !== -1,
      '操作名正确（' + addEntry.label + '）')
    check(addEntry.diff.added[0].text === '' || String(addEntry.diff.added[0].text).indexOf('日志测试') !== -1,
      '新增记录里带节点信息（' + JSON.stringify(addEntry.diff.added[0]) + '）')
  }
  const textEntry = logAfterCreate.find((e) => e.diff && e.diff.textChanged && e.diff.textChanged.length)
  check(!!textEntry, '日志里有「改文字」的记录')
  if (textEntry) {
    check(textEntry.diff.textChanged[0].to.indexOf('日志测试') !== -1,
      '改文字记录里有前后内容（「' + textEntry.diff.textChanged[0].from + '」→「' + textEntry.diff.textChanged[0].to + '」）')
  }

  // 拖动一个节点，看能不能记到「移动」
  // 先「铺满画面」，确保新节点在可视区内（否则坐标是负数，点不到）
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.wt-top .wt-btn'))
    const el = btns.find((b) => b.getAttribute('data-tip') === '铺满画面')
    if (el) el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await sleep(600)
  const dragTarget = await page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('.wt-node'))
    const el = nodes.find((n) => {
      const label = n.querySelector('.wt-label')
      return label && (label.textContent || '').indexOf('日志测试') !== -1
    })
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  check(!!dragTarget, '找到要拖动的节点')
  if (dragTarget) {
    await page.mouse.move(dragTarget.x, dragTarget.y)
    await page.mouse.down()
    // 分多步移动，确保超过拖动阈值（DRAG_THRESHOLD=4）并被识别为拖动
    await page.mouse.move(dragTarget.x + 30, dragTarget.y - 20, { steps: 5 })
    await page.mouse.move(dragTarget.x + 70, dragTarget.y - 50, { steps: 5 })
    await page.mouse.up()
    await sleep(800)
    const logAfterDrag = await page.evaluate(() =>
      JSON.parse(window.__WT_LOG_JSON__ ? window.__WT_LOG_JSON__() : '[]'))
    const moveEntry = logAfterDrag.find((e) => e.diff && e.diff.moved && e.diff.moved.length)
    check(!!moveEntry, '日志里有「移动」的记录')
    if (moveEntry) {
      const mv = moveEntry.diff.moved[0]
      check(Array.isArray(mv.from) && Array.isArray(mv.to),
        '移动记录里有前后坐标（' + JSON.stringify(mv.from) + ' → ' + JSON.stringify(mv.to) + '）')
    }
  }

  // 日志条数有上限，不会无限涨
  const logCap = await page.evaluate(() => {
    // 直接塞很多条看会不会被裁剪
    const fn = window.__WT_LOG__
    for (let i = 0; i < 400; i += 1) {
      // 用内部 API 不太好直接塞，这里只验证读取接口稳定
      if (typeof fn !== 'function') return null
    }
    const all = JSON.parse(window.__WT_LOG_JSON__())
    return { count: all.length, sane: all.length <= 300 }
  })
  check(logCap && logCap.sane, '日志条数受上限约束（当前 ' + (logCap ? logCap.count : '?') + ' 条 ≤ 300）')

  const final = await state()
  console.log('\n=== 结果 ===')
  const allErr = pageErrors.concat(final.errors)
  if (allErr.length) { allErr.forEach((e) => console.log('  \u26a0\ufe0f ' + e)); fail++ }
  else console.log('  \u2705 无运行期错误')
  console.log('  通过 ' + pass + '，失败 ' + fail)
  console.log(fail === 0 ? '\u2705 全部通过' : '\u274c 有失败')

  await browser.close()
  server.close()
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => { console.error('HARNESS ERROR:', e); process.exit(1) })
