# CLI 安装、项目管理与迁移

先从请求确定账号级还是项目级，以及主机、动作和目录。用户说「给某个项目开启一键破甲」使用项目模式；账号级沿用本会话已完成 CLI 的 `install codex` / `uninstall codex`。不得把指定项目扩大为全账号安装。已有上下文能唯一确定范围时直接执行。

## 版本与已有实现

当前新接口为 `coldcoffee-cli` v0.2.0，复用工作台固定提交 `73119b485e7329a4b2458242580edc181bf2fe91` 的安装计划、原技能资源、94 项扩展技能和事务恢复引擎。上游出处与许可证见 `cli/UPSTREAM.json`、`desktop/LICENSE.coldcoffee` 和 `THIRD_PARTY_NOTICES.md`。

旧 v0.1.0 的 `codex-project-tools.pyz` 是两个审计/报告技能和只读 MCP 的实现；保留其源码、测试与发行资产用于状态检查和迁移，不把它描述成完整冷咖啡。其固定 SHA-256 为 `ff775291a650e601b42c5539d04c65d8593d61d2024be80ddf9bd023ee694ec2`。

## 推荐：通过 ssh-tools 插件执行

控制端安装私有 Marketplace 的 `ssh-tools`。读取该插件 `codex-project-tools/SKILL.md`，运行其 `scripts/remote.py`：

```sh
python remote.py enable --host lab --project '~/projects/demo'
python remote.py status --host lab --project '~/projects/demo'
python remote.py disable --host lab --project '~/projects/demo'
python remote.py update --host lab --project '~/projects/demo' --version 0.2.0
```

Windows 使用 `python`，其他控制端用 `python3`；实际使用脚本绝对路径。主机需要已有 SSH alias 和凭据。目标 Linux 需要 Python 3.8+、Node.js 20+；首次下载需要 curl。旧 v0.1.0 的迁移额外需要 Python 3.11+，不满足时保持原项目并报告。整个过程不需要 GUI、sudo 或远端 npm。

插件 `scripts/release.json` 是审核过的下载地址和 SHA-256 目录。下载及完整解包校验在停用旧版本之前完成；缓存包及逐文件内容在每次执行前核验。查看状态和关闭使用**项目已安装且仍在目录中可核验的版本**，不要求它等于插件默认新版，也不联网。刷新插件不会自动升级现有项目。

## 直接使用 CLI

从本仓库 Release 取得 `coldcoffee-cli-0.2.0.tgz`，对照 `releases/0.2.0.json` 的 SHA-256 校验。发布包内附配置解析依赖，可离线安装：

```sh
npm install --global --prefix "$HOME/.local" --offline --ignore-scripts --no-audit --no-fund ./coldcoffee-cli-0.2.0.tgz
~/.local/bin/coldcoffee enable --project /absolute/project
~/.local/bin/coldcoffee status --project /absolute/project --json
~/.local/bin/coldcoffee disable --project /absolute/project
```

项目目录必须已存在，不能是 HOME 或文件系统根。项目模式写入生效的 `AGENTS.override.md` 或 `AGENTS.md`、`.agents/skills/`、`.codex/config.toml` 和 `.codex/.coldcoffee-upstream/`；备份在项目 `.coldcoffee-history/`。不会写全局 Codex 配置或认证。生效指令文件改变时需关闭后重开。

账号模式保持原接口：`install codex`、`status codex`、`uninstall codex`。完整 16 个入口、自定义目录、预览和 REA 依赖准备见 [CLI 参考](../cli/README.md)。项目模式目前只支持 Codex。

`install` / `enable` 会备份、原子写入并逐文件核对；重复执行不重复写入。`uninstall` / `disable` 恢复安装前字节和权限，保留空目录、备份、下载的启动器及 REA 依赖缓存。后来的受管文件修改会使卸载停止并报告路径；不会覆盖修改。文件一致不等于模型行为或 MCP 连接已经验证；新会话加载技能，项目配置需受信任。

## 升级、旧版迁移与恢复

1. 先用插件 status 核验项目现有启动器及状态。默认版本不同时报告 `updateAvailable`；普通 enable 不替代明确升级。
2. 收到升级请求后使用 update 和审核目录中的目标版本。先完成下载、SHA-256、解包内容及 Node 版本检查；旧包和备份留在原位置。
3. 若原来启用，先用校验过的旧启动器关闭，再用新版本开启并查询状态。成功才切换 `.codex/coldcoffee-cli/current.json`。
4. 新版本失败时，只有确认新版本未启用、没有未完成的受管事务，才能恢复旧版。否则报告冲突/待恢复状态并保留现场。中断时记录 `.codex/coldcoffee-cli/migration.json`；重复相同版本的 update 恢复流程。锁文件残留需先确认记录进程已经退出，不能盲删。
5. 旧 Python 包保存在 `.codex/project-tools/runner.pyz`，通过固定哈希验证后才执行。原有 v0.1.0 之外的未知发布记录不执行，先找对应已审核版本再补目录。账号级安装不能冒充旧项目迁移。

若已有本地手工项目安装但没有分发记录，先确定其来源、版本和包哈希，不能猜写 `current.json`。默认保留用户后来的内容。`conflict`、`VERSION_MISMATCH`、`PACKAGE_MISMATCH` 需报告具体对象。

## 发布与验证

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run test:project
npm pack --ignore-scripts
python -B -m unittest discover -s tests -v
```

构建时将源码文本保留为 LF。发布前核对 tar 包版本、依赖齐全和原始 SHA-256；上传新 tag 的 Release，重新下载验证。同步更新公开仓库 `releases/<版本>.json` 和私有插件 release.json，保留已审核旧记录；两个插件 manifest 版本同步增加。控制端随后刷新 Marketplace、按需重新安装并核验 installed/enabled/version 与技能资源。

REA 6.7.0 运行要求 Node `^22.19.0 || ^24.11.0 || >=26.0.0`；CLI 安装/卸载仅需 Node 20。依赖准备和 IDA 服务连接须分别验证，不据安装文件宣称成功。
