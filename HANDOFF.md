# AI HANDOFF — dsh-work-tree

> **本文件写给下一个接手的 AI，不是给人读的。**
> 读它就够开工，不必回翻对话历史。最后更新：2026-12-05 19:45（第 2 轮需求结束时）

---

## 0. 30 秒速览

一个 **DeepSeek Harness (DSH) 客户端插件**，给用户提供一张**手工维护的节点画布**，用来记住"我正在做什么、接下来做什么"，避免分心后忘记主线。

- 包名 `dsh-work-tree`，**一个只做 JSON 读写的 Host 插件 + 一个纯 React Client 插件**，无构建步骤
- 装在 `desktop` profile，`link:` 方式指向工作区目录
- 数据落在 `~/.dsh/worktree/worktree.json`
- 用户是中文母语者，**所有 UI 文案、注释、文档一律中文**
- **当前测试状态：`node tools/harness/test.cjs` → 52/52 全过，0 运行期错误**

---

## 1. 绝对约束（违反会让用户炸毛）

| # | 约束 | 原因 |
|---|---|---|
| 1 | **禁止用 PowerShell 的 `-replace` / `Set-Content` 批量改源文件** | 曾把 UTF-8 中文写成乱码，整个 client.js 报废，只能整体重写 |
| 2 | **单击 = 切换完成状态**，不是选中 | 用户明确纠正过一次 |
| 3 | **不要加截止日期 / 优先级 / 标签 / 日历 / 看板** | 用户明确拒绝，说会变成任务管理器 |
| 4 | **不要做自动记录、不要注册模型工具、不要读会话内容** | 定位就是纯手动。关联对话只存 id，不读对话正文 |
| 5 | **改完必须跑 `tools/harness/test.cjs` + `tools/layout-test.cjs`**，全绿才算完 | 用户明确讨厌反复试错 |
| 6 | **不要用 `createPortal` 渲染菜单** | React 事件委托绑在 root 容器，移出去后点击收不到 |
| 7 | **不要给折叠/关联加新字段名而不改 `validateDoc`** | Host 会整份拒绝写入，前端表现为"保存失败" |
| 8 | **不要加自动折行**（`pre-wrap` / `overflow-wrap` / `word-break`） | 用户说「我显然可以手动换行，自动换行重复了」 |
| 9 | **每次改动必须走 git 提交**，一个需求一个 commit | 用户要求有版本历史，防止改坏后找不到备份 |

---

## 2. 文件地图

```
C:\MyData\Develop\AI_prj\DSH\工作树插件\
├── PLAN.md                      # 初版设计（已过时，仅存档）
├── HANDOFF.md                   # ← 本文件
├── CHANGELOG.md                 # 需求 → 改动 的完整流水账
├── work-tree/                   # ← 插件包本身（被 link 进 profile）
│   ├── package.json             # 名称/版本/exports/dsh 声明（★ 含 client.inject）
│   ├── cordis.patch.yml         # 插入 Loader 行
│   ├── index.js                 # Host 半：webServer 路由 + 原子写 + 结构校验
│   ├── client.js                # ★ Client 半：全部 UI（约 2280 行）
│   ├── icon.svg
│   ├── locale/{zh,en}.json      # 插件列表里的标题/描述
│   └── docs/DETAIL.md           # 给用户看的说明
└── tools/
    ├── layout-test.cjs          # 纯 Node：坐标/包围盒 单元测试
    ├── asar-*.cjs               # 读 app.asar 的只读探针（排查 DSH API 用）
    └── harness/                 # ★ 浏览器自动化测试台
        ├── index.html           # 假 ctx（含 sessions/uiWorkspace/workspaces）+ 内存 fetch
        ├── test.cjs             # 交互回归（52 项断言，13 组）
        └── debug-click.cjs      # 单击行为细查
```

---

## 3. 架构

### 3.1 两半

**Host (`index.js`)** — 唯一职责是安全存盘
- `ctx.inject(['webServer'])` → `webServer.register({kind:'prefix', path:'/dsh-work-tree', handler})`
- **只有一个端点**：`GET/POST /dsh-work-tree/state`
- 写入：`mkdirSync` → 备份 `.bak` → 写 `.tmp` → `renameSync`（原子）
- 校验：`validateDoc()` 检查 schemaVersion / 树结构 / 父子一致 / **每节点只有一个父** / **根不能同时是子** / links 形状 / x,y 数值 / parentTreeId / mirror / 规模上限；不合法整份拒绝
- 损坏恢复：坏文件挪成 `.corrupt-<时间戳>`，以空文档继续
- 并发：`rev` 版本号，不匹配返回 409
- **不做的事情**：不注册模型工具，不读会话，不提供任何导航端点（导航在 client 侧做）

**Client (`client.js`)** — 全部 UI
- 入口三段注册，全部经 `ctx.slots.inject`（**必须**，直接 `register` 会因插槽未声明而失败）：
  1. `sidebarRightTabs.register()` → 右栏页签类型，`kind: 'worktree'`
  2. `sidebar.right.pane.tab` → 面板正文
  3. `conversation.session.header.actions` → 会话头部按钮
- 单文件、无 JSX，用 `h()` 手写。改完 `node --check` 即可，无需构建

### 3.1.1 ★★ 全局单例 STORE（最容易踩的架构坑）

**右侧栏面板是 per-session 的** —— 每个对话各挂一个 `WorkTreeBody` 组件实例。

如果让每个实例自己 `fetch` + 自己存 `rev` + 自己保存，就会出现：

```
对话 A 打开面板 → 载入 doc，rev=5
对话 B 打开面板 → 也是 rev=5
B 改了一下  → POST rev=5 → 服务器 rev=6
A 再改      → POST rev=5 → 409 → 「另一处改过，本次没保存」
```

用户从头到尾只想要**一份**工作树，所以：

**模块级 `STORE` 持有全部共享状态：**

```js
const STORE = {
  doc, rev, phase, error, conflict, saving,
  undo: [],        // 撤销栈
  clip: null,      // 跨树剪贴板
  expanded: false, // 全屏
  listeners: new Set(), saveTimer, loading, refCount,
}
```

- `setStore(patch)` → 改值 + `emitStore()` 通知所有实例
- 组件里 `subscribeStore(() => forceRender(n => n + 1))`，只订阅不持有
- `storeCommit` / `storeUndo` / `storeLoad` / `storePersist` / `storeScheduleSave`
  全部是**模块级函数**，不依赖任何组件实例

**每个对话仍然独立保留**（这些是纯 UI，共享反而怪）：
`sel` 选中、`editing` 编辑中、`renaming`、`view`（缩放平移）、`panning`、
`drag`、`menu`、`hoverEdge`、`linking`。

**改这里的铁律**：任何「要落盘的」状态都必须放 STORE；
任何「只是看着不一样」的状态才留在组件里。

### 3.2 数据模型

```jsonc
{
  "rev": 415,
  "doc": {
    "schemaVersion": 1,
    "activeTreeId": "t...",
    "trees": [{
      "id": "t...", "name": "我的项目",
      "roots": ["n1"],
      "nodes": {
        "n1": {
          "id": "n1", "parent": null, "children": ["n2"],
          "text": "改简历\n分三版：技术/产品/管理",   // ★ 可含 \n，多行
          "done": false, "collapsed": false,        // ★ collapsed = 折叠子树
          "x": 200, "y": 60,                        // 节点中心坐标
          "links": [                                // ★ 关联的对话
            { "id": "session-uuid", "title": "工作树插件开发",
              "workspace": "C:\\...\\工作树插件", "workspaceName": "工作树插件",
              "updatedAt": 1796... }
          ],
          "createdAt": 1796...
        }
      },
      "focusId": "n1", "stack": [], "updatedAt": 1796...,

      // ★ 可选：分级 —— 这棵树挂在哪棵树下面（下拉框里的缩进层级）
      "parentTreeId": "t...",

      // ★ 可选：镜像 —— 这棵树与源树的某节点双向同步
      "mirror": { "treeId": "t...", "nodeId": "n1" }
    }]
  }
}
```

- `x/y` 是**节点中心**像素坐标，用户自由摆放
- `text` 允许 `\n`；宽度按最长行算（有上限），高度按行数算
- `links` 是可选数组；只有 `id` 是强制的，其余是显示用的快照
- `parentTreeId` / `mirror` 都是可选的，老数据没有也照常工作
- 老数据无坐标时，`ensurePositions()` 用 `tidyPositions()` 兜一次初始布局
- `stack` 是历史遗留字段（早期 push/pop 模型），**现在无人使用，可留可删**

### 3.3 镜像同步（★ 最需要理解的设计）

「另存为新工作树」不是拷贝完就分家，而是建立**镜像**：

```jsonc
mirrorTree.mirror = { treeId: 源树, nodeId: 源里的根节点 }
```

**不变式**：镜像树的节点集合 === 源树中以 `nodeId` 为根的子树，**节点 id 相同**，镜像树那个根节点的 `parent` 为 `null`。

因为 id 相同，同步只需要「把改动的一侧推给另一侧」：
- 源树改了 → `pourSubtreeInto(source, rootId, mirror, null)` + `mirror.roots = [rootId]`
- 镜像树改了 → `pourSubtreeInto(mirror, rootId, source, 源里的 parent)`

**坐标不在同步范围内**，刻意保留每棵树各自的摆放自由。

**例外处理**：
- 源树里的根节点被删 → 镜像解除（`mirror = null`），数据留着变成独立树
- 同步是**派生的**，不进撤销栈（撤销一次整体回退）

`commit()` 每次都会跑 `syncMirrors(next, changedTreeId)`，`changedTreeId` 取 `options.treeId || next.activeTreeId`。

#### 老数据自动重建镜像（`rebuildMirrors`）

**这个必须留着，否则老用户的功能等于没做。**

第 2 版的「另存为」是纯拷贝，只记 `origin`，不建同步。第 3 版上线后，
那些早就分出去的树没有 `mirror` 字段 → 永远不同步。

`load()` 时会跑一次 `rebuildMirrors(doc)`，启发式补上：
1. 只处理没有 mirror、非空、单根、根是真空根的树
2. 在别的树里找同 id 节点，它的子树必须**包含**本树全部节点
   （**不要求相等** —— 用户可能在原树里后来又加了节点）
3. 本树节点数 / 对方子树节点数 >= 0.5，避免 1 节点树误配到大树深层
4. 多个候选选「对方子树最小」的

节点 id 是随机串，两棵不相干的树撞上同一根 id 且子树覆盖的概率可忽略 ⇒ 安全。
已有 mirror 的树不会被改写。

**实测用户真实数据**：主项目 40 节点里 `n5zkd95ej1` 子树 17 个，
「工作树插件」只有 10 个且全在那 17 个里 → 自动识别成功，
同步时把缺的 7 个补齐。

### 3.4 关键实现点

| 机制 | 位置 | 说明 |
|---|---|---|
| `commit(mutator, options)` | client | **所有改动的唯一入口**：clone → mutate → **镜像同步** → 记撤销 → 排 350ms 防抖保存 |
| 撤销栈 | `STORE.undo` | 存 `{doc, label}`，保留 60 步，`Ctrl+Z`，**document 级监听** |
| 坐标拖动 | `dragRef` + window mousemove/mouseup | 拖整个子树（`collectSubtree`） |
| 画布平移 | `panRef` + `panning` state | 空白处按住拖 |
| 缩放 | canvas 上 **non-passive** wheel 监听 | 必须以光标为中心 |
| 右键菜单 | `menu` state + 原生 `document` click 捕获 | 见 §4.3 |
| **折叠** | `hiddenSet(tree)` | 任一祖先 `collapsed` ⇒ 该节点不渲染，也不参与 `boundsOf` |
| **子树高亮** | `selectedSubtree` memo | 选中节点的全部后代加 `.sub` 类（浅蓝底） |
| **另存+镜像** | `extractSubtree(rootId)` | 深拷子树 → 建 mirror + parentTreeId |
| **从主树分离** | `detachSubtree(id)` | parent 置 null + 加进 roots；**不删任何节点** |
| **断开单条连线** | `cutEdge(parentId, childId)` | 只断这一条边，子节点变根 |
| **改父节点** | `reparent(nodeId, newParentId)` | 先摘旧父，再挂新父；**拒绝成环** |
| **新建孤节点** | `createOrphanNode(wx, wy)` | 画布右键触发；无父无子，显示红色 |
| **孤节点判定** | `isOrphanNode(tree, node)` | 无父 && 无子 && 在 roots 里 |
| **就近摆放** | `findFreeSpot(tree, newNode, parentNode, excludeIds)` | 见 §3.4.2 |
| **新建树的父级** | `findTreeParentForNode(doc, treeId, nodeId)` | 见 §3.4.3 |
| **层级深度** | `treeDepth(doc, treeId)` / `MAX_TREE_DEPTH = 8` | 超限拒绝并提示 |
| **整树合并** | `mergeTreeInto(treeId)` | 复制源树全部节点进当前树（换新 id），源树归入分级 |
| **跨树复制/粘贴** | `copySubtree` / `pasteSubtree` | 内存剪贴板；粘贴时全部换新 id |
| **工作树分级** | `flattenTrees` / `descendantTreeIds` | 下拉框缩进显示，防成环 |
| **关联对话读取** | `readSessionRows()` | `ctx.get('sessions').list.getSnapshot()` → 过滤 → 排序 |
| **关联对话跳转** | `openSession(id)` | `ctx.get('uiWorkspace').openSession(id)`，同步，需 try/catch |
| **自绘 tooltip** | `installTipDelegation()` | 全局委托，`data-tip` 属性，见 §4.13 |
| 尺寸计算 | `nodeSize(node)` | 返回 `{w,h,rows}`，宽度按最长行，高度按行数 |

### 3.4.1 连线断开 / 改父节点的交互设计

**连线断开**（用户担心误操作，所以做了三层保护）：
1. 透明的 44×44 `.wt-edge-hit` 热区盖在每条连线中点，鼠标靠近才触发
2. `×` 按钮默认 `opacity:0` + **`pointer-events:none`**（点了也没反应，只是看不见）
3. 只有热区被 hover 时才加 `.show` 类，这时 `pointer-events:auto` 才能点

所以「想拖动节点却点到 ×」这种情况在结构上不可能发生 —— 按钮在没 hover 时根本不接收事件。

**改父节点**：节点上方 `^` 按钮 → 进入 `linking` 模式 →
所有节点加虚线轮廓、光标变十字 → 点任意节点即挂到其下 → 自动退出。
Esc 取消。`reparent()` 内部用 `collectSubtree` 检查是否挂到自己的子孙下，是则拒绝。

状态：`linking = { nodeId }` 或 `null`；`.wt-root.wt-linking` 控制视觉提示。

### 3.4.2 ★ 同步新增节点的就近摆放（`findFreeSpot`）

用户的原话：
> 同步之后它的位置应该放在离这个新节点父节点位置较近的地方，而不是大长线，
> 我得缩小看半天才找到新节点在哪。优先考虑不遮挡其他节点的位置再考虑距离。
> 如果没位置放下，那么需要考虑一种算法，最小微调其他节点以放下这个新节点。

三阶段算法（思路参考 React Flow / Graphviz 的增量布局）：

1. **11 个候选位**：以父节点为中心，正下方优先，然后左下/右下/左/右/更下/上/远处
2. **6 圈环形扩散**：候选都撞了就以椭圆向外一圈圈找（每圈 `8+ring*4` 个采样点）
3. **最小位移推开**：实在放不下，选重叠面积最小的位置，然后把挡路的节点沿
   「需要位移最小的那个轴」推开刚好够分开的距离（不整体重排，只微调）

碰撞检测用矩形相交 + `PLACE_PAD = 14` 间隙。
**已有坐标的老节点绝不动**（`pourSubtreeInto` 里只有 `_newPos` 的节点才会被摆）。

### 3.4.3 ★ 新建子树该挂到哪棵树下（`findTreeParentForNode`）

用户的原话：
> 即使我从测试树里选择「阿斯加德哈萨克」节点创建为新的工作树，
> 它在所有工作树目录里应该是安师大的子目录而不是测试树的子目录。

容易写错的地方：**不能用"祖先链含自己"**。
给「自己」建树时它自己还不算"已归属别处"，应该挂当前树。
只有给「**已经被分出去的那块内容里的节点**」建树时，才挂到那块内容所属的树。

```
在 r1(测试树) 里：
  q1 → q2(安师大的) → q5(阿斯加德哈萨克)
  已有镜像树 mk，mirror = { treeId: r1, nodeId: q2 }
```

| 从哪棵树选哪个节点 | 期望父级 | 为什么 |
|---|---|---|
| r1 选 q1 | r1 | 根节点，祖先链为空 |
| r1 选 **q2** | r1 | q2 是那个镜像的根，它本身还没"归属别处" |
| r1 选 **q5** | **mk** | q5 的严格祖先含 q2，而 q2 已经分出去了 |
| mk 选 q5 | mk | 当前树自己就是归属地 |

多个候选时选 `treeDepth` 最大的（最具体、最贴近的那棵）。

### 3.5 节点尺寸与换行（重要）

节点**不用 CSS 自动撑高**，而是 JS 预估尺寸后写死 `width/height`，因为：
- 连线是 SVG，必须知道节点边界才能算连接点
- `boundsOf`/铺满/自动排版都依赖确定的尺寸

**★ 不做自动折行**（用户明确要求：换行完全手动）。
- 一行就是一行，只认 `\n`。CSS 是 `white-space:pre`
- **绝不能加** `overflow-wrap:anywhere` / `word-break:break-word` / `white-space:pre-wrap` —— 用户说重复了
- 宽度 = 最长那一行的估算宽度，超过 `MAX_W` 夹住并**裁掉尾部**（悬停 title 可看全）
- 高度 = 显式行数 × `LINE_H`
- `MAX_W = 320`（比自动折行时代宽，因为不折行时窄上限会裁掉太多字）

字宽估算链：`charW()`（CJK 全角 = 字号，其余 = 0.56×字号）→ `textWidth()` → `nodeSize()`。
`MAX_ROWS = 8`，超过就裁掉（`overflow:hidden`）。

**如果改了字体/字号，必须同步改 `FONT` / `LINE_H` / `PAD_X` / `PAD_Y`，否则文字会溢出或留白。**

---

## 4. 血泪踩坑记录（务必读，别再踩）

### 4.1 插槽注册必须走 `inject`
直接 `ctx.slots.register({name:'sidebar.panellist'})` 会在插槽声明前执行 → 抛错 → **整个客户端插件静默失效**（页面上什么都不出现，控制台无红字）。

```js
ctx.slots.inject('sidebar.right.pane.tab', () =>
  ctx.slots.register({ name: 'sidebar.right.pane.tab', key: PKG_ID }, WorkTreeBody))
```

### 4.2 删除失效的真凶：`collectSubtree` 少传参数
```js
// 错误：out 是 undefined，第一行 out.push 就崩
for (const gone of collectSubtree(t, id)) delete t.nodes[gone]
// 正确：
for (const gone of collectSubtree(t, id, [])) delete t.nodes[gone]
```
**教训：菜单不弹 ≠ 事件问题。先看堆栈。** 这个问题被误判成事件绑定的锅，白改了 3 轮。

### 4.3 菜单的三次错误尝试（都失败）
1. `onClick` + window mousedown 关闭 → 原生监听先于合成事件，菜单先被卸载，click 落空
2. `createPortal` 到 body → React 事件委托绑在 root 容器，移出后 click 收不到
3. `onMouseDown` 直接触发 → 方向对，但当时真凶是 4.2

**当前有效方案**：菜单项只写 `data-act` / `data-session` / `data-open` / `data-unlink`，由 `document.addEventListener('click', fn, true)` 捕获阶段派发。**不要改回去。**

### 4.4 ★ 菜单背景透明的真凶：CSS 变量作用域
菜单是 `.wt-root` 的**兄弟节点**（必须在 DOM 顶层才能盖住画布），但主题变量原来只声明在 `.wt-root` 上 ⇒ `.wt-menu` 里所有 `var(--wt-panel)` 全部失效 ⇒ 背景色变成透明。

**修复方式**：变量声明改成 `.wt-root,.wt-menu{ --wt-*: ... }`，两边各声明一份。

**这是本轮唯一一个"看起来是设计问题、其实是 bug"的坑。以后任何渲染在 `.wt-root` 之外的元素都要自己带一份变量。**

### 4.5 右键菜单最后一层关闭判断
```js
const onDown = (e) => {
  if (e.target.closest('.wt-menu')) return   // 点在菜单里不关
  setMenu(null)
}
```

### 4.6 中文编码
PowerShell 的 `Set-Content` / `-replace` 默认不是 UTF-8，会把中文写成乱码。**改因此只用 `edit` / `write` 工具。**

### 4.7 双击进编辑：测试要用 `clickCount: 2`
用 `page.mouse.click(x,y)` 连点两次**不会**被浏览器识别成 dblclick。必须：
```js
await page.mouse.click(x, y, { clickCount: 1 })
await page.mouse.click(x, y, { clickCount: 2 })
```

### 4.8 `bottom:-9px` 的按钮中心在节点底边**上方** 0.5px
`bottom:-9px` + 高 17px ⇒ 中心 = 底边 + (17/2 - 9) = 底边 - 0.5。
测试断言不能写"中心 > 底边"，要写"中心 ≥ 底边 - 2"。这类几何断言先算清楚再写。

### 4.9 ★ Ctrl+Z 不生效的真凶：键盘监听挂在画布 div 上
```js
// 错误：只有画布持焦点才收得到
h('div', { className:'wt-canvas', tabIndex:0, onKeyDown }, ...)
```
用户点过工具栏按钮、输入框、菜单之后焦点就跑了，keydown 根本不到画布，所以 **Ctrl+Z 看起来完全没反应**。

**正确做法**：`document.addEventListener('keydown', fn, false)`，在 `useEffect` 里注册/卸载。
但要排除输入框（`INPUT`/`TEXTAREA`/`contentEditable`），否则会和文字编辑抢键。

### 4.10 ★ 菜单里多个同 act 的行会互相顶掉
```js
// 错误：key 和 data-act 用一个值
menuRow('moveTreeTo', ...)  // 渲染 3 行「归到某树」
```
React 的 `key` 重复时只保留第一行，**后面的行点不到**。
修复：`key` 用 `act + '#' + 自增序号`，`data-act` 保持原值。

### 4.11 ★ `data-tree` 是「切树」的专属属性，别拿去当别的用途
菜单点击派发里，第一个判断就是 `if (item.getAttribute('data-tree'))` → 切树 + `return`。
如果某个菜单行（比如「把树归到 X 下」）也用了 `data-tree` 存目标 id，**会被切树分支截胡**，永远走不到自己的处理逻辑。
修复：换个属性名（用 `data-move-tree`）。

### 4.12 测试里不要重新挂 React root
```js
// 错误
host.innerHTML = ''; root.render(...)
```
组件里注册了 `document` 级监听和 `keepMounted` 订阅，重挂会导致
`NotFoundError: Failed to execute 'removeChild'`，并让后续所有交互静默失效。
**切树要走界面下拉**（`switchTo()` 辅助函数），不要直接改内存 + 重挂。

### 4.13 ★ tooltip 只闪黑框不出字 —— 原生 title 的合成层竞态
原生 `title` 的提示框由浏览器画在窗口最上层，和我们自己的固定定位层
（全屏 `z-index`、菜单 `z-index:10000`）抢合成层，表现为
**先闪一个空的黑色框，要再 hover 一次才出文字**。这是浏览器内部行为，CSS 治不好。

修复：全部改成自绘。用 `data-tip` 属性 + 全局事件委托：

```js
document.addEventListener('mouseover', onOver, true)  // 延迟 380ms 显示
document.addEventListener('mouseout', onOut, true)
document.addEventListener('mousedown', onDown, true)  // 点击立刻隐藏
document.addEventListener('wheel', onScroll, true)
```

**★ 两个必须注意的点**：
1. tooltip 的 div 挂在 `document.body` 上（不能放 `.wt-root` 里，否则被面板的
   `overflow:hidden` 裁掉），所以 **CSS 变量取不到** → 颜色必须写死。
2. 测量尺寸时用 `visibility:hidden` + `display:block`，
   不要用 `display:none → block` 后立刻读 `offsetWidth`（读到的可能是 0，布局未刷新）。

### 4.14 ★ Escape 的处理顺序不能放在 `if (!sel) return` 之后
```js
// 错误：没选中节点时，Esc 直接 return 了，全屏退不出来
if (!sel || !tree) return
...
if (event.key === 'Escape') { if (expanded) setExpanded(false) }
```
Esc 的作用不依赖「有没有选中节点」，必须提到所有 `sel` 相关分支**之前**。

### 4.16 ★ 菜单点击的 `id` 不要从闭包里的 `menu` 读
```js
// 错误：切树 / 重开菜单后 effect 还没重跑，menu 可能还是上一个（projects 下拉），
//       menu.id 是 undefined →「另存为」「删除」静默失效
const id = menu.id
runMenuActionRef.current(act, id)
```
修复：id 从**菜单项自己的 `data-id`** 上读（`menuRow` 统一挂 `data-id`），
闭包值只作为兜底，并加空值报错提示。

### 4.17 ★ 测试的 `mount()` 必须先 unmount 再清空
```js
// 错误：React 内部 DOM 引用错位，之后一堆 NotFoundError: removeChild
host.innerHTML = ''
```
```js
// 正确
if (window.__root__) window.__root__.unmount()
host.innerHTML = ''
```
测试里模拟「第二个对话」挂了额外 root 之后，**用完必须卸载并移除容器**，
否则它会一直订阅全局 store，后面重建主面板时两边抢 DOM。

### 4.18 ★ 全屏功能已删除（别再往回加）
DSH 右侧栏自带「全屏 / 收起侧边栏」两个按钮（面板右上角）。
我们自己的 `⛶` 是重复的，且曾因 `z-index:9999` 盖住宿主导致用户回不去。
第 5 轮已整体删除（按钮、`STORE.expanded`、`.wt-full`、Esc 分支、退出按钮）。

---

## 5. DSH API 事实（已实测，别重新研究）

### 5.1 列会话 / 拿标题 —— Client 侧
```js
const svc = ctx.get('sessions')            // 不需要写在 inject 里
const snap = svc.list.getSnapshot()        // { ids: [], byId: {}, phase, projectionsBySession }
const row = snap.byId[id]
// SessionSummary: { id, title?, displayTitle, cwd?, parentId?, origin?, running, blank, updatedAt }
const off = svc.list.subscribe(fn)         // 有变化回调；返回取消函数
await svc.refresh()                        // 主动拉一次
```
**过滤规则（照抄侧栏）**：丢掉 `row.blank`、`row.origin === 'subagent'`、在 `workspaces.list.getSnapshot().archivedSessionIds` 里的。
**排序**：`byId[].updatedAt` 倒序（Host 给的是 createdAt 倒序，不是你要的）。

### 5.2 打开/切换到某个会话 —— Client 侧
```js
ctx.get('uiWorkspace').openSession(sessionId)   // 同步，返回 void
```
- **会抛错**：id 未知/已删除时（内部 `sessions.retain` → `resolveTarget` throws `unknown session`）⇒ 必须 try/catch
- 降级链：`uiWorkspace.openSession` → `workspaces.openSession`（后者在当前版本不存在，属防御）
- **没有 URL 深链接**：DSH 是纯 SPA，无 hash 路由、无 pushState、无 query 参数。不要试图构造 URL。
- **Host 侧做不到导航**：没有任何"打开会话"的 HTTP 端点

### 5.3 `require()` 能拿到什么（client 插件）
白名单 11 个：`react`、`react/jsx-runtime`、`react-dom`、`react-dom/client`、`@deepseek-ai/cordis`、`zod`、`@tanstack/react-virtual`、`@deepseek-ai/dsh-client-store`、`@deepseek-ai/dsh-client-ui-slots`、`@deepseek-ai/dsh-client-ui-primitives`、`@deepseek-ai/dsh-client-ui-dockkit`。

`react-dom` 建议 try/catch 包起来（有插件装了防御，说明实际环境可能拿不到）。

### 5.4 会话数据在磁盘上（备查，当前实现未使用）
- 日志：`~/.dsh/sessions/<projectKey>/<sessionId>/session.v4.jsonl.zstd`
- **投影缓存**（含 cwd + title，全量仅 ~400KB）：`~/.dsh/storages/session_projcache/sessions/<id>.json`
  - 结构：`{ version: 7, record: { identity: { cwd, createdAt, formatVersion }, rows: { title: {ver,seq,val}, sessionListMetadata: {val:{blank,lastPromptAt}} } } }`
- workspace 记账：`~/.dsh/storages/workspace.json`（**只含 21/56 个会话，不能当全量清单**）
- ⚠️ **多帧 zstd**：`zlib.zstdDecompressSync(整个文件)` 只解第一帧。要全文必须自己扫帧边界（逻辑见 `dsh-session-persistence-jsonl/src/zstd.ts:48-104`）
- ⚠️ **目录名有损**：`projectKey` 把连续分隔符塌成一个 `-` 且截断 251 字符，**不能从目录名精确还原 cwd**

---

## 6. 测试工作流

### 6.0 Git 工作流（★ 用户明确要求，必须遵守）

仓库根 = `C:\MyData\Develop\AI_prj\DSH\工作树插件`，分支 `main`。

**每次改动的固定节奏**：
```powershell
git status                      # 1. 先看改了什么
node --check work-tree/client.js   # 2. 语法
node tools/layout-test.cjs         # 3. 单元测试
node tools/harness/test.cjs        # 4. 交互回归，必须全绿
git add -A && git commit -m "..."  # 5. 提交
plugin_manager remove_bundle/install_bundle   # 6. 安装
```

**为什么**：用户要的是「改坏了能回滚」「最后能打包发布」。
一个需求一个 commit，commit message 用中文，写清「为什么」不只是「改了什么」。

**回滚命令**（改坏了先回滚，别硬改）：
```powershell
git log --oneline               # 找目标 commit
git checkout -- .               # 丢弃工作区未提交改动
git revert <sha>                # 撤销某个已提交的改动（保留历史）
git reset --hard <sha>          # 强制回到某版本（慎用，会丢历史）
```

**`.gitignore` 已排除**：`node_modules/`（42MB）、`*.log`、`tools/asar-*.cjs`（临时探针脚本）。
**`ref/` 要保留**：DSH API 研究资料，HANDOFF 引用它。

**未提交的临时文件**：`tools/harness/run.cjs`、`debug-click.cjs` 是历史调试脚本，已在仓库里，保留即可。

### 6.1 快速自检（每次改完必跑）
```powershell
node --check work-tree/client.js
node --check work-tree/index.js
node tools/layout-test.cjs
```

### 6.2 完整交互回归（交付前必跑）
```powershell
node tools/harness/test.cjs
```
用真实 Chrome 加载 `client.js`，在假 ctx（含 `sessions`/`uiWorkspace`/`workspaces`）+ 内存 fetch 上跑 **158 项断言，30 组**：

1. 单击切完成 / 再点取消
2. 无勾选圈 / 无顶部垃圾桶
3. 悬停显示 ＋ × 折叠按钮（含几何断言：折叠钮水平居中、贴下边缘、是减号）
4. 折叠 / 展开子树（节点数变化 + `collapsed` 落库 + 按钮变 `+`）
5. 选中高亮整棵子树（1 个 `.sel` + 其余全部 `.sub`）
6. 右键菜单背景不透明（3 层叠加 + `--wt-panel` 可解析 + alpha = 1）
7. 以它为根另存为新工作树（树数 +1、新树根正确、节点数正确、原树不变、自动切换）
8. 从主树分离（变根、parent 清空、数据不丢）
9. 关联对话（列出会话、过滤 blank、写入节点）
10. 关联对话按钮（最右侧、**聊天气泡 svg 图标**不是纯色块、圆角、悬停变色、点击触发跳转、目标 id 正确）
11. 节点内文字换行（textarea、Shift+Enter 插 `\n`、提交保留、**`white-space:pre` 且无自动折行**、节点变高）
12. 拖动仍可用
13. **撤销（焦点在工具栏按钮 / body 上都要生效）**
14. 连续撤销超出栈深度不崩
15. **工作树分级**（下拉缩进、`▾` 箭头、`parentTreeId` 落库）
16. **下拉框右键菜单**（重命名/删除/调整层级/合并全部存在且能执行）
17. **跨树复制粘贴**（剪贴板提示条、挂到目标节点下、源树不变）
18. **镜像双向同步**（源→镜像、镜像→源）
19. **整树合并**（节点变多、内容在、源树归入分级）
20. **全屏进入/文字退出按钮/Esc 退出（即便没选中节点）**
21. **自绘 tooltip**（不用原生 title、悬停真出框、有文字有尺寸、背景不透明、移开消失）
22. **连线上悬停出 ×、默认隐藏防误点、断开后节点变根且不丢数据**
23. **节点上方 ^ 改父节点**（连线模式视觉提示、挂好自动退出）
24. **拒绝成环**（根节点不能挂到自己的子节点下）
25. **两个面板实例同页共存**：显示同一份数据、改一个另一个立刻同步、409 次数为 0
26. **全屏功能已删除**（按钮 / 退出按钮 / 提示条都不存在）
27. **右键背景新建孤节点**：节点 +1、无父无子、红边框、连上后不再红
28. **下拉小三角可折叠**（折叠隐藏子行、不误触发切树、再点恢复）
29. **新建子树的父级归属**（在主树选「小甲」建树 → 挂到「甲」那棵树下面）
30. **同步只传内容与层级**（折叠不同步、坐标不同步、新节点落在父节点附近）

`node tools/layout-test.cjs` 是纯 Node 单测（不需要浏览器），覆盖
`tidyPositions` / 镜像同步 / 就近摆放 / 孤节点规则 / 父级归属等纯函数。

**注意**：`layout-test.cjs` 用 `sliceFunction()` 从 `client.js` 里切出函数源码拼接执行，
**新增模块级函数或常量时必须同步加到切片清单和 `module.exports`**，否则会
`ReferenceError: xxx is not defined`。当前清单在文件顶部（`MAX_TREE_DEPTH`/`PLACE_PAD` 也要加）。

**测试台数据结构**（`tools/harness/index.html`）：
- `t1 测试项目`：n1 → n2, n3（主测试树）
- `t2 第二棵树`：m1（测跨树粘贴）
- `t3 第三棵树`：p1 → p2（测合并）
- 假 `sessions` 服务：s1/s2 可选，s3 是 blank（应被过滤）
- `switchTo(treeId)` 辅助函数：**走界面下拉切树**，不要重挂 React root（见 §4.12）
- `reloadFresh()` 辅助函数：测试 20 之后把内存重置成 `r1` 树（q1 → q2, q3），
  因为前面 19 组把树改得太乱

**注意**：测试 25 会在页面里手动挂第二个 React root（`#box2`）模拟另一个对话。
这个**可以**重挂，因为它挂的是新容器，不是替换已存在的 root。

**首次运行需先装依赖**（已装好，若重装机器）：
```powershell
cd tools\harness
cmd /c "npm init -y"
cmd /c "npm install puppeteer-core@23.11.1 react@18.3.1 react-dom@18.3.1 --no-audit --no-fund"
```

### 6.3 Host 校验单元测试（改了 `validateDoc` 必跑）
临时脚本 `$env:TEMP\validate-test.cjs`：把 `validateDoc` 从源码里 eval 出来，验证
- 现有真实数据通过
- 带换行/折叠/links 的节点通过
- 父节点不存在、根也是子节点、links 缺 id、links 不是数组 → 全部被拒

### 6.4 安装到 profile
```
plugin_manager action=install_bundle target=<绝对路径>\work-tree
```
已装过要先 `remove_bundle`（target `dsh-work-tree`），否则报 `already-installed`。

装完验证端点：
```powershell
Invoke-WebRequest -Uri 'http://127.0.0.1:2498/dsh-work-tree/state' -UseBasicParsing
```

**注意**：`remove_bundle` 偶发报 `HMR transactions cannot be nested`，这是 profile 热重载卡住，**让用户完全退出 DSH 再开**即可，不要反复重试。

### 6.5 无法连接用户浏览器
用户的 DSH 没开 `--remote-debugging-port`，**外部工具连不进渲染进程**。想看用户端报错，只能让用户复制控制台文本，或者用 6.2 的本地复现。

### 6.6 读 app.asar 的方法
```powershell
$env:ELECTRON_RUN_AS_NODE='1'
& 'C:\Users\sharkTony\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe' script.cjs
```
原生 `ls`/`cat`/`grep`、PATH 里的 node、`Get-ChildItem` **都读不了 asar**。

---

## 7. 当前状态（截至 2026-12-05 19:45）

### 已实现
- 右栏页签面板，可展开/收回，不遮对话
- 节点自由拖拽定位（坐标持久化，拖父节点带整棵子树）
- 画布：滚轮缩放、空白拖拽平移、铺满、全屏展开、自动排版
- 节点：单击切完成（灰蓝 ↔ 淡绿发光，无删除线、无对勾）
- 节点：**多行文字**（Shift+Enter 换行，裸 Enter 提交，节点按行数自动变高）
- 悬停节点：右下 `＋` 新建下级、右上 `×` 删除、**正下方 `−` 折叠**
- 折叠：折叠态按钮变 `+` 且常显，悬停显示被藏起来的数量
- 右键菜单：编辑 / 新建下级 / 新建同级 / 切换完成 / **折叠展开** / **关联对话…** / **管理关联** / **以它为根另存为新工作树** / **从主树分离** / 删除
- 选中节点：自己 `.sel` 蓝框，**整棵后代 `.sub` 浅蓝高亮**
- 关联对话：菜单列出所有真实会话（已过滤空/子代理/归档），点一下写进节点
- 关联对话按钮：节点**最右侧**的圆角小按钮，里面是**聊天气泡图标**（不是纯色块），悬停变蓝，点它 `uiWorkspace.openSession()` 直接跳转；多个关联时右上角显示数字
- 多项目：顶部下拉自绘菜单，切换/新建/重命名
- 撤销 `Ctrl+Z`、防抖保存、版本冲突提示

### 未实现 / 已知缺口
- **拖拽改父节点**（把节点拖到另一节点上认父）—— 用户提过"可以考虑"
- 节点文字超过 8 行被裁掉（`MAX_ROWS`），无滚动/展开
- **一行文字太长会被裁掉尾部**（因为不做自动折行，MAX_W 夹住后 `overflow:hidden`）
- 关联多个对话时，点气泡图标**只跳第 1 个**；要选别的得走右键「管理关联」
- 「管理关联」里取消关联的 `×` 点击区较小，且依赖 `data-unlink` 冒泡
- 只有中文 UI（locale 有 en.json 但 UI 未接 i18n）
- `stack` 字段是死数据，未清理
- 无搜索 / 过滤已完成
- **连线断开只在连线中点一个位置**，长连线上要移过去才能触发
- **改父节点是「点 ^ 再点目标」两步**，不支持拖拽连线（用户提过「延伸出一条线」，目前是视觉上进入连线模式，没有真的画一条跟随鼠标的线）
- 未做打包发布（`npm pack` / 插件市场）

### 用户明确提过的长期方向（**别擅自开工**）

> 「我的最终需求应该是我可能会把这一整个工作树的所有功能打包成一个 app，
> 而不是一直成为寄宿在 DSH 的插件里……但 DSH 的插件部分仍然保留一些功能，
> 但是这些我都还没想好……我现在给你说这么多不是让你现在就打包，一定不要擅自操作。」

所以：**独立成 app 是长期方向，但用户明确说"还没想好""不要现在打包"**。
不要主动做打包、不要提议架构迁移，除非他再次明确要求。

---

## 8. 下一步建议

按用户历史偏好排序：
1. **拖拽连线改父节点**（现在是点 ^ 再点目标，用户原话想要「延伸出一条线」）
2. 多关联对话的选择器（现在只能跳第 1 个）
3. 搜索 / 过滤
4. 清理 `stack` 死字段

⚠️ 不要再提「拖拽改父节点」—— 本轮已用 `^` + 连线模式实现了，只是形式不是拖拽。

---

## 9. 与用户协作的正确姿势

- **他要的是"能记住我在干什么"，不是任务管理系统**。任何"帮你自动整理"的提议都会被拒
- 他提需求很具体，但会用"你懂么"之类的口语，**要复述确认再动手**
- **他会在同一条消息里纠正你之前理解错的细节**（例如"折叠按钮应该在正下方，不是右侧"）。看到这种纠正，先改，不要辩解
- 他讨厌反复试错。**改一次要对一次**，用测试台兜底
- 他会说"你自己看吧"——意思是让你自己去查，不是让你再问一遍
- 他会主动提出"可以分给多个智能体并行做"。研究型任务（查 DSH API）非常适合并行 subagent
- 每次改动后同步更新 `CHANGELOG.md`
