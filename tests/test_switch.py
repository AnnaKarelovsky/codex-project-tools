from __future__ import annotations

import contextlib
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import tomllib
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
import artifact_mcp
import project_tools as tool

BUILD_SPEC = importlib.util.spec_from_file_location("bundle_builder", ROOT / "scripts/build.py")
builder = importlib.util.module_from_spec(BUILD_SPEC)
BUILD_SPEC.loader.exec_module(builder)


def ask(server, request_id, method, params=None):
    server.stdin.write(json.dumps({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {}}) + "\n")
    server.stdin.flush()
    raw = server.stdout.readline()
    if not raw:
        raise AssertionError("MCP exited before replying: " + server.stderr.read())
    reply = json.loads(raw)
    assert reply["id"] == request_id, reply
    return reply["result"]


class SwitchTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture = tempfile.TemporaryDirectory(prefix="cpt-suite-")
        cls.addClassCleanup(cls.fixture.cleanup)
        cls.bundle = Path(cls.fixture.name, "test.pyz")
        builder.build(cls.bundle)

    def setUp(self):
        self.root = Path(tempfile.mkdtemp(dir=self.fixture.name, prefix="project space-")).resolve()
        self.agents = self.root / "AGENTS.md"
        self.config = self.root / tool.CONFIG
        self.runtime = self.root / tool.RUNTIME
        self.env = os.environ.copy()
        self.env.pop("REA_PWNTOOLS_PYTHON", None)

    def run_switch(self, action, *, code=0, runner=None):
        result = subprocess.run([sys.executable, str(runner or self.bundle), action, "--project", str(self.root), "--json"],
                                capture_output=True, text=True, encoding="utf-8", env=self.env, timeout=25)
        self.assertEqual(result.returncode, code, result.stdout + result.stderr)
        return json.loads(result.stdout)

    @contextlib.contextmanager
    def mcp(self):
        config = tomllib.loads(self.config.read_text(encoding="utf-8"))["mcp_servers"][tool.SERVER]
        with subprocess.Popen([config["command"], *config["args"]], cwd=self.root, env=self.env, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8") as server:
            try:
                yield server
            finally:
                server.stdin.close()
                server.wait(timeout=10)

    def test_status_and_disable_are_readonly_for_fresh_projects(self):
        self.assertFalse(self.run_switch("status")["enabled"])
        self.assertFalse(self.run_switch("disable")["changed"])
        self.assertEqual(list(self.root.iterdir()), [])

    def test_on_off_restores_exact_existing_bytes_and_retains_launcher(self):
        self.agents.write_bytes(b"my rules\r\nno newline at end")
        self.config.parent.mkdir()
        self.config.write_bytes(b'# Name\r\nmodel = "existing"\r\n[mcp_servers.keep]\r\ncommand = "keep"')
        agents_before, config_before = self.agents.read_bytes(), self.config.read_bytes()
        enabled = self.run_switch("enable")
        self.assertTrue(enabled["changed"])
        self.assertEqual(enabled["tools"], list(artifact_mcp.BASE_TOOLS))
        self.assertFalse(self.run_switch("enable")["changed"])
        self.assertTrue(self.run_switch("disable", runner=self.runtime)["changed"])
        self.assertEqual(self.agents.read_bytes(), agents_before)
        self.assertEqual(self.config.read_bytes(), config_before)
        self.assertFalse(self.run_switch("disable", runner=self.runtime)["changed"])
        self.assertTrue(self.run_switch("enable", runner=self.runtime)["enabled"])

    def test_preserves_edits_outside_owned_blocks_and_other_skill_files(self):
        (self.root / "AGENTS.override.md").write_text("Override\n", encoding="utf-8")
        self.agents.write_text("Existing rules\n", encoding="utf-8")
        result = self.run_switch("enable")
        self.assertEqual(result["instruction_file"], "AGENTS.override.md")
        override = self.root / "AGENTS.override.md"
        with override.open("ab") as stream:
            stream.write(b"Later rules\n")
        with self.config.open("ab") as stream:
            stream.write(b'\n[mcp_servers.later]\ncommand = "other"\n')
        manual = self.root / next(iter(tool.SKILLS))
        manual = manual.with_name("personal-notes.md")
        manual.write_text("Retain these notes.", encoding="utf-8")
        self.run_switch("disable")
        self.assertEqual(override.read_text(encoding="utf-8"), "Override\nLater rules\n")
        self.assertEqual(self.agents.read_text(encoding="utf-8"), "Existing rules\n")
        self.assertEqual(tomllib.loads(self.config.read_text(encoding="utf-8"))["mcp_servers"], {"later": {"command": "other"}})
        self.assertTrue(manual.exists())

    def test_direct_edit_of_managed_content_blocks_disable(self):
        self.run_switch("enable")
        initial_config = self.config.read_bytes()
        skill = self.root / next(iter(tool.SKILLS))
        skill.write_bytes(skill.read_bytes() + b"\nUser change")
        result = self.run_switch("disable", code=3)
        self.assertIn("Managed skill", result["message"])
        self.assertEqual(initial_config, self.config.read_bytes())
        self.assertEqual(self.run_switch("status", code=3)["code"], "conflict")

    def test_adjacent_toml_key_inside_managed_table_is_preserved_as_conflict(self):
        self.run_switch("enable")
        with self.config.open("ab") as stream:
            stream.write(b'enabled = false\n')
        self.assertIn("adjacent TOML", self.run_switch("disable", code=3)["message"])
        self.assertIn(b"enabled = false", self.config.read_bytes())
        self.assertTrue(self.agents.exists())

    def test_no_overwrite_existing_exact_server_or_invalid_toml(self):
        self.config.parent.mkdir()
        for original in (b'[mcp_servers.codex-project-tools]\ncommand = "mine"\n', b'mcp_servers = 2\n', b'k = "invalid'):
            with self.subTest(config=original):
                self.config.write_bytes(original)
                self.assertEqual(self.run_switch("enable", code=3)["code"], "conflict")
                self.assertEqual(self.config.read_bytes(), original)
                self.assertFalse(self.agents.exists())

    def test_concurrent_enables_create_one_owned_transaction(self):
        command = [sys.executable, str(self.bundle), "enable", "--project", str(self.root), "--json"]
        children = [subprocess.Popen(command, env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for _ in range(3)]
        answers = []
        for child in children:
            with child:
                output, errors = child.communicate(timeout=25)
                self.assertEqual(child.returncode, 0, errors + output)
                answers.append(json.loads(output))
        self.assertEqual(sum(result["changed"] for result in answers), 1)
        self.assertEqual(self.agents.read_bytes().count(tool.markers("AGENTS.md")[0]), 1)

    def test_restore_interrupted_transaction_before_retry(self):
        self.run_switch("enable")
        with tool.locked(self.root):
            before, state = tool.load_state(self.root)
            changes = tool.owned_files(self.root, state)
            after = {key: state[key] for key in ("schema", "version", "runtime_sha256")}
            after["enabled"] = False
            changes[tool.STATE] = (before, tool.File(tool.json_bytes(after)))
            journal = [{"path": name, "before": old.pack() if old else None, "after": new.pack() if new else None}
                       for name, (old, new) in changes.items()]
            tool.write_file(self.root, tool.JOURNAL, tool.File(tool.json_bytes(journal)))
            first = journal[0]
            tool.write_file(self.root, first["path"], tool.File.unpack(first["after"]))
        self.assertEqual(self.run_switch("status", code=3)["code"], "recovery_required")
        self.assertTrue(self.run_switch("disable", runner=self.runtime)["changed"])
        self.assertFalse(self.agents.exists())
        self.assertFalse(self.config.exists())
        self.assertFalse((self.root / tool.JOURNAL).exists())

    def test_mcp_metadata_zip_hash_and_live_disable(self):
        self.run_switch("enable")
        payload = self.root / "test.zip"
        with zipfile.ZipFile(payload, "w") as archive:
            archive.writestr("example/file.txt", "abc")
            archive.writestr("../../no-extraction.txt", "never written")
        with self.mcp() as server:
            ready = ask(server, 1, "initialize", {"protocolVersion": "2025-06-18"})
            self.assertEqual(ready["serverInfo"]["name"], tool.SERVER)
            advertised = ask(server, 2, "tools/list")
            self.assertEqual([row["name"] for row in advertised["tools"]], list(artifact_mcp.BASE_TOOLS))
            def call(n, name, path):
                return ask(server, n, "tools/call", {"name": name, "arguments": {"path": path}})
            self.assertEqual(call(3, "artifact_type", "test.zip")["structuredContent"]["type"], "zip")
            self.assertEqual(call(4, "artifact_sha256", "test.zip")["structuredContent"]["sha256"], hashlib.sha256(payload.read_bytes()).hexdigest())
            listing = call(5, "zip_list", "test.zip")["structuredContent"]
            self.assertEqual(listing["total_entries"], 2)
            self.assertFalse((self.root.parent / "no-extraction.txt").exists())
            self.assertTrue(call(6, "artifact_type", "../outside.zip")["isError"])
            self.assertTrue(call(7, "artifact_type", ".codex/config.toml")["isError"])
            self.assertTrue(call(8, "not-a-registered-tool", "test.zip")["isError"])
            self.run_switch("disable", runner=self.runtime)
            self.assertEqual(ask(server, 9, "tools/list"), {"tools": []})
            self.assertTrue(call(10, "zip_list", "test.zip")["isError"])

    @unittest.skipUnless(os.name == "posix", "requires POSIX symlink without elevation")
    def test_symlink_escape_rejected(self):
        protected = self.root.parent / "unchanged.md"
        protected.write_text("keep", encoding="utf-8")
        self.agents.symlink_to(protected)
        self.assertEqual(self.run_switch("enable", code=3)["code"], "conflict")
        self.agents.unlink()
        self.run_switch("enable")
        (self.root / "outside.md").symlink_to(protected)
        with self.mcp() as server:
            answer = ask(server, 1, "tools/call", {"name": "artifact_sha256", "arguments": {"path": "outside.md"}})
            self.assertTrue(answer["isError"])
        self.assertEqual(protected.read_text(encoding="utf-8"), "keep")

    def test_standalone_bundle_builds_reproducibly(self):
        other = self.root / "another.pyz"
        self.assertEqual(hashlib.sha256(self.bundle.read_bytes()).hexdigest(), builder.build(other))


if __name__ == "__main__":
    unittest.main()
