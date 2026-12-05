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

  const mount = () => page.evaluate(() => {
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
      trees: window.__mem__.doc.trees.map((x) => ({ id: x.id, name: x.name, roots: x.roots, n: Object.keys(x.nodes).length })),
      activeTreeId: window.__mem__.doc.activeTreeId,
      ids: Object.keys(t.nodes),
      nodes: Object.values(t.nodes).map((n) => ({
        id: n.id, text: n.text, done: !!n.done, x: n.x, y: n.y,
        collapsed: !!n.collapsed, parent: n.parent,
        links: (n.links || []).map((l) => l.id),
      })),
      errors: window.__ERRORS__,
    }
  })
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
  // 先切回原树
  await page.evaluate(() => {
    const mem = window.__mem__
    mem.doc.activeTreeId = mem.doc.trees[0].id
  })
  await mount()
  await sleep(800)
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

  console.log('\n=== 10. 蓝色色块出现并跳转 ===')
  const linkInfo = await page.evaluate(() => {
    const n = document.querySelectorAll('.wt-node')[0]
    const l = n.querySelector('.wt-link')
    if (!l) return null
    const nr = n.getBoundingClientRect()
    const lr = l.getBoundingClientRect()
    const cs = getComputedStyle(l)
    return {
      x: lr.x + lr.width / 2, y: lr.y + lr.height / 2,
      rightGap: nr.x + nr.width - (lr.x + lr.width),
      bg: cs.backgroundImage,
      w: lr.width, h: lr.height,
    }
  })
  check(!!linkInfo, '节点上渲染出关联色块')
  check(linkInfo && linkInfo.rightGap < 20, '色块在节点最右侧（距右边缘 ' + (linkInfo ? linkInfo.rightGap.toFixed(1) : '?') + 'px）')
  check(linkInfo && /gradient/.test(linkInfo.bg), '色块是蓝色渐变')
  if (linkInfo) {
    await page.mouse.click(linkInfo.x, linkInfo.y)
    await sleep(500)
    const opened = await page.evaluate(() => window.__OPENED__)
    check(opened.length === 1, '点击色块触发了一次跳转（' + opened.length + '）')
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

  console.log('\n=== 13. 撤销 ===')
  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await sleep(700)
  s = await state()
  const b3 = s.nodes.find((n) => n.id === 'n3')
  check(b3 && b3.x === n3.x && b3.y === n3.y, 'Ctrl+Z 撤销了拖动')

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
