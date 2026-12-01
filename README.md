# 冷咖啡命令行与 Codex 项目工具

把冷咖啡工作台的安装、卸载和检查搬到命令行，支持 lab、NAS 等无图形界面的 Linux。既能安装到账号配置目录，也能只为指定 Codex 项目启用；保留旧版项目工具的迁移能力。

## 交给 agent 安装或更新

> 请读取 https://github.com/AnnaKarelovsky/codex-project-tools 的 README 和 docs/agent-guide.md，在 `<主机>` 的 `<项目路径>` 开启冷咖啡项目工具。直接执行、检查状态；如果已有旧版，先核对版本再迁移，保留其他配置。

账号级安装可以直接说「在 lab 的当前账号为 Codex 安装冷咖啡」，无需提供项目目录。

## 日常请求

- 给 lab 上的 ~/projects/demo 开启一键破甲。
- 查看或关闭 lab 上 ~/projects/demo 的项目工具。
- 把 lab 上 ~/projects/demo 的项目工具更新到指定发布版本。
- 在 NAS 的当前账号卸载 Codex 冷咖啡。

安装、固定版本、校验、离线关闭、升级恢复和排错见 [agent 执行指南](docs/agent-guide.md)。多台控制端的自然语言入口由私有的 `AnnaKarelovsky/codex-plugins` 仓库提供。
