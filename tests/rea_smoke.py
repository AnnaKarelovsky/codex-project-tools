from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

from test_switch import ask


if __name__ == "__main__":
    bundle = Path(sys.argv[1]).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="cpt-rea-smoke-") as temporary:
        project = Path(temporary) / "project directory"
        project.mkdir()
        source = project / "fixture.c"
        source.write_text("int main(void) { return 0; }\n", encoding="utf-8")
        subprocess.run(["cc", str(source), "-o", str(project / "fixture.elf")], check=True, timeout=20)
        result = subprocess.run([sys.executable, str(bundle), "enable", "--project", str(project), "--json"],
                                check=True, capture_output=True, text=True, timeout=35)
        status = json.loads(result.stdout)
        assert status["rea"]["ready"], status["rea"]
        command = [sys.executable, str(project / ".codex/project-tools/runner.pyz"), "mcp", "--project", str(project)]
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              text=True, encoding="utf-8") as server:
            try:
                tools = {row["name"] for row in ask(server, 1, "tools/list")["tools"]}
                assert tools == {"artifact_type", "artifact_sha256", "zip_list", "elf_layout_summary"}, tools
                reply = ask(server, 2, "tools/call", {"name": "elf_layout_summary", "arguments": {"path": "fixture.elf"}})
                assert not reply.get("isError"), reply
                layout = reply["structuredContent"]
                assert layout["format"] == "elf" and layout["provider"] == "REA 6.7.0", layout
                assert layout["counts"]["sections"] > 0, layout
            finally:
                server.stdin.close()
                server.wait(timeout=10)
    print("REA 6.7.0 returned the static ELF layout through the restricted project MCP.")
