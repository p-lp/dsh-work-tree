// 用真实 Chrome 把插件组件跑起来，实际点一遍，看删除到底哪一步断了。
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const puppeteer = require('puppeteer-core')

const DIR = __dirname
const ROOT = path.join(DIR, '..', '..')
const CLIENT = path.join(ROOT, 'work-tree', 'client.js')
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}

function serve(port) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = decodeURIComponent((req.url || '/').split('?')[0])
      let file
      if (url === '/' || url === '/index.html') file = path.join(DIR, 'index.html')
      else if (url.startsWith('/umd/')) {
        // /umd/react/react.development.js -> node_modules/react/react.development.js
        const rest = url.slice('/umd/'.length).split('/')
        file = path.join(DIR, 'node_modules', rest[0], 'umd', rest.slice(1).join('/'))
      }
      else if (url === '/client.js') file = CLIENT
      else { res.writeHead(404); res.end('nf'); return }
      try {
        const body = fs.readFileSync(file)
        res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' })
        res.end(body)
      } catch { res.writeHead(404); res.end('nf') }
    })
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const PORT = 8791
  const server = await serve(PORT)
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 900, height: 700 })

  const consoleErrors = []
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') consoleErrors.push(m.type() + ': ' + m.text())
  })
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message))

  await page.goto('http://127.0.0.1:' + PORT + '/', { waitUntil: 'networkidle0' })

  // 装好 React 和插件：直接把文件内容注入，避免任何静态路由问题
  const reactSrc = fs.readFileSync(path.join(DIR, 'node_modules', 'react', 'umd', 'react.development.js'), 'utf8')
  const reactDomSrc = fs.readFileSync(path.join(DIR, 'node_modules', 'react-dom', 'umd', 'react-dom.development.js'), 'utf8')
  const clientSrc = fs.readFileSync(CLIENT, 'utf8')

  const booted = await page.evaluate((reactCode, reactDomCode, clientCode) => {
    const run = (code) => { (0, eval)(code) }
    run(reactCode)
    run(reactDomCode)
    const ok = window.__boot__(window.React, window.ReactDOM, clientCode)
    return { ok, errors: window.__ERRORS__ }
  }, reactSrc, reactDomSrc, clientSrc)

  if (!booted.ok) {
    console.log('BOOT FAILED', booted.errors)
    await browser.close(); server.close(); process.exit(1)
  }

  // 渲染组件
  await page.evaluate(() => {
    window.__mount__ = function () {
      const root = window.ReactDOM.createRoot(document.getElementById('box'))
      root.render(window.React.createElement(window.__COMPONENT__))
      window.__root__ = root
    }
    window.__mount__()
  })
  await sleep(600)

  const dumpState = () => page.evaluate(() => {
    const t = window.__mem__.doc.trees[0]
    return {
      ids: Object.keys(t.nodes),
      texts: Object.values(t.nodes).map((n) => n.text),
      rev: window.__mem__.rev,
      errors: window.__ERRORS__,
      log: window.__LOG__,
    }
  })

  const before = await dumpState()
  console.log('=== 初始 ===')
  console.log('节点:', before.ids.join(','))
  console.log('rev:', before.rev)
  if (before.errors.length) console.log('组件错误:', before.errors)

  // ---------- 找节点元素 ----------
  const nodeInfo = await page.evaluate(() => {
    const ns = Array.from(document.querySelectorAll('.wt-node'))
    return ns.map((n) => ({ text: n.textContent, cls: n.className }))
  })
  console.log('渲染出的节点:', JSON.stringify(nodeInfo, null, 2))

  if (nodeInfo.length === 0) {
    console.log('!!! 画布没有渲染出任何节点')
    await browser.close(); server.close(); process.exit(1)
  }

  // ---------- 测试 1：右键菜单 ----------
  console.log('\n=== 测试 1：右键第一个节点 ===')
  const box = await page.evaluate(() => {
    const n = document.querySelectorAll('.wt-node')[1]
    const r = n.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  await page.mouse.click(box.x, box.y, { button: 'right' })
  await sleep(300)

  const menuInfo = await page.evaluate(() => {
    const m = document.querySelector('.wt-menu')
    if (!m) return { found: false }
    const r = m.getBoundingClientRect()
    return {
      found: true,
      rect: { x: r.x, y: r.y, w: r.width, h: r.height },
      items: Array.from(m.querySelectorAll('.wt-menu-item')).map((i) => ({
        text: i.textContent, act: i.getAttribute('data-act'),
        rect: (() => { const b = i.getBoundingClientRect(); return { x:b.x, y:b.y, w:b.width, h:b.height } })(),
      })),
    }
  })
  console.log('菜单:', JSON.stringify(menuInfo, null, 2))

  if (menuInfo.found) {
    const del = menuInfo.items.find((i) => i.act === 'delete')
    if (del) {
      console.log('点击删除项，坐标:', del.rect.x + del.rect.w / 2, del.rect.y + del.rect.h / 2)
      await page.mouse.click(del.rect.x + del.rect.w / 2, del.rect.y + del.rect.h / 2)
      await sleep(400)
      const after = await dumpState()
      console.log('删除后节点数:', after.ids.length, 'rev:', after.rev)
      console.log('节点:', after.ids.join(','))
      console.log(after.ids.length < before.ids.length ? '✅ 右键删除生效' : '❌ 右键删除无效')
      if (after.errors.length) console.log('错误:', after.errors)
    }
  } else {
    console.log('❌ 右键没有弹出菜单')
  }

  await browser.close()
  server.close()
})().catch((e) => {
  console.error('HARNESS ERROR:', e)
  process.exit(1)
})
