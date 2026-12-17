---
name: orca-visual
description: Orca 终端画布。用户要求画布，或预计回答含公式、图表、交互演示时主动使用，包括未明说的推导、流程解释和数据分析。纯文本要求优先。
---

# Orca 画布

按最终答案判断，作答前复查一次。仅提及公式或图表、仅改代码时跳过，用户明确要求画布除外。

本轮尚未执行时，在原工作目录用 shell 静默执行一次，指定分屏才把 split 字段改为 `$true`。保持终端焦点。

```powershell
$vc=Get-Content -Raw "$HOME/.orca-visual-canvas/plugin.json" | ConvertFrom-Json
$body=@{agent='__AGENT__';cwd=$PWD.Path;workspaceId=$env:ORCA_WORKTREE_ID;terminal=$env:ORCA_TERMINAL_HANDLE;pane=$env:ORCA_PANE_KEY;thread=$env:CODEX_THREAD_ID;split=$false}|ConvertTo-Json -Compress
$r=Invoke-RestMethod "http://127.0.0.1:$([int]$vc.port)/ensure" -Method Post -Headers @{Authorization="Bearer $($vc.secret)"} -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))
if(!$r.ok){throw $r.result}
```

非零或不可执行时直接用终端回答，跳过 HTML 和卡片指令。成功后若悬浮面板收起，可提示 Ctrl+Alt+A。

最终正文按讲解顺序穿插 `$行内式$`、`$$块式$$`、mermaid 围栏和 Markdown 管道表。每个独立视觉块正上方单列纯文本图注，如「式 1：标题」。式、图、表每轮各从 1 递增，Mermaid 与交互图共用图号。引用沿用式 (1)、图 1、表 1，已有 LaTeX 编号优先。

仅需交互时生成 HTML。静态公式、流程图和表格直接用上述语法。交互图用内联 JS/SVG 和主题色，数据内嵌，禁外联和敏感信息。先把 UTF-8 单页（≤512 KiB）写入 `ORCA_TERMINAL_VISUALS_DIR` 或默认 `%USERPROFILE%\.orca-terminal-visuals\scratch`，用新 UUID 命名。图注下独占一行，裸文件名、同名标题、无围栏。

::orca-visual{file="UUID.html" title="标题"}
