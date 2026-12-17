# Local data and permissions

The trusted worker runs under your Windows account. The declared workspace context capability does not confine file access to one project. The plugin reads local agent logs across projects. Logs and search results may include credentials or private messages. Full-text indexing is enabled by default. Use Behavior to clear the index.

The default library lives under ~/.orca-terminal-visuals, including library.sqlite and scratch HTML. ~/.orca-visual-canvas holds managed Skill receipts, onboarding state and plugin.json with a loopback access secret. Never share it. Skills are optional writes to the selected clients' user directories. The plugin preserves existing files. Remove managed Skills before uninstalling. Back up notes first. After stopping all copies, you may remove the two data directories if no other installation uses them. This also removes any shared standalone library. Original agent logs remain.

Rendering Markdown, math and Mermaid uses bundled libraries. No analytics are included. Interactive documents can load external resources, including scripts from public CDNs. Enable only content you trust. File opening, Git, terminal resume and sharing actions can invoke local programs or send selected content to other services. Check destinations first.
