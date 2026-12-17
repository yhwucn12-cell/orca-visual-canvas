# Visual Canvas for Orca · 0.3.0

Windows 本地插件。推荐 Orca Desktop 1.4.304 或兼容版本。已包含画布界面、历史服务和渲染依赖。无需克隆仓库、安装 Node.js、配置 npm 或启动单独的画布进程。

## 安装

优先通过 Orca 社区目录安装，或运行 orca plugin install yhwucn12-cell/orca-visual-canvas@v0.3.0 并核对权限。先移除旧本地副本。以下为 Release ZIP 安装方式。


1. 启动 Orca，选择一个本机固定磁盘上的工作区。
2. 将整个 ZIP 解压到普通文件夹。保留 Install.cmd 与 visual-canvas 文件夹的相对位置。
3. 双击 Install.cmd，核对 Orca 显示的插件来源、版本与权限。仅在信任此来源时输入 YES。无需管理员权限。
4. 点击 Orca 状态栏的 Canvas，或在命令面板执行 Visual Canvas: Open。Split right 可在右侧打开分屏。

也可在解压目录执行 `orca plugin install .\visual-canvas --environment local`，按 Orca 的提示核对并批准。Install.cmd --check 仅校验目录。已安装过同名开发插件时，先在 Orca 中卸载开发副本。更新时解压新版本后重复安装。Orca 安装后保存独立副本。若删除下载目录，后续升级请使用新的完整安装包。

## 使用

- 默认跟随当前项目中的 Agent 会话。用侧栏切换历史、工作区、目录和收藏。Aa 可调整主题、语言、排版与行为。支持 Markdown、LaTeX、化学式、Mermaid、表格、代码和交互 HTML。
- 画布可直接读取 OMP、Pi、Claude Code、Codex、CodeBuddy、Antigravity CLI 默认目录的本机日志。Agent 不需要安装 Skill 就能阅读已有会话。
- 可选自动触发在 Aa → 行为 → Agent Skills。只给正在使用的客户端安装。已存在的同名技能会保留。安装后按客户端要求刷新技能或新开会话。技能通过 PowerShell 调用当前用户的本机插件，要求在 Orca 本地终端的对应工作区运行。自动触发取决于客户端和模型。已打开的其他项目不会被自动切换。
- 工作区工具支持终端、文件、Git 差异与端口。会话恢复要求安装对应 CLI，Git 操作要求系统可用 Git。发送或分享会把指定内容交给对应服务，请核对目标。主渲染库随包提供，交互 HTML 自行引用的外部资源可能需要网络。
- Stop 关闭当前画布服务。插件仍可由状态栏或 Agent 再次唤起。若重启或升级后旧页面失效，请从命令面板重新打开。

## 权限与本地数据

插件以 trusted-worker 在本机账户权限下运行，声明 workspace:read。只安装可信来源。历史检索可覆盖多个项目。复用用户主目录下 .orca-terminal-visuals 的 library.sqlite、收藏、批注与阅读设置。全文索引可在行为设置中清除。旧 0.1 预览插件专用的 .orca-visual-canvas/marks 文件未自动导入。插件不删除原始日志。Agent 桥接信息位于 .orca-visual-canvas/plugin.json，勿分享此文件。

卸载前可在 Agent Skills 移除本插件创建且未被手动修改的技能。随后通过 Orca 插件管理器卸载 Visual Canvas。卸载保留用户数据。第三方组件许可文件位于插件内 vendor 下的组件目录。
