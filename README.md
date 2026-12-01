# Codex 项目工具

给 Linux 上的 Codex 项目加上防御性代码审计、分析报告和只读文件检查。可以在目标机上直接交给 agent，也可以交给已经能通过 SSH 访问目标机的 agent。

## 交给 agent 安装

把这段话发给 Codex，填上目标主机和项目路径。Codex 已经在目标项目里时，直接写「当前项目」。

> 请读 https://github.com/AnnaKarelovsky/codex-project-tools 的 README 和 `docs/agent-guide.md`，在 `<主机>` 的 `<项目路径>` 开启项目工具。请直接执行安装，确认状态，并告诉我有哪些检查工具可用。

## 之后怎么用

- 查看 `<主机>` 上 `<项目路径>` 的项目工具状态。
- 关闭 `<主机>` 上 `<项目路径>` 的项目工具。
- 把 `<主机>` 上 `<项目路径>` 的项目工具更新到 `<发布版本>`。

安装、启停、版本更新和排错细节见 [给 agent 的执行指南](docs/agent-guide.md)。
