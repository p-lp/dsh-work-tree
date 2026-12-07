<div align="center">

# dsh-work-tree

**一张停在对话旁边的手工工作树 —— 记住你刚才做到哪，分心回来不用重新加载思路。**

[English](#english) · [中文](#中文)

`不读对话` · `不联网` · `不自动记录` · `数据全在本机`

</div>

![工作树面板：节点自由摆放，连线跟随，完成状态用绿色区分](docs/preview.png)

---

## 中文

### 它解决什么

写代码时最容易丢的不是思路，而是**位置**：主线做到一半，冒出个小问题必须先处理，处理完回来，脑子里「我刚才要干嘛」要重新加载一遍。

工作树是右侧栏里的一张草稿画布，专门记住这个位置。**它不分析你的对话，不猜你要做什么，也从不自动写任何东西 —— 全部由你手敲。**

### 特性

| | |
|---|---|
| **自由摆放的画布** | 节点拖到哪就是哪，连线跟着走。哪条是主线、哪条是支线，由你摆出来的结构决定，插件不区分 |
| **单击即完成** | 点一下节点变绿表示做完，再点取消。没有勾选圈，没有删除线 |
| **子树双向同步** | 把某个分支单独存成一棵新工作树之后，两边**改一个另一个跟着变**。坐标不同步，各摆各的 |
| **工作树分级** | 工作树之间存在父子关系，像目录一样缩进显示，可折叠 |
| **跨树搬运** | 复制 / 剪切任意子树，粘到另一棵树的任意节点下 |
| **连线级编辑** | 鼠标靠近连线浮出 `×` 直接断开父子关系；节点上方 `^` 拉线改挂到别的节点 |
| **关联对话** | 节点可以挂上真实对话，点聊天气泡直接跳过去 |
| **多行文字** | `Shift+Enter` 换行，节点按行数自动变高 |
| **撤销** | `Ctrl+Z` 撤销 60 步，跟焦点无关 |
| **全局唯一** | 不管在哪个对话里打开，看到的都是同一份工作树 |

### 安装

```bash
# npm 安装
dsh plugin --profile <你的 profile> add @plp/dsh-work-tree

# 或直接从 GitHub
dsh plugin --profile <你的 profile> add github:p-lp/dsh-work-tree
```

装完**重启 DSH 宿主**（插件清单在启动时装配）。

### 怎么用

打开方式两种：

- 会话头部那个**树形图标按钮**
- 右侧栏 `+` → 「工作树」

**常用操作：**

| 操作 | 方式 |
|---|---|
| 新建节点 | `Enter`（同级）· `Tab`（下级）· 或悬停节点点 `＋` |
| 改文字 | 双击节点，或 `F2` |
| 换行 | 编辑时 `Shift+Enter` |
| 切换完成 | **单击节点** |
| 删节点 | 悬停点右上 `×`，或 `Delete` |
| 折叠下级 | 悬停点节点下方 `−` |
| 断开父子关系 | 鼠标移到连线上，点浮出的 `×` |
| 改父节点 | 悬停节点点上方 `^`，再点目标节点 |
| 复制 / 剪切 / 粘贴 | `Ctrl+C` / `Ctrl+X` / `Ctrl+V` |
| 撤销 | `Ctrl+Z` |
| 缩放 / 平移 | 滚轮 · 空白处拖动 |

完整说明见 [docs/DETAIL.md](docs/DETAIL.md)。

### 数据与隐私

存在本机：

```
$DSH_HOME/worktree/worktree.json      # 默认 ~/.dsh/worktree/worktree.json
```

- **不读对话内容**：关联对话只保存对话 id 和标题，不保存、不读取正文
- **不联网**：没有任何网络请求
- **不自动记录**：没有后台分析，没有模型工具，每个字都是你自己敲的
- 写入是原子的（先写临时文件再改名），每次覆盖前留 `.bak`，损坏时另存 `.corrupt-<时间戳>`
- 同一窗口内多个对话共享同一份数据，不会互相覆盖

### 兼容性

| | |
|---|---|
| dsh 版本 | `>=0.2.2-rc.1 <0.3.0` |
| 平台 | 桌面端与 Web 端共用同一前端 |
| 运行时依赖 | **无**（只用 Node 内置模块与 React） |

### 已知限制

- 界面只有中文
- 节点文字最多显示 8 行
- 一行太长会被裁掉尾部（**不做自动折行**，只认手动换行）
- 同步只传内容（文字、完成状态、关联、子节点结构），**不传坐标和折叠状态**
- 一个节点关联多个对话时，点气泡只跳第一个
- 剪贴板在内存里，关掉 DSH 就清空

### License

MIT

---

## English

### What it is

The easiest thing to lose while coding isn't the train of thought — it's **the place**. You're halfway through the main task, a small problem forces you to switch, and when you come back you have to reload "what was I doing" from scratch.

Work tree is a scratch canvas docked in the right sidebar, dedicated to remembering that place. **It does not analyze your conversation, does not guess what you want, and never writes anything on its own — every word is typed by you.**

### Features

| | |
|---|---|
| **Free-form canvas** | Drag nodes anywhere; edges follow. Which line is the main line and which is a side quest is decided by the structure you arrange — the plugin does not distinguish |
| **Click to complete** | One click turns a node green, another click clears it. No checkboxes, no strikethrough |
| **Two-way subtree sync** | After saving a branch as a separate work tree, **editing either side updates the other**. Coordinates are not synced — each tree keeps its own layout |
| **Tree hierarchy** | Work trees have parent/child relations, indented like directories, collapsible |
| **Cross-tree move** | Copy or cut any subtree, paste it under any node in another tree |
| **Edge-level editing** | Hover near an edge and an `×` appears to cut that parent/child link; a `^` above a node starts a re-parent |
| **Link real conversations** | Attach actual sessions to nodes and jump there from a chat bubble |
| **Multi-line text** | `Shift+Enter` for a newline; nodes grow with their content |
| **Undo** | `Ctrl+Z`, 60 steps, works regardless of focus |
| **One global tree** | Whichever conversation you open it from, it's the same tree |

### Install

```bash
dsh plugin --profile <your-profile> add @plp/dsh-work-tree

# or straight from GitHub
dsh plugin --profile <your-profile> add github:p-lp/dsh-work-tree
```

Restart the DSH host after installing (the plugin roster is assembled at startup).

### Usage

Open it from the **tree icon** in the session header, or `+` → "工作树" in the right sidebar.

| Action | How |
|---|---|
| New node | `Enter` (sibling) · `Tab` (child) · or hover and click `＋` |
| Edit text | Double-click, or `F2` |
| Newline | `Shift+Enter` while editing |
| Toggle done | **single click** |
| Delete node | Hover and click `×` at top-right, or `Delete` |
| Fold children | Hover and click `−` below the node |
| Cut parent link | Move the pointer onto an edge, click the `×` that appears |
| Re-parent | Hover a node, click `^` above it, then click the new parent |
| Copy / cut / paste | `Ctrl+C` / `Ctrl+X` / `Ctrl+V` |
| Undo | `Ctrl+Z` |
| Zoom / pan | Mouse wheel · drag empty space |

See [docs/DETAIL.md](docs/DETAIL.md) for the full guide (Chinese).

### Data and privacy

Stored locally at `$DSH_HOME/worktree/worktree.json` (defaults to `~/.dsh/worktree/worktree.json`).

- **Does not read conversation content** — a linked conversation stores only its id and title
- **No network access** at all
- **No automatic recording** — no background analysis, no model tools
- Writes are atomic, keep a `.bak` before each overwrite, and move a corrupt file aside as `.corrupt-<timestamp>`
- Multiple conversations in the same window share one dataset and never overwrite each other

### Compatibility

dsh `>=0.2.2-rc.1 <0.3.0` · desktop and web share the same frontend · **no runtime dependencies**

### Known limitations

- UI is Chinese only
- Nodes show at most 8 lines; overlong single lines are clipped (no auto-wrap — manual newlines only)
- Sync carries content only (text, completion, links, child structure), not coordinates or fold state
- With several linked conversations, the bubble jumps to the first one
- The clipboard lives in memory and clears when DSH closes

### License

MIT
