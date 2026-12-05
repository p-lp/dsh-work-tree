// 从 work-tree/client.js 抽出坐标/布局/尺寸逻辑，用真实代码验证。
// 注意：client.js 改了函数依赖后，这个抽取清单必须同步更新，否则会 ReferenceError。
const fs = require('node:fs')
const path = require('node:path')

const src = fs.readFileSync(path.join(__dirname, '..', 'work-tree', 'client.js'), 'utf8')

function sliceFunction(name) {
  const start = src.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('not found: ' + name)
  let depth = 0
  let i = src.indexOf('{', start)
  for (; i < src.length; i++) {
    const ch = src[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return src.slice(start, i + 1)
    }
  }
  throw new Error('unbalanced: ' + name)
}

function sliceConsts() {
  const start = src.indexOf('const NODE_H =')
  const end = src.indexOf('const DRAG_THRESHOLD =')
  if (start < 0 || end < 0) throw new Error('常量未找到')
  return src.slice(start, end)
}

function sliceTidyConsts() {
  const start = src.indexOf('const H_GAP = 22')
  const end = src.indexOf('function depthOf')
  if (start < 0 || end < 0) throw new Error('tidy 常量未找到')
  return src.slice(start, end)
}

function sliceCollectSubtree() {
  // collectSubtree 和 countDescendants 紧挨着定义
  return sliceFunction('collectSubtree') + '\n' + sliceFunction('countDescendants')
}

const code = [
  sliceConsts(),
  sliceTidyConsts(),
  'const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))',
  'const newId = (p) => p + Math.random().toString(36).slice(2, 8)',
  // nodeSize 的全部依赖，按源码里的定义顺序
  sliceFunction('charW'),
  sliceFunction('textWidth'),
  sliceFunction('textLines'),
  sliceFunction('hasLinks'),
  sliceFunction('nodeSize'),
  sliceFunction('nodeWidth'),
  sliceFunction('isDone'),
  sliceCollectSubtree(),
  sliceFunction('depthOf'),
  sliceFunction('tidyPositions'),
  sliceFunction('ensurePositions'),
  sliceFunction('hiddenSet'),
  sliceFunction('boundsOf'),
  `module.exports = { tidyPositions, ensurePositions, boundsOf, hiddenSet, nodeSize, nodeWidth,
    textWidth, collectSubtree, countDescendants, isDone,
    NODE_H, MIN_W, MAX_W, LINE_H, MAX_ROWS, FONT }`,
].join('\n')

const sandbox = { module: { exports: {} } }
new Function('module', code)(sandbox.module)
const M = sandbox.module.exports
const {
  tidyPositions, ensurePositions, boundsOf, hiddenSet, nodeSize, nodeWidth,
  textWidth, collectSubtree, countDescendants, isDone,
  NODE_H, MIN_W, MAX_W, LINE_H, MAX_ROWS,
} = M

let fail = 0
const check = (cond, msg) => {
  if (!cond) {
    fail++
    console.log('FAIL: ' + msg)
  }
}

// ---- 构造树（故意不带坐标，模拟老数据）----
const nodes = {}
function mk(id, text, parent) {
  nodes[id] = { id, parent, children: [], text, done: false, collapsed: false }
  return id
}
mk('a', '修改简历', null)
mk('b', '整理项目经历', 'a')
mk('c', '和 AI 讨论措辞', 'a')
mk('d', '补充量化数据', 'c')
mk('e', '英文版', 'c')
mk('g', '作品集', null)
nodes.a.children = ['b', 'c']
nodes.c.children = ['d', 'e']
const tree = { roots: ['a', 'g'], nodes }

// 1. 老数据没有坐标 -> ensurePositions 应补齐并报告改动
const migrated = ensurePositions(tree)
check(migrated === true, 'ensurePositions 没有报告迁移')
for (const node of Object.values(nodes)) {
  check(typeof node.x === 'number' && typeof node.y === 'number', `${node.id} 坐标未补齐`)
  check(Number.isFinite(node.x) && Number.isFinite(node.y), `${node.id} 坐标不是有限数`)
}

// 2. 再跑一次不应报告改动（幂等）
check(ensurePositions(tree) === false, 'ensurePositions 不幂等：第二次仍报告改动')

// 3. 子节点必须在父节点下方
for (const node of Object.values(nodes)) {
  for (const cid of node.children) {
    check(nodes[cid].y > node.y, `${cid} 没有排在 ${node.id} 下方`)
  }
}

// 4. 同级节点不能完全重合
const seen = new Map()
for (const node of Object.values(nodes)) {
  const key = node.x.toFixed(1) + ',' + node.y.toFixed(1)
  check(!seen.has(key), `${node.id} 与 ${seen.get(key)} 坐标完全重合`)
  seen.set(key, node.id)
}

// 5. 手动坐标必须被保留，不被 tidy 覆盖
const manualTree = {
  roots: ['m1'],
  nodes: {
    m1: { id: 'm1', parent: null, children: [], text: '手动', done: false, x: 777, y: 333 },
  },
}
check(ensurePositions(manualTree) === false, '已有坐标的树被误判为需要迁移')
check(manualTree.nodes.m1.x === 777 && manualTree.nodes.m1.y === 333, '手动坐标被覆盖')

// 6. boundsOf 应覆盖所有节点（用真实尺寸，不是固定 NODE_H）
const b = boundsOf(tree)
for (const node of Object.values(nodes)) {
  const size = nodeSize(node)
  check(b.minX <= node.x - size.w / 2 + 0.01, `${node.id} 左边界没被包围盒覆盖`)
  check(b.maxX >= node.x + size.w / 2 - 0.01, `${node.id} 右边界没被包围盒覆盖`)
  check(b.minY <= node.y - size.h / 2 + 0.01, `${node.id} 上边界没被包围盒覆盖`)
  check(b.maxY >= node.y + size.h / 2 - 0.01, `${node.id} 下边界没被包围盒覆盖`)
}

// 7. isDone 兼容两种字段
check(isDone({ done: true }) === true, 'isDone 没识别 done=true')
check(isDone({ status: 'done' }) === true, 'isDone 没识别 status=done')
check(isDone({ done: false }) === false, 'isDone 误判 done=false')
check(isDone({}) === false, 'isDone 误判空对象')
check(isDone(null) === false, 'isDone 没处理 null')

// 8. 宽度夹取
check(nodeWidth({ text: '很长很长很长很长很长很长很长很长很长很长的标题' }) === MAX_W, '长标题没有夹到上限')
check(nodeWidth({ text: '' }) >= MIN_W, '空标题宽度非法')

// 9. 空树不炸
const emptyBounds = boundsOf(null)
check(emptyBounds.minX === 0 && emptyBounds.maxX === 0, '空树包围盒非法')
check(ensurePositions(null) === false, 'ensurePositions(null) 应返回 false')

// ---- 10. 多行文字：高度必须随行数增长 ----
const one = nodeSize({ text: '一行' })
const two = nodeSize({ text: '一行\n两行' })
const three = nodeSize({ text: '一行\n两行\n三行' })
check(one.rows === 1 && one.h === NODE_H, '单行节点高度应为 NODE_H（实得 ' + one.h + '）')
check(two.rows === 2 && two.h > one.h, '两行节点应更高（' + one.h + ' -> ' + two.h + '）')
check(three.h > two.h, '三行节点应更高（' + two.h + ' -> ' + three.h + '）')
check(two.h === Math.max(NODE_H, 2 * LINE_H + 14), '两行高度公式不符（实得 ' + two.h + '）')

// 11. 行数上限
const many = nodeSize({ text: new Array(20).fill('行').join('\n') })
check(many.rows === MAX_ROWS, '超长文本行数应夹到 ' + MAX_ROWS + '（实得 ' + many.rows + '）')
check(many.h <= MAX_ROWS * LINE_H + 20, '超高节点高度失控（' + many.h + '）')

// 12. 不做自动折行：一行长文字就是一行（宽度夹到上限，不折行）
const longLine = nodeSize({ text: '这是一段很长很长很长很长很长很长的文字会被自动折行' })
check(longLine.rows === 1, '超宽单行不应被拆成多行（实得 ' + longLine.rows + ' 行）')
check(longLine.w === MAX_W, '超宽单行宽度应夹到 MAX_W（实得 ' + longLine.w + '）')
check(longLine.h === NODE_H, '超宽单行高度应保持单行高度（实得 ' + longLine.h + '）')

// 12b. 宽度上限必须比旧值宽 —— 不折行时窄上限会裁掉太多字
check(MAX_W >= 300, '不折行模式下 MAX_W 应放宽（实得 ' + MAX_W + '）')

// 12c. 只有显式 \n 才会增加行数
check(nodeSize({ text: 'aaa\nbbb\nccc' }).rows === 3, '显式 3 行应得到 3 行')
check(nodeSize({ text: 'aaa bbb ccc ddd eee fff ggg hhh' }).rows === 1, '空格不应产生换行')

// 13. 有 links 的节点要更宽（给右侧色块留位置）
// 注意：文字太短时会被 MIN_W 夹住，两种情况同宽 —— 所以这里用中等长度的文字，
// 让它落在 MIN_W..MAX_W 之间，才测得出预留宽度。
const plain = nodeSize({ text: '整理项目经历', x: 0, y: 0 })
const linked = nodeSize({ text: '整理项目经历', x: 0, y: 0, links: [{ id: 's1' }] })
check(plain.w > MIN_W, '测试用例宽度被 MIN_W 夹住了，测不出预留（' + plain.w + '）')
check(plain.w < MAX_W, '测试用例宽度被 MAX_W 夹住了，测不出预留（' + plain.w + '）')
check(linked.w > plain.w, '有关联的节点应更宽（' + plain.w + ' -> ' + linked.w + '）')
check(linked.w - plain.w >= 20, '右侧预留宽度不足（差 ' + (linked.w - plain.w) + 'px）')
// 短节点被 MIN_W 兜底时，也不应该因为加了 links 反而变窄
check(nodeSize({ text: 'a', links: [{ id: 'x' }] }).w >= MIN_W, '短节点加关联后不应低于 MIN_W')

// 14. CRLF 也要被规范化
check(nodeSize({ text: 'a\r\nb' }).rows === 2, 'CRLF 没有被正确识别为两行')

// ---- 15. 折叠：hiddenSet ----
const foldTree = {
  roots: ['r1'],
  nodes: {
    r1: { id: 'r1', parent: null, children: ['c1', 'c2'], text: 'r', collapsed: false },
    c1: { id: 'c1', parent: 'r1', children: ['g1'], text: 'c1', collapsed: false },
    c2: { id: 'c2', parent: 'r1', children: [], text: 'c2', collapsed: false },
    g1: { id: 'g1', parent: 'c1', children: [], text: 'g1', collapsed: false },
  },
}
check(hiddenSet(foldTree).size === 0, '没有折叠时不应该有隐藏节点')
foldTree.nodes.r1.collapsed = true
let hid = hiddenSet(foldTree)
check(hid.size === 3 && hid.has('c1') && hid.has('c2') && hid.has('g1'), '折叠 r1 应隐藏全部 3 个后代')
foldTree.nodes.r1.collapsed = false
foldTree.nodes.c1.collapsed = true
hid = hiddenSet(foldTree)
check(hid.size === 1 && hid.has('g1'), '折叠 c1 只应隐藏 g1（实得 ' + [...hid].join(',') + '）')

// 折叠后 boundsOf 必须跳过隐藏节点
foldTree.nodes.r1.collapsed = true
foldTree.nodes.r1.x = 100
foldTree.nodes.r1.y = 100
foldTree.nodes.c1.x = 5000
foldTree.nodes.c1.y = 5000
foldTree.nodes.g1.x = -5000
foldTree.nodes.g1.y = -5000
const bAll = boundsOf(foldTree)
const bVis = boundsOf(foldTree, hiddenSet(foldTree))
check(bAll.maxX > 4000, '不传 hidden 时包围盒应包含全部节点（实得 maxX ' + bAll.maxX + '）')
check(bVis.maxX < 400, '传 hidden 后包围盒应排除折叠节点（实得 maxX ' + bVis.maxX + '）')

// 16. 子树收集 / 计数
check(collectSubtree(foldTree, 'r1', []).length === 4, 'collectSubtree 应收集全部 4 个节点')
check(countDescendants(foldTree, 'r1') === 3, 'r1 应有 3 个后代（实得 ' + countDescendants(foldTree, 'r1') + '）')
check(countDescendants(foldTree, 'g1') === 0, '叶子节点后代数应为 0')
check(countDescendants(foldTree, 'nope') === 0, '不存在的节点不应崩')
check(collectSubtree(foldTree, 'r1', []).length > 0, '不传 out 也不应崩')

// 17. 字宽估算：中文比英文宽
check(textWidth('中文') > textWidth('ab'), '等长中文应比英文宽')
check(textWidth('中文') === 26, '两个中文字应等于 2×字号（实得 ' + textWidth('中文') + '）')

console.log('bounds', b)
console.log('')
console.log(fail === 0 ? 'ALL CHECKS PASSED' : fail + ' CHECK(S) FAILED')
process.exit(fail === 0 ? 0 : 1)
