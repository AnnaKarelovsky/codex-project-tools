from __future__ import annotations

import hashlib
import json
import os
import queue
import subprocess
import sys
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path


def isolated_env(root: Path, project: Path | None = None):
    allowed = {"PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "COMSPEC", "WINDIR", "LANG",
               "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS"}
    env = {key: value for key, value in os.environ.items() if key.upper() in allowed}
    env.update({"CODEX_HOME": str(root / "codex"), "HOME": str(root / "profile"),
                "USERPROFILE": str(root / "profile"), "APPDATA": str(root / "appdata"),
                "LOCALAPPDATA": str(root / "localdata"), "TEMP": str(root), "TMP": str(root), "TMPDIR": str(root),
                "RUST_LOG": "error"})
    for key in ("CODEX_HOME", "HOME", "APPDATA", "LOCALAPPDATA"):
        Path(env[key]).mkdir(exist_ok=True)
    if project is not None:
        Path(env["CODEX_HOME"], "config.toml").write_text(f'[projects.{json.dumps(str(project))}]\ntrust_level = "trusted"\n', encoding="utf-8")
    return env


@contextmanager
def app_server(codex: str, project: Path, env: dict):
    logs = queue.Queue()
    with subprocess.Popen([codex, "app-server", "--listen", "stdio://"], cwd=project, env=env, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8") as proc:
        def pump():
            for line in proc.stdout:
                try:
                    logs.put(json.loads(line))
                except ValueError:
                    continue
            logs.put(None)
        threading.Thread(target=pump, daemon=True).start()
        seq = 0

        def send(payload):
            proc.stdin.write(json.dumps(payload) + "\n")
            proc.stdin.flush()

        def rpc(method, params):
            nonlocal seq
            seq += 1
            send({"id": seq, "method": method, "params": params})
            while True:
                response = logs.get(timeout=20)
                if response is None:
                    raise AssertionError(f"Codex exited during {method}.")
                if response.get("id") == seq:
                    if "error" in response:
                        raise AssertionError(f"{method}: {response['error']}")
                    return response["result"]
        try:
            rpc("initialize", {"clientInfo": {"name": "isolated-project-tools-smoke", "version": "1.0"},
                               "capabilities": {"experimentalApi": True}})
            send({"method": "initialized"})
            yield rpc
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)


def expect_project(codex: str, project: Path, env: dict, enabled: bool):
    with app_server(codex, project, env) as rpc:
        data = rpc("skills/list", {"cwds": [str(project)], "forceReload": True})["data"]
        skills = {skill["name"] for group in data for skill in group["skills"] if skill["enabled"]}
        owned = {"codex-project-audit", "codex-project-report"}
        assert skills & owned == (owned if enabled else set()), skills & owned
        thread = rpc("thread/start", {"cwd": str(project), "ephemeral": True})["thread"]["id"]
        listed = rpc("mcpServerStatus/list", {"threadId": thread})["data"]
        names = {row["name"] for row in listed}
        assert ("codex-project-tools" in names) == enabled, names
        if enabled:
            reply = rpc("mcpServer/tool/call", {"threadId": thread, "server": "codex-project-tools", "tool": "artifact_sha256",
                                                 "arguments": {"path": "test-artifact.txt"}})
            result = reply.get("result", reply)
            expected = hashlib.sha256(b"isolated project smoke test\n").hexdigest()
            assert expected in json.dumps(result), result


if __name__ == "__main__":
    codex, bundle = sys.argv[1:]
    bundle = str(Path(bundle).resolve(strict=True))
    with tempfile.TemporaryDirectory(prefix="cpt-codex-smoke-") as temporary:
        root = Path(temporary)
        project = root / "project directory"
        project.mkdir()
        env = isolated_env(root, project)
        (project / "test-artifact.txt").write_bytes(b"isolated project smoke test\n")
        first = [sys.executable, bundle, "enable", "--project", str(project), "--json"]
        subprocess.run(first, env=env, check=True, capture_output=True, timeout=25)
        expect_project(codex, project, env, True)
        subprocess.run([sys.executable, str(project / ".codex/project-tools/runner.pyz"), "disable", "--project", str(project), "--json"],
                       env=env, check=True, capture_output=True, timeout=25)
        expect_project(codex, project, env, False)
    print("Codex detected both project skills and called the MCP tool. A new session after disable detected neither.")
