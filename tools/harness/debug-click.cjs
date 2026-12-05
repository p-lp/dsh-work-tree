// 针对单击切完成做细查：确认状态切换的时序与重复点击行为。
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const puppeteer = require('puppeteer-core')

const DIR = __dirname
const CLIENT = path.join(DIR, '..', '..', 'work-tree', 'client.js')
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const server = http.createServer((req, res) => {
    const url = (req.url || '/').split('?')[0]
    const file = url === '/' ? path.join(DIR, 'index.html') : url === '/client.js' ? CLIENT : null
    if (!file) { res.writeHead(404); res.end('nf'); return }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(fs.readFileSync(file))
  })
  await new Promise((r) => server.listen(8795, '127.0.0.1', r))

  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new', args: ['--no-sandbox'],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 900, height: 700 })
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await page.goto('http://127.0.0.1:8795/', { waitUntil: 'networkidle0' })

  const reactSrc = fs.readFileSync(path.join(DIR, 'node_modules/react/umd/react.development.js'), 'utf8')
  const reactDomSrc = fs.readFileSync(path.join(DIR, 'node_modules/react-dom/umd/react-dom.development.js'), 'utf8')
  const clientSrc = fs.readFileSync(CLIENT, 'utf8')

  await page.evaluate((r, rd, c) => {
    ;(0, eval)(r); (0, eval)(rd)
    window.__boot__(window.React, window.ReactDOM, c)
  }, reactSrc, reactDomSrc, clientSrc)

  await page.evaluate(() => {
    const host = document.getElementById('box')
    host.innerHTML = ''
    const root = window.ReactDOM.createRoot(host)
    root.render(window.React.createElement(window.__COMPONENT__))
    window.__root__ = root
  })
  await sleep(700)

  const dump = () => page.evaluate(() => {
    const t = window.__mem__.doc.trees[0]
    return Object.values(t.nodes).map((n) => n.id + ':' + (n.done ? 'DONE' : 'todo')).join('  ')
  })

  const box = () => page.evaluate(() => {
    const n = document.querySelectorAll('.wt-node')[1]
    const r = n.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })

  console.log('初始:', await dump())
  const b = await box()
  console.log('节点位置:', b)

  console.log('\n--- 单击 1 ---')
  await page.mouse.click(b.x, b.y)
  await sleep(700)
  console.log('结果:', await dump())

  console.log('\n--- 单击 2 ---')
  await page.mouse.click(b.x, b.y)
  await sleep(700)
  console.log('结果:', await dump())

  console.log('\n--- 单击 3 ---')
  await page.mouse.click(b.x, b.y)
  await sleep(700)
  console.log('结果:', await dump())

  await browser.close()
  server.close()
})().catch((e) => { console.error(e); process.exit(1) })
