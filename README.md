# Codex Project Tools

Enable or disable defensive code review, reporting, and read-only artifact inspection for a Codex project. The release is a standalone Python 3.11+ zipapp for headless Linux.

## Enable a project

Download `codex-project-tools.pyz` from a versioned release and use the SHA-256 pinned with that version. This shell command verifies the downloaded bytes before running the installer. Set `project` to the target directory on the Linux host. A separate operator skill can resolve the SSH host and invoke the same sequence remotely.

```bash
owner=AnnaKarelovsky; version=v0.1.0; sha=728c339238f5ce113d3281c9357e6de0a6f3aabe4f6a24fbf75274186e296e60; project='/path/to/project'; tmp=$(mktemp --suffix=.pyz) && (trap 'rm -f -- "$tmp"' EXIT; curl -fLsS --proto '=https' --proto-redir '=https' "https://github.com/$owner/codex-project-tools/releases/download/$version/codex-project-tools.pyz" -o "$tmp" && printf '%s  %s\n' "$sha" "$tmp" | sha256sum --check --status && python3 "$tmp" enable --project "$project" --json)
```

Open a new Codex session from the trusted project. The command manages a marked block in the applicable `AGENTS.md` or `AGENTS.override.md`, two skills under `.agents/skills/`, and one MCP table in `.codex/config.toml`. While enabling, it stores a launcher and local transaction state under `.codex/project-tools/`. Add that state directory to your local Git exclude rules if desired.

## Status and offline disable

From the selected project root after enable:

```bash
python3 .codex/project-tools/runner.pyz status --project "$PWD" --json
python3 .codex/project-tools/runner.pyz disable --project "$PWD" --json
```

Disable withdraws the owned blocks and skills, preserving other edits. A conflict leaves the managed configuration and existing edits available for review. The launcher and its state stay available for offline status or a later enable. Reload Codex to refresh skill discovery and project instructions. An already-running server checks the project state before serving tool calls.

## Read-only MCP

| Tool | Result |
| --- | --- |
| `artifact_type` | Type identified from the selected file header |
| `artifact_sha256` | SHA-256 and size |
| `zip_list` | Bounded ZIP entry names and sizes |
| `elf_layout_summary` | ELF structural counts using the optional REA 6.7.0 provider |

Supply project-relative artifact paths. The server reads regular files up to 64 MiB. ZIP inspection uses the file directory and does not extract entries. Optional ELF inspection is available on Linux x86-64 when an existing `rea` executable and its `REA_PWNTOOLS_PYTHON` environment pass the probe. The provider requires pwntools 4.15.0, pyelftools 0.33, and Unicorn 2.1.2 in that environment. Codex and the management command need to see the same runtime environment for matching readiness results. The launcher exposes the summary only and installs no optional dependencies.

## Build and test

```bash
python3 -B scripts/build.py
python3 -B -m unittest discover -s tests -v
```
