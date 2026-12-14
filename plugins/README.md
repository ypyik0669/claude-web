# 内置插件（built-in plugins）

这个目录放**跟着应用一起发的插件源码**：桌面版打包时把它们放进应用的 resources（`electron-builder.yml` 的
extraResources），服务器用 `CLAUDE_WEB_PLUGINS` 指到那里，先扫这里、再扫数据目录里用户自己的插件
（`<数据目录>/plugins`）。同名的文件夹以这里为准；内置插件在列表里标「内置」、不能删除。

- 一个插件 = 一个文件夹，里面有 `plugin.json`（id / name / version / main / hooks / permissions）和入口文件
  （CommonJS，`module.exports = { requestBefore(payload, host) }` 这样的 hook）。细节见
  `server/src/plugins/`（protocol.ts、manifest.ts、runtime.ts）。
- 插件可以带 `skills/`：每个有 `SKILL.md` 的子文件夹是一个 skill。**启用插件时**它们被复制到用户的
  skills 目录（`~/.claude/skills`）；已经存在的同名 skill 不会被覆盖（用户自己的优先）。
- 这个目录是只读的源码：改插件 = 改仓库里的文件（开发时重启服务器即可）；用户的改动放数据目录，不放这里。

---

# Built-in plugins

This directory holds the **plugin sources that ship with the app**: the desktop build copies them into the app's
resources (`electron-builder.yml` extraResources) and the server finds them through `CLAUDE_WEB_PLUGINS`, scanning
this root first and the user's own plugins folder (`<data dir>/plugins`) second. A folder name that exists in both
resolves to the built-in one; built-ins are badged 内置 (built-in) in the list and cannot be removed.

- A plugin is a folder with `plugin.json` (id / name / version / main / hooks / permissions) and a CommonJS entry
  file (`module.exports = { requestBefore(payload, host) }` and the other hooks). See `server/src/plugins/`.
- A plugin may carry `skills/`: every subfolder with a `SKILL.md` is a skill. **When the plugin is enabled** those
  folders are copied into the user's skills directory (`~/.claude/skills`); an existing skill of the same name is
  never overwritten (the user's own copy wins).
- This directory is read-only source: to change a plugin, change the file in the repo (a server restart is enough
  in development); user edits live in the data directory, not here.
