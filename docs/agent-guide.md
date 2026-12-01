# Codex 项目工具执行指南

收到请求后，确定操作、目标主机和项目目录，然后直接执行并验证结果。已有会话或 SSH 连接足以确定目标时，沿用当前上下文。有歧义时只确认缺失的主机或项目。目标机需要 Linux 和 Python 3.11 或更新版本，首次下载还需要 Bash、`curl` 和 `sha256sum`。

## 首次开启

如果控制端已安装 `ssh-tools`，可直接按插件的 `codex-project-tools` 技能操作。通过已有 SSH 连接执行时，以下命令在目标 Linux 上运行。把 `project` 替换成解析后的项目绝对路径。使用下方固定版本和 SHA-256，校验成功后再运行发布包。

```bash
(
  set -euo pipefail
  project='/path/to/project'
  version=v0.1.0
  sha=ff775291a650e601b42c5539d04c65d8593d61d2024be80ddf9bd023ee694ec2
  url="https://github.com/AnnaKarelovsky/codex-project-tools/releases/download/$version/codex-project-tools.pyz"

  tmp=$(mktemp --suffix=.pyz)
  trap 'rm -f -- "$tmp"' EXIT
  curl -fLsS --proto '=https' --proto-redir '=https' "$url" -o "$tmp"
  printf '%s  %s\n' "$sha" "$tmp" | sha256sum --check --status
  python3 -I "$tmp" enable --project "$project" --json
)
```

启用会在生效的 `AGENTS.md` 或 `AGENTS.override.md` 中写入带标记的区块，在 `.agents/skills/` 下安装 `codex-project-audit` 和 `codex-project-report`，并在 `.codex/config.toml` 中登记本地 MCP。启动器和事务状态保存在 `.codex/project-tools/`，可用仓库的 Git 本地排除规则忽略该目录。

根据命令退出状态和 JSON 报告项目路径、版本、`enabled`、`changed` 和 `tools`。技能和项目规则在新 Codex 会话中加载，项目级 MCP 需要项目已受信任。需要核对实际加载时，在目标机上为该项目启动新会话验证。

## 查看状态与离线关闭

已有安装时，在项目根目录使用本地启动器。通过 SSH 调用时，可由插件校验缓存启动器并执行，否则按对应已审核版本的 SHA-256 校验后再执行。

查看状态。

```bash
python3 -I .codex/project-tools/runner.pyz status --project "$PWD" --json
```

用户要求关闭时，执行下面的命令。

```bash
python3 -I .codex/project-tools/runner.pyz disable --project "$PWD" --json
```

关闭会撤回工具写入的规则区块、技能及 MCP 条目，保留其他编辑。启动器和状态保留在本地。在新 Codex 会话中核对规则与技能，运行中的 MCP 服务会在处理调用前检查当前状态。

若项目没有启动器和受管状态，按未启用报告。发现有受管状态却缺少启动器、包校验失败或有受管文件冲突时，报告具体失败项并保留当前文件。CLI 返回 `conflict` 时，把受影响的文件交给用户决定如何处理。返回 `recovery_required` 时，按用户已经指定的启用或关闭动作恢复事务，再查状态。

## 更新项目上的 CLI

用 `status` 核对项目当前版本和状态。项目处于启用状态时，重复执行 `enable` 只校验现有安装。迁移到不同的已发布版本时，先暂存并校验新包，并保留已校验的旧包用于恢复。用旧版启动器关闭成功后，用新包执行 `enable`，最后用项目启动器重新查询状态，确认版本和就绪工具。项目已关闭时，可在下次启用时直接使用已校验的新包。

若新版启用失败，先核对项目状态。确认项目仅因迁移处于关闭状态时，可用已校验的旧包恢复启用，并报告新版失败的原因。出现受管文件冲突时按启停流程处理。

如果 SSH 插件提示缓存启动器与固定版本不符，先用旧版发布记录校验项目现有启动器，再按上面的步骤迁移。受管文件的冲突按启停流程处理。

## 只读 MCP 工具

| 工具 | 返回结果 |
| --- | --- |
| `artifact_type` | 根据文件头识别的文件类型 |
| `artifact_sha256` | 文件的 SHA-256 和大小 |
| `zip_list` | 有数量上限的 ZIP 条目清单，包含名称和大小 |
| `elf_layout_summary` | 由可选的 REA 6.7.0 提供的 ELF 结构计数 |

以项目为基准传入文件的相对路径。服务读取最大 64 MiB 的常规文件，ZIP 检查只读取中央目录中的清单。

可选的 ELF 检查适用于 Linux x86-64。现有的 `rea` 可执行文件和 `REA_PWNTOOLS_PYTHON` 环境须通过探测，其中需要 pwntools 4.15.0、pyelftools 0.33 和 Unicorn 2.1.2。Codex 和管理命令需能访问同一套运行环境。根据 `rea.ready` 和 `rea.detail` 报告是否就绪及探测结果，依赖由目标机的 REA 环境提供。

## 构建、测试和发布

```bash
python3 -B scripts/build.py
python3 -B -m unittest discover -s tests -v
```

发布新版时，先更新 `src/project_tools.py` 的 `VERSION`，再把通过测试的 `dist/codex-project-tools.pyz` 上传到对应版本的 GitHub Release，并同步更新本指南中的版本和构建输出的 SHA-256。通过控制端插件分发时，同步更新该插件的发布记录和插件版本。
