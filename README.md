# Codex 项目工具

在无图形界面的 Linux 主机上，为单个 Codex 项目开启或关闭防御性代码审计、分析报告和只读制品检查。发布包是独立的 Python zipapp，需要 Python 3.11 或更新版本。

## 开启项目工具

将下面的 `project` 改为 Linux 主机上的目标项目目录。命令会下载固定版本的发布包，校验 SHA-256 后再运行。也可以通过 `ssh-tools` 插件在远端执行同一流程。

```bash
owner=AnnaKarelovsky; version=v0.1.0; sha=ff775291a650e601b42c5539d04c65d8593d61d2024be80ddf9bd023ee694ec2; project='/path/to/project'; tmp=$(mktemp --suffix=.pyz) && (trap 'rm -f -- "$tmp"' EXIT; curl -fLsS --proto '=https' --proto-redir '=https' "https://github.com/$owner/codex-project-tools/releases/download/$version/codex-project-tools.pyz" -o "$tmp" && printf '%s  %s\n' "$sha" "$tmp" | sha256sum --check --status && python3 "$tmp" enable --project "$project" --json)
```

开启后，从项目目录打开新的 Codex 会话。项目需要在 Codex 中设为受信任，MCP 配置才会加载。

工具会在项目生效的 `AGENTS.md` 或 `AGENTS.override.md` 中写入带标记的区块，在 `.agents/skills/` 下安装两项技能，并在 `.codex/config.toml` 中注册一个 MCP 服务。启动器和本地事务状态保存在 `.codex/project-tools/`。可以将该目录加入仓库的 Git 本地排除规则。

## 查看状态与离线关闭

开启后，在项目根目录执行以下命令。第一条查看状态，第二条关闭项目工具。

```bash
python3 .codex/project-tools/runner.pyz status --project "$PWD" --json
python3 .codex/project-tools/runner.pyz disable --project "$PWD" --json
```

关闭会撤回工具写入的区块、技能和 MCP 配置，保留其他编辑。若受管内容已经被修改，命令会报告冲突并保留当前配置，供你检查。启动器和本地状态会保留，方便离线查看状态或再次开启。重开 Codex 会话后，项目规则和技能会重新加载。已运行的 MCP 服务会在处理调用前检查项目启用状态。

## 只读 MCP 工具

| 工具 | 返回结果 |
| --- | --- |
| `artifact_type` | 根据文件头识别的文件类型 |
| `artifact_sha256` | 文件的 SHA-256 和大小 |
| `zip_list` | 有数量上限的 ZIP 条目清单，包含名称和大小 |
| `elf_layout_summary` | ELF 结构计数，由可选的 REA 6.7.0 提供 |

以项目为基准传入制品的相对路径。服务读取最大 64 MiB 的常规文件。ZIP 检查直接读取中央目录。

可选的 ELF 检查适用于 Linux x86-64。目标机上已有的 `rea` 可执行文件及其 `REA_PWNTOOLS_PYTHON` 环境须通过探测。该环境需要 pwntools 4.15.0、pyelftools 0.33 和 Unicorn 2.1.2。Codex 和管理命令应使用同一套运行环境，才能得到一致的就绪状态。启动器只提供布局摘要，可选依赖由该环境提供。

## 本地构建与测试

```bash
python3 -B scripts/build.py
python3 -B -m unittest discover -s tests -v
```
