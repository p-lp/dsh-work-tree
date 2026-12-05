# dsh-work-tree

DSH（DeepSeek Harness）插件：右侧栏里一张手工维护的项目记忆画布，不遮挡对话。

节点从上往下长，任意分支；哪条是主线、哪条是支线，由你自己摆出来的结构决定。
面板窄时是带连线的步骤清单，拉宽后自动变成思维导图。不自动记录，不读对话，全部手写。

安装后：会话头部的树形图标按钮，或右侧栏 `+` → 「工作树」。

上手：鼠标悬停节点点 `＋` 加下一步 · `Enter` 加同级 · 双击改名 · 点左侧圆点切状态 · 滚轮缩放 · 空白处拖拽平移。

数据位置：`$DSH_HOME/worktree/worktree.json`（默认 `~/.dsh/worktree/worktree.json`）。

完整说明见 [docs/DETAIL.md](docs/DETAIL.md)。
