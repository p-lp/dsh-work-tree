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
  // exportSubtree / pasteIntoTree 用到的深拷贝
  'const clone = (value) => JSON.parse(JSON.stringify(value))',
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
  // 工作树分级 + 镜像同步 + 跨树搬运
  sliceFunction('treeIndex'),
  sliceFunction('flattenTrees'),
  sliceFunction('descendantTreeIds'),
  sliceFunction('treeDepth'),
  sliceFunction('findTreeParentForNode'),
  sliceFunction('copyNodeContent'),
  sliceFunction('isOrphanNode'),
  sliceFunction('repairRoots'),
  sliceFunction('rectsOverlap'),
  sliceFunction('overlapArea'),
  sliceFunction('nodeRects'),
  sliceFunction('findFreeSpot'),
  sliceFunction('placeNewNodes'),
  sliceFunction('unlinkFromParent'),
  sliceFunction('pourSubtreeInto'),
  sliceFunction('syncMirrors'),
  sliceFunction('exportSubtree'),
  sliceFunction('pasteIntoTree'),
  sliceFunction('rebuildMirrors'),
  'const MAX_TREE_DEPTH = 8',
  'const PLACE_PAD = 14',
  `module.exports = { tidyPositions, ensurePositions, boundsOf, hiddenSet, nodeSize, nodeWidth,
    textWidth, collectSubtree, countDescendants, isDone,
    treeIndex, flattenTrees, descendantTreeIds, syncMirrors, exportSubtree, pasteIntoTree,
    pourSubtreeInto, copyNodeContent, rebuildMirrors,
    treeDepth, findTreeParentForNode, isOrphanNode, repairRoots, findFreeSpot, rectsOverlap, overlapArea,
    nodeRects, MAX_TREE_DEPTH, PLACE_PAD,
    NODE_H, MIN_W, MAX_W, LINE_H, MAX_ROWS, FONT }`,
].join('\n')

const sandbox = { module: { exports: {} } }
new Function('module', code)(sandbox.module)
const M = sandbox.module.exports
const {
  tidyPositions, ensurePositions, boundsOf, hiddenSet, nodeSize, nodeWidth,
  textWidth, collectSubtree, countDescendants, isDone,
  treeIndex, flattenTrees, descendantTreeIds, syncMirrors, exportSubtree, pasteIntoTree,
  treeDepth, findTreeParentForNode, isOrphanNode, repairRoots, findFreeSpot, rectsOverlap, overlapArea,
  MAX_TREE_DEPTH, PLACE_PAD,
  rebuildMirrors,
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

// ---- 18. 工作树分级 ----
const doc = {
  schemaVersion: 1,
  activeTreeId: 'A',
  trees: [
    { id: 'A', name: '主树', roots: ['a1'], nodes: { a1: { id: 'a1', parent: null, children: [] } } },
    { id: 'B', name: '子1', parentTreeId: 'A', roots: ['b1'], nodes: { b1: { id: 'b1', parent: null, children: [] } } },
    { id: 'C', name: '孙1', parentTreeId: 'B', roots: ['c1'], nodes: { c1: { id: 'c1', parent: null, children: [] } } },
    { id: 'D', name: '另一主树', roots: ['d1'], nodes: { d1: { id: 'd1', parent: null, children: [] } } },
  ],
}
const flat = flattenTrees(doc)
check(flat.length === 4, 'flattenTrees 应返回全部 4 棵树（实得 ' + flat.length + '）')
check(flat[0].tree.id === 'A' && flat[0].depth === 0, 'A 是根级 depth 0')
check(flat[1].tree.id === 'B' && flat[1].depth === 1, 'B 是 A 的子级 depth 1（实得 ' + (flat[1] && flat[1].depth) + '）')
check(flat[2].tree.id === 'C' && flat[2].depth === 2, 'C 是 B 的子级 depth 2（实得 ' + (flat[2] && flat[2].depth) + '）')
check(flat[3].tree.id === 'D' && flat[3].depth === 0, 'D 是另一个根级')

const desc = descendantTreeIds(doc, 'A')
check(desc.size === 2 && desc.has('B') && desc.has('C'), 'A 的后代树是 B、C（实得 ' + [...desc].join(',') + '）')
check(descendantTreeIds(doc, 'C').size === 0, '叶子树没有后代树')

// 环引用不能把树弄丢
const cyclic = {
  trees: [
    { id: 'X', roots: [], nodes: {}, parentTreeId: 'Y' },
    { id: 'Y', roots: [], nodes: {}, parentTreeId: 'X' },
  ],
}
const flatCyclic = flattenTrees(cyclic)
check(flatCyclic.length === 2, '互相引用的坏数据也要把两棵树都列出来（实得 ' + flatCyclic.length + '）')

// 指向不存在的父：降级成根级，不能消失
const dangling = {
  trees: [{ id: 'X', roots: [], nodes: {}, parentTreeId: '不存在' }],
}
const flatDangling = flattenTrees(dangling)
check(flatDangling.length === 1 && flatDangling[0].depth === 0, '父级不存在时降级为根级')

// ---- 19. 镜像同步 ----
function mkTree(id, specs, mirror) {
  const nodes = {}
  for (const s of specs) nodes[s.id] = Object.assign({ x: 0, y: 0, links: [], collapsed: false }, s)
  const t = { id, name: id, roots: specs.filter((s) => !s.parent).map((s) => s.id), nodes, updatedAt: 0 }
  if (mirror) t.mirror = mirror
  return t
}
// 源树：S1 是根，S1 -> S2 -> S3
const srcTree = mkTree('SRC', [
  { id: 'S1', parent: null, children: ['S2'], text: '根', done: false, createdAt: 1 },
  { id: 'S2', parent: 'S1', children: ['S3'], text: '中间', done: false, createdAt: 2 },
  { id: 'S3', parent: 'S2', children: [], text: '叶', done: false, createdAt: 3 },
])
// 镜像树：就是 S1 这棵子树
const mirTree = mkTree('MIR', [
  { id: 'S1', parent: null, children: ['S2'], text: '根', done: false, createdAt: 1 },
  { id: 'S2', parent: 'S1', children: ['S3'], text: '中间', done: false, createdAt: 2 },
  { id: 'S3', parent: 'S2', children: [], text: '叶', done: false, createdAt: 3 },
], { treeId: 'SRC', nodeId: 'S1' })
const mdoc = { trees: [srcTree, mirTree] }

// 源树改文字 + 标完成
srcTree.nodes.S2.text = '源改过'
srcTree.nodes.S2.done = true
check(syncMirrors(mdoc, 'SRC') === true, '源树改动触发了同步')
check(mirTree.nodes.S2.text === '源改过', '镜像树同步到文字（实得 ' + mirTree.nodes.S2.text + '）')
check(mirTree.nodes.S2.done === true, '镜像树同步到完成状态')

// 反向：镜像树加一个节点，源树应该也有
mirTree.nodes.S4 = { id: 'S4', parent: 'S3', children: [], text: '镜像里加的', done: false, x: 0, y: 0, links: [], createdAt: 4 }
mirTree.nodes.S3.children.push('S4')
check(syncMirrors(mdoc, 'MIR') === true, '镜像树改动触发了同步')
check(!!srcTree.nodes.S4, '镜像树新增的节点同步回了源树')
check(srcTree.nodes.S3.children.indexOf('S4') !== -1, '父子的 children 关系也同步了')

// 镜像树删节点 → 源树也删
delete mirTree.nodes.S4
mirTree.nodes.S3.children = mirTree.nodes.S3.children.filter((c) => c !== 'S4')
syncMirrors(mdoc, 'MIR')
check(!srcTree.nodes.S4, '镜像树删掉的节点从源树消失了')

// 坐标不同步：镜像树自己的摆放要保留
mirTree.nodes.S2.x = 999
mirTree.nodes.S2.y = 888
srcTree.nodes.S2.text = '再改一次'
syncMirrors(mdoc, 'SRC')
check(mirTree.nodes.S2.x === 999 && mirTree.nodes.S2.y === 888, '同步不动坐标（镜像树保留自己的摆放）')
check(mirTree.nodes.S2.text === '再改一次', '内容仍然同步')

// 源树的根被删 → 镜像解除关系但不删数据
delete srcTree.nodes.S1
srcTree.nodes = { S2: srcTree.nodes.S2, S3: srcTree.nodes.S3 }
srcTree.nodes.S2.parent = null
srcTree.roots = ['S2']
syncMirrors(mdoc, 'SRC')
check(mirTree.mirror === null, '源树根没了，镜像关系被解除')
check(Object.keys(mirTree.nodes).length > 0, '解除镜像后数据还在（' + Object.keys(mirTree.nodes).length + ' 个节点）')

// ---- 20. 跨树复制（exportSubtree）----
const copySrc = mkTree('CS', [
  { id: 'C1', parent: null, children: ['C2'], text: 'copy根', done: false, createdAt: 1 },
  { id: 'C2', parent: 'C1', children: [], text: 'copy子', done: false, createdAt: 2 },
])
const idMap = new Map([['C1', 'NEW1'], ['C2', 'NEW2']])
const bundle = exportSubtree(copySrc, 'C1', (old) => idMap.get(old))
check(bundle.rootId === 'NEW1', 'exportSubtree 返回新的根 id')
check(Object.keys(bundle.nodes).length === 2, 'exportSubtree 导出了 2 个节点')
check(bundle.nodes.NEW1.children[0] === 'NEW2', '导出的子节点 id 被重写')
check(bundle.nodes.NEW2.parent === 'NEW1', '导出的父子关系被重写')
check(copySrc.nodes.C1 && copySrc.nodes.C2, '导出不影响源树')

// ---- 21. 粘贴到目标树 ----
const destTree = mkTree('DST', [
  { id: 'D1', parent: null, children: [], text: '目标根', done: false, createdAt: 1 },
])
const pastedRoot = pasteIntoTree(destTree, bundle, 'D1')
check(pastedRoot === 'NEW1', 'pasteIntoTree 返回粘贴的根')
check(destTree.nodes.NEW1.parent === 'D1', '粘贴的根挂到了目标节点下')
check(destTree.nodes.D1.children.indexOf('NEW1') !== -1, '目标节点的 children 更新了')
check(Object.keys(destTree.nodes).length === 3, '目标树节点数正确（' + Object.keys(destTree.nodes).length + '）')

// 粘到顶层
const destTree2 = mkTree('DST2', [
  { id: 'E1', parent: null, children: [], text: '目标根2', done: false, createdAt: 1 },
])
pasteIntoTree(destTree2, bundle, null)
check(destTree2.nodes.NEW1.parent === null, '粘到顶层时 parent 为 null')
check(destTree2.roots.indexOf('NEW1') !== -1, '粘到顶层时进了 roots')

// ---- 22. 老数据自动重建镜像（rebuildMirrors）----
// 场景：第 2 版「另存为」是纯拷贝，节点 id 相同但两边独立。
// 用户升级后应该自动补上 mirror，否则「同步」功能等于没做。

// 22a. 完全相等 → 应该重建
const mkOld = () => ({
  trees: [
    mkTree('MAIN', [
      { id: 'R1', parent: null, children: ['R2'], text: '主根', done: false, createdAt: 1 },
      { id: 'R2', parent: 'R1', children: ['R3'], text: '子', done: false, createdAt: 2 },
      { id: 'R3', parent: 'R2', children: [], text: '孙', done: false, createdAt: 3 },
      { id: 'OTHER', parent: null, children: [], text: '无关', done: false, createdAt: 4 },
    ]),
    // 老的分出去树：拷贝了 R1 那一支，没有 mirror
    mkTree('OLD', [
      { id: 'R2', parent: 'R1', children: ['R3'], text: '子', done: false, createdAt: 2 },
      { id: 'R3', parent: 'R2', children: [], text: '孙', done: false, createdAt: 3 },
      { id: 'R1', parent: null, children: ['R2'], text: '主根', done: false, createdAt: 1 },
    ]),
  ],
})
const d22 = mkOld()
check(rebuildMirrors(d22) === true, '老数据应被重建出镜像')
check(!!d22.trees[1].mirror, '老的拷贝树获得了 mirror 字段')
check(d22.trees[1].mirror && d22.trees[1].mirror.treeId === 'MAIN', 'mirror 指向主树')
check(d22.trees[1].mirror && d22.trees[1].mirror.nodeId === 'R1', 'mirror 的 nodeId 是子树的根')
check(d22.trees[1].parentTreeId === 'MAIN', '同时挂到了主树的分级下面')
// 幂等
check(rebuildMirrors(d22) === false, '重建是幂等的，第二次不动')

// 22b. 原本就无关的树不该被乱连
const d22b = {
  trees: [
    mkTree('A', [{ id: 'a1', parent: null, children: [], text: 'a', done: false, createdAt: 1 }]),
    mkTree('B', [{ id: 'b1', parent: null, children: [], text: 'b', done: false, createdAt: 1 }]),
  ],
}
check(rebuildMirrors(d22b) === false, '不相干的树不应被关联')
check(!d22b.trees[1].mirror, '不相干的树 mirror 仍为空')

// 22c. 源树后来长大了（用户在原树里又加了节点）→ 仍应重建，且同步能补齐
const d22c = mkOld()
d22c.trees[0].nodes.R4 = { id: 'R4', parent: 'R3', children: [], text: '后来加的', done: false, x: 0, y: 0, links: [], createdAt: 5 }
d22c.trees[0].nodes.R3.children.push('R4')
check(rebuildMirrors(d22c) === true, '源树变大后仍应能识别出同源关系')
// 同步后，镜像树应该补上 R4
syncMirrors(d22c, 'MAIN')
check(!!d22c.trees[1].nodes.R4, '同步把源树新增的节点补进了镜像树')
check(d22c.trees[1].nodes.R4.text === '后来加的', '补进来的节点内容正确')
check(d22c.trees[1].nodes.R3.children.indexOf('R4') !== -1, '父子关系也补上了')

// 22d. 已经有 mirror 的树不应被覆盖
const d22d = mkOld()
d22d.trees[1].mirror = { treeId: 'MAIN', nodeId: 'R2' }
const before = JSON.stringify(d22d.trees[1].mirror)
rebuildMirrors(d22d)
check(JSON.stringify(d22d.trees[1].mirror) === before, '已有 mirror 的树不会被改写')

// 22e. 多根树 / 空树不参与
const d22e = {
  trees: [
    mkTree('M', [{ id: 'm1', parent: null, children: [], text: 'm', done: false, createdAt: 1 }]),
    mkTree('E', []),
  ],
}
d22e.trees[1].roots = []
check(rebuildMirrors(d22e) === false, '空树不应被关联')

// ---------------------------------------------------------------- 25. 就近摆放
console.log('\n=== 25. 同步新增节点的就近摆放（需求 6） ===')
{
  // 父节点周围空着 → 新节点应该紧贴父节点下方
  const tree = {
    id: 'T', roots: ['P'], nodes: {
      P: { id: 'P', parent: null, children: [], text: '父', x: 400, y: 300, collapsed: false },
    },
  }
  const fresh = { id: 'N', parent: 'P', children: [], text: '新的', x: undefined, y: undefined }
  const spot = findFreeSpot(tree, fresh, tree.nodes.P, null)
  const dist = Math.hypot(spot.x - 400, spot.y - 300)
  check(dist < 400, '父节点周围空着时，新节点放在附近（距离 ' + Math.round(dist) + 'px）')
  check(spot.y > 300, '优先放在父节点下方（y ' + Math.round(spot.y) + ' > 300）')

  // 父节点下方已被占满 → 应该换个位置，不要和已有节点重叠
  const busy = {
    id: 'T', roots: ['P'], nodes: {
      P: { id: 'P', parent: null, children: [], text: '父', x: 400, y: 300, collapsed: false },
    },
  }
  for (let i = 0; i < 8; i += 1) {
    busy.nodes['B' + i] = {
      id: 'B' + i, parent: 'P', children: [], text: '占位' + i,
      x: 400 + (i % 3 - 1) * 160, y: 380 + Math.floor(i / 3) * 60, collapsed: false,
    }
  }
  const spot2 = findFreeSpot(busy, { id: 'N2', parent: 'P', children: [], text: '新的' }, busy.nodes.P, null)
  const probe = { x: spot2.x, y: spot2.y, w: 120, h: 32 }
  let overlap = 0
  for (const n of Object.values(busy.nodes)) {
    const s = nodeSize(n)
    if (rectsOverlap(probe, { x: n.x, y: n.y, w: s.w, h: s.h }, 0)) overlap += 1
  }
  check(overlap === 0, '周围被占满时也能找到不重叠的位置（重叠 ' + overlap + ' 个）')
  const dist2 = Math.hypot(spot2.x - 400, spot2.y - 300)
  check(dist2 < 900, '而且不会甩出去太远（距离 ' + Math.round(dist2) + 'px）')
}

// ---------------------------------------------------------------- 26. 折叠与坐标不同步
console.log('\n=== 26. 同步不传折叠状态和坐标（需求 6） ===')
{
  const doc = {
    trees: [
      {
        id: 'A',
        roots: ['a1'],
        parentTreeId: null,
        mirror: null,
        nodes: {
          a1: { id: 'a1', parent: null, children: ['a2'], text: 'A根', done: false, collapsed: true, links: [], x: 100, y: 100, createdAt: 1 },
          a2: { id: 'a2', parent: 'a1', children: [], text: 'A子', done: false, collapsed: false, links: [], x: 100, y: 200, createdAt: 1 },
        },
      },
      {
        id: 'B',
        roots: ['a1'],
        parentTreeId: 'A',
        mirror: { treeId: 'A', nodeId: 'a1' },
        nodes: {
          a1: { id: 'a1', parent: null, children: ['a2'], text: 'A根', done: false, collapsed: false, links: [], x: 900, y: 900, createdAt: 1 },
          a2: { id: 'a2', parent: 'a1', children: [], text: 'A子', done: false, collapsed: false, links: [], x: 900, y: 1000, createdAt: 1 },
        },
      },
    ],
  }
  // 在 B（镜像）里把 a1 折叠，并挪动坐标
  doc.trees[1].nodes.a1.collapsed = true
  doc.trees[1].nodes.a1.x = 555
  syncMirrors(doc, 'B')
  check(doc.trees[1].nodes.a1.collapsed === true, '镜像树自己的折叠状态保留')
  check(doc.trees[0].nodes.a1.collapsed === true, '主树的折叠状态不受影响（各自独立）')
  check(doc.trees[0].nodes.a1.x === 100, '★坐标不同步：主树 a1.x 仍是 100（实得 ' + doc.trees[0].nodes.a1.x + '）')
  check(doc.trees[1].nodes.a1.x === 555, '镜像树自己的坐标保留（实得 ' + doc.trees[1].nodes.a1.x + '）')
}

// ---------------------------------------------------------------- 27. 孤节点同步规则
console.log('\n=== 27. 孤节点的同步规则（需求 2） ===')
{
  // 主树里的孤节点：不该同步到子树
  const doc = {
    trees: [
      {
        id: 'MAIN', roots: ['g1', 'orphan1'], parentTreeId: null, mirror: null,
        nodes: {
          g1: { id: 'g1', parent: null, children: ['g2'], text: '根', done: false, collapsed: false, links: [], x: 100, y: 100, createdAt: 1 },
          g2: { id: 'g2', parent: 'g1', children: [], text: '子', done: false, collapsed: false, links: [], x: 100, y: 200, createdAt: 1 },
          orphan1: { id: 'orphan1', parent: null, children: [], text: '主树的孤节点', done: false, collapsed: false, links: [], x: 500, y: 500, createdAt: 1 },
        },
      },
      {
        id: 'SUB', roots: ['g2'], parentTreeId: 'MAIN',
        mirror: { treeId: 'MAIN', nodeId: 'g2' },
        nodes: {
          g2: { id: 'g2', parent: null, children: [], text: '子', done: false, collapsed: false, links: [], x: 60, y: 60, createdAt: 1 },
        },
      },
    ],
  }
  check(isOrphanNode(doc.trees[0], doc.trees[0].nodes.orphan1) === true, '主树的孤节点被识别为孤节点')
  check(isOrphanNode(doc.trees[0], doc.trees[0].nodes.g1) === false, '有子节点的根不算孤节点')

  syncMirrors(doc, 'MAIN')
  check(!doc.trees[1].nodes.orphan1, '★主树里的孤节点没有同步到子树（符合要求）')

  // 子树里的孤节点：应该同步到主树，摆在镜像根附近
  const orphan = {
    id: 'orphan2', parent: null, children: [], text: '子树的孤节点',
    done: false, collapsed: false, links: [], x: 700, y: 700, createdAt: 2,
  }
  doc.trees[1].nodes.orphan2 = orphan
  doc.trees[1].roots.push('orphan2')
  check(isOrphanNode(doc.trees[1], orphan) === true, '子树的孤节点被识别')
  syncMirrors(doc, 'SUB')
  check(!!doc.trees[0].nodes.orphan2, '★子树里的孤节点同步到了主树（符合要求）')
  if (doc.trees[0].nodes.orphan2) {
    const n = doc.trees[0].nodes.orphan2
    const root = doc.trees[0].nodes.g2 // 镜像根在主树里对应的节点
    const dist = Math.hypot(n.x - root.x, n.y - root.y)
    check(dist < 400, '同步到主树的孤节点摆在镜像根附近（距离 ' + Math.round(dist) + 'px）')
    check(n.parent === null, '同步过来的孤节点仍然没有父节点')
  }
}

// ---------------------------------------------------------------- 28. roots 数据修补
console.log('\n=== 28. 老的 roots 不一致自动修补 ===')
{
  // 真实用户数据里出现过：parent=null 但没进 roots 的节点。
  // 这种节点既不是根也不是孤节点，同步时会漏掉。
  const tree = {
    id: 'T',
    roots: ['a'],
    nodes: {
      a: { id: 'a', parent: null, children: [], text: '正常根', done: false, createdAt: 1 },
      b: { id: 'b', parent: null, children: [], text: '漏掉的根', done: false, createdAt: 1 },
      c: { id: 'c', parent: 'ghost', children: [], text: '父不在了', done: false, createdAt: 1 },
    },
  }
  tree.roots.push('deleted-id') // 残留的已删除 id
  check(isOrphanNode(tree, tree.nodes.b) === true, 'parent=null 且无子就算孤节点（不看是否在 roots 里）')
  const fixed = repairRoots(tree)
  check(fixed === true, 'repairRoots 报告有修补')
  check(tree.roots.indexOf('a') !== -1, '正常根保留')
  check(tree.roots.indexOf('b') !== -1, '漏掉的根被补进 roots')
  check(tree.roots.indexOf('c') !== -1, '父节点不存在的节点被当成根')
  check(tree.nodes.c.parent === null, '父节点不存在的节点 parent 被清空')
  check(tree.roots.indexOf('deleted-id') === -1, '残留的已删除 id 被清理')
  check(repairRoots(tree) === false, '再跑一次报告无改动（幂等）')
}

// ---------------------------------------------------------------- 29. 孤节点内容持续同步
console.log('\n=== 29. 子树孤节点同步到主树：内容要持续更新（用户报的 bug） ===')
{
  function mkPair() {
    return {
      trees: [
        {
          id: 'MAIN', name: '主树', roots: ['root'], parentTreeId: null, mirror: null,
          nodes: {
            root: { id: 'root', parent: null, children: ['sub'], text: '根', done: false, collapsed: false, links: [], x: 400, y: 100, createdAt: 1 },
            sub: { id: 'sub', parent: 'root', children: [], text: '子树合并', done: false, collapsed: false, links: [], x: 400, y: 200, createdAt: 1 },
          },
        },
        {
          id: 'MIR', name: '工作树插件', roots: ['sub'], parentTreeId: 'MAIN',
          mirror: { treeId: 'MAIN', nodeId: 'sub' },
          nodes: {
            sub: { id: 'sub', parent: null, children: [], text: '子树合并', done: false, collapsed: false, links: [], x: 60, y: 60, createdAt: 1 },
          },
        },
      ],
    }
  }

  // 步骤 1：在子树里新建一个**空**孤节点，同步
  const doc = mkPair()
  doc.trees[1].nodes.o1 = {
    id: 'o1', parent: null, children: [], text: '', done: false, collapsed: false,
    links: [], x: 60, y: 200, createdAt: 2,
  }
  doc.trees[1].roots.push('o1')
  syncMirrors(doc, 'MIR')
  check(!!doc.trees[0].nodes.o1, '空孤节点同步到主树了')
  check(doc.trees[0].nodes.o1.text === '', '主树那边一开始也是空的')

  // ★ 步骤 2：在子树里输入文字，再同步 —— 内容必须传过去
  doc.trees[1].nodes.o1.text = '测试'
  syncMirrors(doc, 'MIR')
  check(doc.trees[0].nodes.o1.text === '测试',
    '★孤节点内容能持续同步（实得 ' + JSON.stringify(doc.trees[0].nodes.o1.text) + '，之前这里一直是空）')

  // ★ 步骤 3：摆放位置要在主树的镜像根附近，不能偏几百像素
  const placed = doc.trees[0].nodes.o1
  const anchor = doc.trees[0].nodes.sub
  const dist = Math.hypot(placed.x - anchor.x, placed.y - anchor.y)
  check(dist < 200,
    '★孤节点摆在主树镜像根附近（距离 ' + Math.round(dist) + 'px，之前错用镜像树坐标会偏到 350+）')

  // 步骤 4：改文字第三次，仍然要同步（持续配对，不是只同步一次）
  doc.trees[1].nodes.o1.text = '再改一次'
  syncMirrors(doc, 'MIR')
  check(doc.trees[0].nodes.o1.text === '再改一次', '第三次修改也同步过去了')

  // 步骤 5：主树里用户自己挪过位置，同步不该覆盖它
  doc.trees[0].nodes.o1.x = 1111
  doc.trees[0].nodes.o1.y = 2222
  doc.trees[1].nodes.o1.text = '第四次'
  syncMirrors(doc, 'MIR')
  check(doc.trees[0].nodes.o1.x === 1111 && doc.trees[0].nodes.o1.y === 2222,
    '主树里自己的摆放不被同步覆盖（坐标不同步）')
}

// ---------------------------------------------------------------- 30. 断开 ≠ 删除
console.log('\n=== 30. 「断开连线」和「删除节点」要区分开（用户报的 bug） ===')
{
  function mkLinked() {
    // 主树：root -> sub(镜像根) -> child(测试)
    // 镜像树：sub 是根，child 是它的子节点
    return {
      trees: [
        {
          id: 'MAIN', name: '主树', roots: ['root'], parentTreeId: null, mirror: null,
          nodes: {
            root: { id: 'root', parent: null, children: ['sub'], text: '根', done: false, collapsed: false, links: [], x: 400, y: 100, createdAt: 1 },
            sub: { id: 'sub', parent: 'root', children: ['child'], text: '子树合并', done: false, collapsed: false, links: [], x: 400, y: 200, createdAt: 1 },
            child: { id: 'child', parent: 'sub', children: [], text: '测试', done: false, collapsed: false, links: [], x: 400, y: 250, createdAt: 2 },
          },
        },
        {
          id: 'MIR', name: '工作树插件', roots: ['sub'], parentTreeId: 'MAIN',
          mirror: { treeId: 'MAIN', nodeId: 'sub' },
          nodes: {
            sub: { id: 'sub', parent: null, children: ['child'], text: '子树合并', done: false, collapsed: false, links: [], x: 60, y: 60, createdAt: 1 },
            child: { id: 'child', parent: 'sub', children: [], text: '测试', done: false, collapsed: false, links: [], x: 60, y: 140, createdAt: 2 },
          },
        },
      ],
    }
  }

  // 情况 A：主树里「断开连线」—— 节点对象还在，只是不作为子树的孩子
  const docA = mkLinked()
  const subA = docA.trees[0].nodes.sub
  subA.children = []
  docA.trees[0].nodes.child.parent = null
  docA.trees[0].roots.push('child')
  syncMirrors(docA, 'MAIN')
  check(!!docA.trees[1].nodes.child,
    '★主树里断开连线后，镜像树里的节点还在（之前被当成「多余」删掉了）')
  if (docA.trees[1].nodes.child) {
    check(docA.trees[1].nodes.child.parent === null, '断开后它变成独立节点（parent 为空）')
    check(docA.trees[1].nodes.child.text === '测试', '内容没丢')
    check(docA.trees[1].roots.indexOf('child') !== -1, '被补进了 roots，所以还能看见')
  }

  // 情况 B：主树里「删除节点」—— 节点对象彻底没了
  const docB = mkLinked()
  const subB = docB.trees[0].nodes.sub
  subB.children = []
  delete docB.trees[0].nodes.child
  syncMirrors(docB, 'MAIN')
  check(!docB.trees[1].nodes.child,
    '主树里真正删除节点时，镜像树里的也跟着删掉了')
}

// ---------------------------------------------------------------- 31. 父节点变了要重摆
console.log('\n=== 31. 父节点变化后同步位置要跟着走（用户报的 bug） ===')
{
  // 真实场景：主项目 65 节点，其中「工作树插件」是镜像根(274,163)，
  // 「摆放位置不要同步」在 (797,531)。
  // 「子树孤节点3」作为孤节点同步过来时摆在镜像根附近 (149,198)，
  // 后来连到「摆放位置不要同步」下 —— 但它一直停在老位置，离父节点 728px。
  function mkDoc() {
    return {
      trees: [
        {
          id: 'MAIN', roots: ['root'], parentTreeId: null, mirror: null,
          nodes: {
            root: { id: 'root', parent: null, children: ['sub'], text: '2026-12-5', done: false, collapsed: false, links: [], x: 328, y: 0, createdAt: 1 },
            sub: { id: 'sub', parent: 'root', children: ['pnode'], text: '工作树插件', done: false, collapsed: false, links: [], x: 274, y: 163, createdAt: 1 },
            pnode: { id: 'pnode', parent: 'sub', children: [], text: '摆放位置不要同步', done: false, collapsed: false, links: [], x: 797, y: 531, createdAt: 1 },
          },
        },
        {
          id: 'MIR', roots: ['sub'], parentTreeId: 'MAIN',
          mirror: { treeId: 'MAIN', nodeId: 'sub' },
          nodes: {
            sub: { id: 'sub', parent: null, children: ['pnode'], text: '工作树插件', done: false, collapsed: false, links: [], x: 301, y: -5, createdAt: 1 },
            pnode: { id: 'pnode', parent: 'sub', children: [], text: '摆放位置不要同步', done: false, collapsed: false, links: [], x: 798, y: 341, createdAt: 1 },
          },
        },
      ],
    }
  }
  const dist = (a, b) => Math.round(Math.hypot(a.x - b.x, a.y - b.y))

  // 场景 A：新建孤节点 → 摆镜像根附近
  const docA = mkDoc()
  docA.trees[1].nodes.orph1 = { id: 'orph1', parent: null, children: [], text: '子树孤节点2', done: false, collapsed: false, links: [], x: 763, y: 127, createdAt: 2 }
  docA.trees[1].roots.push('orph1')
  syncMirrors(docA, 'MIR')
  const orphanPlaced = docA.trees[0].nodes.orph1
  check(!!orphanPlaced, '孤节点同步到了主树')
  check(dist(orphanPlaced, docA.trees[0].nodes.sub) < 200,
    '孤节点摆在镜像根附近（距离 ' + dist(orphanPlaced, docA.trees[0].nodes.sub) + 'px）')

  // 场景 B：孤节点第一次连上父节点 → 改到父节点附近
  const docB = mkDoc()
  docB.trees[1].nodes.orph3 = { id: 'orph3', parent: null, children: [], text: '子树孤节点3', done: false, collapsed: false, links: [], x: 799, y: 454, createdAt: 2 }
  docB.trees[1].roots.push('orph3')
  syncMirrors(docB, 'MIR')
  const beforeB = docB.trees[0].nodes.orph3
  const distBefore = dist(beforeB, docB.trees[0].nodes.sub)
  // 连到 pnode 下
  const mirB = docB.trees[1]
  mirB.nodes.orph3.parent = 'pnode'
  mirB.nodes.pnode.children.push('orph3')
  mirB.roots = mirB.roots.filter((r) => r !== 'orph3')
  syncMirrors(docB, 'MIR')
  const afterB = docB.trees[0].nodes.orph3
  const distAfter = dist(afterB, docB.trees[0].nodes.pnode)
  check(afterB.parent === 'pnode', '父子关系同步过去了')
  check(distAfter < 200,
    '★第一次连上父节点后，位置改到父节点附近（从 ' + distBefore + 'px 变成 ' + distAfter + 'px）')

  // 场景 C：换父节点（b 从 a 改挂到 c）→ 改到新父附近
  const docC = mkDoc()
  const mirC = docC.trees[1]
  mirC.nodes.na = { id: 'na', parent: 'pnode', children: ['nb'], text: 'a', done: false, collapsed: false, links: [], x: 149, y: 397, createdAt: 2 }
  mirC.nodes.nb = { id: 'nb', parent: 'na', children: [], text: 'b', done: false, collapsed: false, links: [], x: 142, y: 472, createdAt: 2 }
  mirC.nodes.nc = { id: 'nc', parent: 'pnode', children: [], text: 'c', done: false, collapsed: false, links: [], x: 317, y: 383, createdAt: 2 }
  mirC.nodes.pnode.children = ['na', 'nc']
  syncMirrors(docC, 'MIR')
  const bUnderA = docC.trees[0].nodes.nb
  const distUnderA = dist(bUnderA, docC.trees[0].nodes.na)
  // 改挂到 c
  mirC.nodes.nb.parent = 'nc'
  mirC.nodes.na.children = []
  mirC.nodes.nc.children = ['nb']
  syncMirrors(docC, 'MIR')
  const bUnderC = docC.trees[0].nodes.nb
  const distUnderC = dist(bUnderC, docC.trees[0].nodes.nc)
  check(bUnderC.parent === 'nc', '换父节点同步过去了')
  check(distUnderC < 200,
    '★换父节点后，位置改到新父节点附近（挂 a 时 ' + distUnderA + 'px，挂 c 后 ' + distUnderC + 'px）')

  // 场景 D：只改文字、不动父节点 → 位置必须保持不动
  const docD = mkDoc()
  const mirD = docD.trees[1]
  mirD.nodes.nk = { id: 'nk', parent: 'pnode', children: [], text: '原文字', done: false, collapsed: false, links: [], x: 798, y: 450, createdAt: 2 }
  mirD.nodes.pnode.children = ['nk']
  syncMirrors(docD, 'MIR')
  const placedD = docD.trees[0].nodes.nk
  const posBefore = { x: placedD.x, y: placedD.y }
  mirD.nodes.nk.text = '改了文字'
  syncMirrors(docD, 'MIR')
  const posAfter = docD.trees[0].nodes.nk
  check(posAfter.text === '改了文字', '文字同步成功')
  check(posAfter.x === posBefore.x && posAfter.y === posBefore.y,
    '★只改文字时位置不动（不能每次编辑都让节点乱跳）')
}

console.log('bounds', b)
console.log('')
console.log(fail === 0 ? 'ALL CHECKS PASSED' : fail + ' CHECK(S) FAILED')
process.exit(fail === 0 ? 0 : 1)
