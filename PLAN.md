# 工作树插件 · 设计与实施计划

> 目标：一个**手工维护**的「项目记忆树」插件，常驻侧边栏。主线是树，分心的地方就地长出一根支线，做完支线一键回到刚才那一行。
> 本文件只是计划，尚未写任何代码、未改动任何 profile。

---

## 1. 调研结论：有没有现成的？

### 1.1 你本地已装的（我读到的）

`@huoweifang/dsh-mindmap@0.3.1`（右侧栏 + 主页面，单文档，大纲/脑图双视图，AI 修改追踪，Markdown/OPML 导入导出，本地自动保存 + 备份）。
它的强项是"写一份文档"，不是"记住我在项目里的位置"；功能密度也确实高。你的判断没错。

### 1.2 DSH 生态里已有的任务/树类插件

| 插件 | 形态 | 手动 / AI | 是否命中你的需求 |
|---|---|---|---|
| [RAK7S/dsh-task-tree](https://awesome-dsh-plugin.com/zh/p/RAK7S/dsh-task-tree/) | 页面贴边小面板 + 可拖动任务树，数据是工作区里的纯文本 `queue.md` | 手动 | **最接近"轻量手工树"**，可以先去体验 |
| [sayzwx/dsh-progress-tree](https://github.com/sayzwx/dsh-progress-tree) | 右栏页签任务树（带主干/分支连接线）+ 输入框上方进度条 | AI 通过工具维护 | 界面可作参考，但自动记 = 不是你想要的 |
| [liuyuguo99/dsh-task-todo](https://github.com/liuyuguo99/dsh-task-todo) | 侧栏入口 + 列表/看板/日历/甘特 + 浮窗 | 手动 | 功能太多，正是你想避开的 |
| [dsh-personal-workbench](https://www.npmjs.com/package/dsh-den-workbench) / [dsh-den](https://github.com/yzz521/dsh-den) | 日历 + 层级任务 + AI 澄清拆解 | 混合 | 太重 |
| 官方 experimental `timeline` | 右栏任务树 + 进度，替代 todo | AI | 自动记，否 |

### 1.3 DSH 之外，概念最接近的

- **[Noggin](https://marketplace.visualstudio.com/items?itemName=davidorn.noggin-vscode)**（VS Code）——"a working-memory tree for in-flight work"。`push` 去处理支线、`pop` 回来、**active spine 永远摆在眼前**、侧栏树、点行完成。**这就是你描述的东西**，建议花 10 分钟装一下找手感，它是我这次设计的主要参照。
- [Taktyo](https://apps.apple.com/gb/app/taktyo/id6761472697)（iOS 大纲）、[Task Tree for Obsidian](https://github.com/aldorithm392/obsidian-task-tree)、[Loud Outline](https://github.com/danrfletcher/obsidian-loud-outline)——"无限层级 + 可折叠 + 勾选"的通用形态。

**结论**：现成品分两派——要么 AI 自动生成任务树（不是你的诉求），要么完整任务管理器（视图/日历/优先级一大堆）。**没有一个是把"我从哪儿分心的、回哪儿去"当作一等公民的。** 所以自研这一个薄插件是有意义的，而且它很小。

---

## 2. 我从你的描述里提炼的需求（待你确认）

1. **手动**：我不自动写、不监听对话、不与会话绑定。
2. **侧栏常驻**：和对话并排，边干边看。
3. **普通树**：从上到下、任意分支（不是二叉、不是中心发散的脑图），缩进 + 连接线，可折叠。
4. **分心即建枝**：在当前这行旁边/下面新建一支，**一眼看出是从哪个节点分出去的**。
5. **回来**：支线做完，**一键回到刚才那一行**，不再"想一下我刚才要干啥"。
6. 面向**项目**（工作区），跨会话、跨对话持久。

第 5 条是真正要解决的问题，也是这个插件和"又一个 todo 列表"的区别所在。

---

## 3. 方案骨架

### 3.1 放置位置

右侧栏页签（`ctx.sidebarRightTabs` + `sidebar.right.pane.tab` 正文 slot），页签名「工作树」：

- 和对话并排、可分割、可浮动，刷新后布局自动恢复；
- 会话头部放一个小按钮（图标）一键打开（mindmap 就是这么做的，模式已验证）；
- 注册一个 guide 入口，新会话从侧栏"新增页"也能一键开。

备选（M4 再评估）：左栏导航入口 + 全屏主页面（`dsh-task-todo` 那种）。

### 3.2 数据模型（一份 JSON / 每个工作区一份）

```jsonc
{
  "schemaVersion": 1,
  "workspaceKey": "...",          // 工作区标识
  "title": "项目名",
  "focusId": "n12",               // 当前在做的节点（主线锚点）
  "updatedAt": "...",
  "nodes": {
    "n1": { "id": "n1", "parent": null, "children": ["n2","n7"],
            "text": "搭插件骨架", "note": "",
            "status": "doing",      // todo | doing | done
            "side": false,          // 是否"分心出来的支线"
            "collapsed": false,
            "createdAt": "...", "doneAt": null },
    "n2": { ... }
  }
}
```

- 全树扁平成 map，父子靠 `parent` + `children` 数组；不做 N 叉以外的花样。
- "主线"= 从根到 `focusId` 的那条路径（由 parent 链推导，不额外存）。
- 支线 = `focusId` 的子节点 + `side: true`（虚线连接 + 小徽标）。

### 3.3 核心交互（差异点）

- **顶部主线面包屑**：`项目A › 搭插件骨架 › 写右栏页签`，右侧两个按钮：`⟲ 回到主线`、`✓ 完成并返回`。
- **`在这分心`（Push）**：在当前行下方长出子节点并自动聚焦；父节点打上"暂停"标记，行尾显示 `⤺ 回来继续`。
- **`Pop`**：完成/结束支线 → 焦点回到来源节点，并高亮提示"你刚才在做 X"。
- **键盘优先**：`Enter` 新建同级 · `Ctrl+Enter` 新建子节点 · `Tab` 缩进 · `Shift+Tab` 反缩进 · `F2` 改名 · `Del` 删除（可撤销）· `Space` 切换完成 · `Ctrl+Z` 撤销。
- **状态圈**：空心 = 待办，半实 = 在做，勾 = 完成；父行右侧显示 `2/5` 完成计数。
- **搜索 / 只看未完成**（M2）。
- v1 只做键盘 + 上下移动；拖拽（拖到行内=变成子节点、拖到两行间=同级重排）放 M3。

### 3.4 数据落地

- Host 半：`ctx.inject(['webServer'])` → `webServer.register({ kind: 'prefix', path: '/dsh-worktree', handler })`；
  数据写在 `$DSH_HOME/worktree/<workspaceKey>.json`，原子写（临时文件 + rename），启动时读取校验，损坏则回落备份。
- Client 半：`fetch` 读写 + 乐观更新 + 400ms 防抖保存 + `rev` 版本号防并发覆盖。
- 每个工作区一份，切工作区自动切树；导出 Markdown / 导入 JSON 作为退路。
- **不写会话日志、不注册任何模型工具**——纯人工，不干扰 agent。

### 3.5 技术形态

- 一个 profile bundle，两半：`index.js`（Host，约 250 行）+ `client.js`（UI）。
- **无构建步骤**：client 用 `window.__ModuleLoader__.load` + `React.createElement`（`h()`）手写，不引 esbuild/pnpm，改完刷新即可。
- 主题只用 `--dsw-alias-*` token，中英文走 locale 资源，自带 `icon.svg` 与 `docs/DETAIL.md`。

---

## 4. 里程碑（每步都可安装、可验收）

| 里程碑 | 内容 | 验收方式 |
|---|---|---|
| **M0 最小可用** | 骨架包 + cordis patch + 右栏「工作树」页签 + 树渲染 + 加/改/删/折叠 + 文件保存 | 装上 → 刷新页面 → 新会话打开页签 → 加 3 层节点 → **重启 DSH** 数据仍在 |
| **M1 分心与归位** | Push/Pop、主线面包屑、键盘全套、撤销、暂停标记 | 主线做 3 步 → 分心 2 次 → 关掉面板再开 → 「回到主线」位置正确 |
| **M2 可视化与检索** | 状态与完成计数、虚线支线、搜索、只看未完成、导出 Markdown | 导出的 md 与树上一致 |
| **M3 结构操作** | 拖拽重排/改父、子树复制、多棵树（可选）、导入 | 拖拽 20 次不丢数据 |
| **M4 收尾** | 主题/i18n 打磨、图标与详情图、README、用户验收清单 | 你按自己的日常流程用一周 |

预计体量：Host ~250 行，Client ~1100 行，配置/清单若干。**M0 我预计一次会话内能装上去给你看。**

---

## 5. 风险与取舍（先说清楚）

1. **右栏布局是按会话保存的**：新会话不会自动带上这个页签，需要点一下头部按钮或侧栏入口。缓解方案：头部按钮 + guide 入口 + 「最近一次打开就记住」的本地偏好。
2. **手写 `h()` 代码量偏大**（无 JSX）。收益是不用装依赖、不用构建；若后期文件过大，再引 esbuild。
3. **API 会随 DSH 版本变动**：声明 `engines.dsh` 锁在 `0.2.2-rc.5` 这一线，升级时按官方升级指南迁移。
4. **多标签页同开同一棵树**：用 `rev` 版本号，冲突时提示"另一处已修改，已重新载入"，不做静默覆盖。
5. 数据在 `~/.dsh/worktree/`，**不进你的项目、不进 git**。如果你希望树跟着仓库走、能 review diff，我可以改成写工作区内的 `.dsh/work-tree.json`（配置开关，两种都支持）。

---

## 6. 需要你拍板的 4 件事

1. **位置**：右侧栏页签（推荐，边聊边看）／ 左栏入口 + 全屏页（空间更大）？
2. **数据放哪**：`~/.dsh/worktree/`（推荐，不碰你项目）／ 工作区内文件（可跟 git）／ 两者都要（默认前者，可切换）？
3. **一棵树还是多棵**：一个项目一棵（推荐，最简单）／ 允许一个项目内多份（如「本周」「上线清单」）？
4. **界面语言**：仅中文（最快）／ 中英双语（多一层 i18n）？

另外两个小问题，回答一句就行：
- 节点除了文字，需不需要「备注」（点开一行小字，M2 做）？
- 需要「截止日期/优先级」这类字段吗？（我的建议：**不要**，加了就变成任务管理器了）

---

## 7. 建议你先体验的两个

- [Noggin](https://marketplace.visualstudio.com/items?itemName=davidorn.noggin-vscode)（VS Code 扩展）—— 找"push 分心 / pop 回主线"的手感，这是核心体验的唯一参照。
- [RAK7S/dsh-task-tree](https://awesome-dsh-plugin.com/zh/p/RAK7S/dsh-task-tree/)（DSH 插件）—— 看它在 DSH 侧边能做到多轻。**要不要装这个我等你点头，我不会动你的 profile。**
