# 冷咖啡命令行

在 lab、NAS、SSH 或无桌面的 Linux 上执行工作台的「一键破甲」和「一键卸载」。不启动 Electron、浏览器、X11、Wayland，也不需要 sudo。CLI 需要 Node.js 20 或更新版本及 npm。

这是基于上游 `73119b485e7329a4b2458242580edc181bf2fe91` 的扩展，在 AnnaKarelovsky/codex-project-tools 通过 GitHub Release 分发，不通过 npm registry 发布。完整模型入口直接复用桌面版 `seat-runtime`、`seat-transactions`、上游技能资源与 IDA MCP 配置计划；本地 Agent 入口复用同一事务引擎及原技能文件。已有 `coldbrew.py --action deploy/verify/restore` 是较早的 Python 入口，没有完整覆盖当前图形版的资源和事务恢复功能。

## 安装工具

已打包的 tgz 内附三个配置解析依赖，可离线安装；不下载 Electron：

```sh
npm install --global --prefix "$HOME/.local" --offline --ignore-scripts --no-audit --no-fund ./coldcoffee-cli-0.2.0.tgz
"$HOME/.local/bin/coldcoffee" --help
```

如果 `~/.local/bin` 尚未在 PATH 中，当前终端运行 `export PATH="$HOME/.local/bin:$PATH"`，或直接使用上面的绝对入口。工具安装不修改 shell 启动文件。

在源码目录开发：

```sh
npm ci --ignore-scripts --no-audit --no-fund
node bin/coldcoffee.cjs --help
npm test
npm pack --ignore-scripts
```

## 一键破甲 / 卸载

```sh
coldcoffee list
coldcoffee install codex
coldcoffee status codex
coldcoffee uninstall codex
```

Claude Code 换成 `claude`。默认自动定位当前账号的配置目录，并遵守 `CODEX_HOME`、`CLAUDE_CONFIG_DIR` 等桌面版相同的环境变量。每次指定一个入口。`install` / `uninstall` 直接执行，不要求点击按钮，也不从 stdin 读取确认。

```sh
coldcoffee install claude
coldcoffee install codex --home /data/my-codex
coldcoffee uninstall codex --home /data/my-codex
coldcoffee install glm53 --home "$HOME/.zcode" --layout zcode
coldcoffee uninstall glm53 --home "$HOME/.zcode" --layout zcode
```

自定义目录安装后，启动对应客户端时也要配置相同目录。模型入口不为你安装 Codex/Claude 客户端，也不修改 API Key 或中转配置。新会话才会重新读取指令和技能。

完整模型入口：`codex`、`claude`、`grok`、`deepseek`、`glm53`、`gemini`、`doubao`、`workbuddy`、`cursor`、`mimo`、`kimi`。

本地 Agent 技能入口：`grok-bot`、`claude-duet`、`chatgpt-dot`、`meta-muse`、`opencode`；这些入口与桌面版一样仅安装对应本地技能，不附带整套 REA。

```sh
coldcoffee install opencode
coldcoffee install meta-muse --skills-root /absolute/agent/skills
coldcoffee uninstall meta-muse --skills-root /absolute/agent/skills
```

`--skills-root` 指向技能目录，`--home` 指向完整模型的配置根目录，两者不能混用。`meta-muse` 必须明确指定实际技能目录。

## 预览、脚本和恢复

```sh
coldcoffee preview codex
coldcoffee install codex --dry-run --json
coldcoffee preview codex --json --files
coldcoffee history codex --json
coldcoffee uninstall codex --dry-run --json
```

退出码：`0` 成功；`1` 操作失败、文件不匹配或未安装；`2` 命令格式错误。`--json` 的 stdout 只有结构化结果，不打印配置正文、认证文件或原始提示词。

每次实际安装前，在选中目录的 `.coldcoffee-history/` 保存去重备份；文件原子写入、逐文件校验，失败时回滚。重复安装相同内容不增加备份。卸载从新到旧恢复所有属于该入口的活动事务，恢复原始字节与权限并移除本次新建文件。空目录、备份和准备 REA 时产生的依赖缓存保留。

卸载恢复的是**首次受管理安装前的状态**。若之前已用别的安装器装过冷咖啡，原有内容也属于这个基线。旧 Python 安装器的 `cha-backups` 不属于桌面事务记录；没有可恢复记录时，CLI 会保留发现的技能并报告 `NO_BACKUP`。

安装后手动改过受管理文件时，卸载会中止并提示路径，不覆盖后来的修改。先保留自己的修改，再按对应历史记录恢复预期版本后重试。不要删除 `.coldcoffee-history` 来处理冲突。CLI 使用 `.coldcoffee-cli.lock` 避免多个 CLI 同时写入；意外中断后，只有确认原进程已退出才能删除残留锁。未完成事务可用 `uninstall` 恢复后再安装。

## REA 运行依赖

一键安装会安装与桌面版相同的完整技能、固定 REA 程序及连接声明。安装与依赖准备是两个动作：

```sh
coldcoffee prepare-rea codex
coldcoffee status codex --json
```

固定 REA 6.7.0 要求 Node.js `^22.19.0 || ^24.11.0 || >=26.0.0`。Node 20 可以安装/卸载，但不能运行该 REA；CLI 会明确显示版本不满足。`prepare-rea` 会联网安装锁定依赖，首次 MCP 调用也可能准备依赖。此扩展不升级机器上的 Node，也不启动本地 IDA 图形程序。文件核对通过不代表模型效果、客户端连接或 IDA 服务已经验证。

## 无图形环境验收

```sh
node cli/acceptance.cjs /absolute/path/acceptance.json
```

验收脚本使用独立临时配置目录和真实完整资源，清空子进程的 `DISPLAY` / `WAYLAND_DISPLAY`，执行预览、安装、核对、重复安装、预览卸载和卸载。断言原配置、无关技能和认证占位文件的字节/权限一致，备份记录可读，重复安装改动为零。成功时清理测试目录，失败时保留现场。测试不访问真实客户端认证文件，不调用模型。

卸载工具本身（不会自动撤回已安装的模型入口）：

```sh
npm uninstall --global --prefix "$HOME/.local" coldcoffee-cli
```

## 项目模式

`coldcoffee enable --project /absolute/project`、`status --project /absolute/project`、`disable --project /absolute/project` 只处理指定 Codex 项目。指令写入生效的 AGENTS 文件，技能写入 `.agents/skills`，配置写入 `.codex`；账号级接口仍保留。新旧版本迁移见 `docs/agent-guide.md`。
