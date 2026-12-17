# Visual Canvas for Orca

[简体中文](README.zh-CN.md) · [Privacy](PRIVACY.md) · [Release notes](CHANGELOG.md)

Read terminal conversations in a floating panel or a right split. Keep formulas, diagrams, code and tables in the order the agent wrote them. Search local histories across projects, star answers, take notes and resume sessions.

![A sample training objective and its evaluation workflow in Visual Canvas](cover.png)

## Install on Windows

Open a local workspace in Orca Desktop 1.4.304 or later. Remove older local copies of Visual Canvas first to avoid competing background services. Back up your library before switching versions.

Find Visual Canvas in the community catalog or run this in PowerShell.

```powershell
orca plugin install yhwucn12-cell/orca-visual-canvas@v0.3.0
```

Review the source and permission prompt. This trusted worker runs with your account's **full access**. Approve only a version you trust. Alternatively extract the Windows ZIP from [Releases](https://github.com/yhwucn12-cell/orca-visual-canvas/releases) and run Install.cmd from the extracted folder. No separate Node runtime is needed.

## Try it

1. Click **Canvas** in the status bar or run **Visual Canvas: Open**. Choose **Split right** for a side panel.
2. Skip Skills to browse existing logs. To enable automatic opening, choose individual clients or install missing Skills for detected configuration directories. Restart your agent session. Try asking it to explain linear regression with a formula and a Mermaid diagram.
3. Use **Aa** to adjust language, theme, text width and behavior. Reopen **Agent Skills** here. The current Skill instructions are written in Chinese. Activation depends on the client, model and local Orca terminal context.

Local readers target OMP, Pi, Claude Code, Codex, CodeBuddy and Antigravity CLI. Configuration detection does not guarantee a working CLI. CodeBuddy and Antigravity support is experimental. Git tools require Git. Remote hosts and other operating systems are unverified.

## Update or remove

Use Orca's plugin manager. Before uninstalling, remove managed Skills in Agent Skills. Existing and edited Skills are preserved. Old Skills pointing at a standalone launcher need manual review. Uninstalling preserves local data. Run **Visual Canvas: Diagnostics** if the connection fails, then reopen the panel.

## Development

This repository is the installable plugin. Edit the root sources directly. Node 22.23 or newer runs `node --test tests/*.test.mjs` on Windows. For a browser smoke test install playwright-core and Chrome, then run `node tests/browser-test.cjs`. Use `orca plugin check .` and `orca plugin release-entry .` on the committed tree before tagging. Vendored files include their own licenses. Original code is MIT licensed.
