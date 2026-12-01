from __future__ import annotations

import contextlib
import hashlib
import json
import os
import platform
import selectors
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import zipfile
from dataclasses import dataclass
from pathlib import Path

from project_tools import JOURNAL, LIMIT, SERVER, VERSION, ProjectError, load_state, locked, read_file, safe_path

BASE_TOOLS = ("artifact_type", "artifact_sha256", "zip_list")
TOOL_NAMES = (*BASE_TOOLS, "elf_layout_summary")
MCP_VERSION = "2025-06-18"
MCP_VERSIONS = ("2024-11-05", "2025-03-26", MCP_VERSION, "2025-11-25")
REA_VERSION = "6.7.0"
REA_TOOL = "inspect_binary_layout"
REA_CATALOG_LIMIT = 4 * 1024 * 1024
MAX_ARTIFACT = 64 * 1024 * 1024
MAX_LINE = 2 * 1024 * 1024
MAX_ZIP_ENTRIES = 200


@contextlib.contextmanager
def artifact(root: Path, relative: str):
    parts = relative.split("/")
    if (not relative or len(relative) > 4096 or "\\" in relative or ":" in relative
            or any(ord(char) < 32 for char in relative)
            or any(part in ("", ".", "..") for part in parts)
            or any(part in (".git", ".codex", ".agents", ".ssh") for part in parts)):
        raise ProjectError("Use a relative path to a regular project artifact.")
    read_flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
    if os.name == "posix":
        directory = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            for part in parts[:-1]:
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
                os.close(directory)
                directory = child
            fd = os.open(parts[-1], read_flags, dir_fd=directory)
        finally:
            os.close(directory)
    else:
        fd = os.open(safe_path(root, relative), read_flags)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_ARTIFACT:
            raise ProjectError("The artifact must be a regular file no larger than 64 MiB.")
        yield stream, info.st_size


def file_kind(header: bytes) -> str:
    if header.startswith(b"\x7fELF"):
        return "elf"
    if header.startswith((b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08")):
        return "zip"
    if header[:2] == b"MZ":
        return "mz"
    if header.startswith(b"%PDF-"):
        return "pdf"
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if header.startswith(b"\x1f\x8b"):
        return "gzip"
    return "empty" if not header else "unknown"


def zip_listing(stream) -> dict:
    with zipfile.ZipFile(stream) as archive:
        entries = archive.infolist()
        return {"total_entries": len(entries), "truncated": len(entries) > MAX_ZIP_ENTRIES,
                "entries": [{"name": x.filename[:512], "name_truncated": len(x.filename) > 512,
                             "bytes": x.file_size, "directory": x.is_dir()} for x in entries[:MAX_ZIP_ENTRIES]]}


@dataclass(frozen=True)
class Rea:
    command: str
    python: str
    search_path: str

    def env(self, temporary: Path) -> dict:
        return {"PATH": self.search_path, "HOME": str(temporary), "TMPDIR": str(temporary),
                "XDG_CONFIG_HOME": str(temporary / "config"), "XDG_CACHE_HOME": str(temporary / "cache"),
                "XDG_DATA_HOME": str(temporary / "data"), "REA_PWNTOOLS_PYTHON": self.python,
                "LANG": "C.UTF-8"}


class ReaSession:
    def __init__(self, process):
        self.process = process
        self.buffer = b""
        self.request_id = 0

    def send(self, message):
        self.process.stdin.write((json.dumps({"jsonrpc": "2.0", **message}) + "\n").encode("utf-8"))
        self.process.stdin.flush()

    def request(self, method, params, timeout=5, limit=MAX_LINE):
        self.request_id += 1
        self.send({"id": self.request_id, "method": method, "params": params})
        deadline = time.monotonic() + timeout
        with selectors.DefaultSelector() as selector:
            selector.register(self.process.stdout, selectors.EVENT_READ)
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise ProjectError("REA did not reply before the timeout.")
                if b"\n" in self.buffer:
                    line, self.buffer = self.buffer.split(b"\n", 1)
                    message = json.loads(line)
                    if isinstance(message, dict) and message.get("id") == self.request_id:
                        result = message.get("result")
                        if not isinstance(result, dict) or "error" in message:
                            raise ProjectError("REA rejected the static inspection request.")
                        return result
                    continue
                if not selector.select(remaining):
                    raise ProjectError("REA did not reply before the timeout.")
                chunk = os.read(self.process.stdout.fileno(), 65536)
                if not chunk or len(self.buffer) + len(chunk) > limit:
                    raise ProjectError("REA ended the session or exceeded the reply size limit.")
                self.buffer += chunk


@contextlib.contextmanager
def rea_session(rea: Rea, temporary: Path):
    child = subprocess.Popen([rea.command, "mcp"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, cwd=temporary, env=rea.env(temporary), start_new_session=True)
    try:
        session = ReaSession(child)
        hello = session.request("initialize", {"protocolVersion": MCP_VERSION, "capabilities": {},
                                                 "clientInfo": {"name": SERVER, "version": VERSION}})
        if hello.get("serverInfo", {}).get("version") != REA_VERSION:
            raise ProjectError(f"The available REA server is not version {REA_VERSION}.")
        session.send({"method": "notifications/initialized"})
        yield session
    finally:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(child.pid, signal.SIGKILL)
        child.wait(timeout=5)
        child.stdin.close()
        child.stdout.close()


def discover_rea(root: Path) -> tuple[Rea | None, str]:
    if sys.platform != "linux" or platform.machine().lower() not in ("x86_64", "amd64"):
        return None, "REA ELF layout requires Linux x86-64."
    path_dirs = []
    for entry in os.get_exec_path():
        path = Path(entry)
        if path.is_absolute() and not path.resolve().is_relative_to(root):
            path_dirs.append(str(path.resolve()))
    search_path = os.pathsep.join(path_dirs)
    command = shutil.which("rea", path=search_path) if path_dirs else None
    if command is None or Path(command).resolve().is_relative_to(root):
        return None, f"REA {REA_VERSION} is unavailable on the host PATH."
    python = Path(os.environ.get("REA_PWNTOOLS_PYTHON", ""))
    if (not python.is_absolute() or python.is_relative_to(root) or python.resolve().is_relative_to(root)
            or not python.is_file() or not os.access(python, os.X_OK)):
        return None, "Set REA_PWNTOOLS_PYTHON to the absolute path of the REA Python environment outside the project."
    rea = Rea(command, str(python), search_path)
    probe = ("from importlib.metadata import version\n"
             "import pwnlib, elftools, unicorn\n"
             "assert (version('pwntools'), version('pyelftools'), version('unicorn')) == ('4.15.0', '0.33', '2.1.2')\n")
    try:
        with tempfile.TemporaryDirectory(prefix="cpt-rea-") as directory:
            temporary = Path(directory)
            result = subprocess.run([rea.python, "-I", "-c", probe], cwd=temporary, env=rea.env(temporary),
                                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                    timeout=5, check=False)
            if result.returncode != 0:
                return None, "REA requires pwntools 4.15.0, pyelftools 0.33 and Unicorn 2.1.2 in that Python environment."
            with rea_session(rea, temporary) as session:
                tools = session.request("tools/list", {}, limit=REA_CATALOG_LIMIT).get("tools", [])
                if not any(isinstance(tool, dict) and tool.get("name") == REA_TOOL for tool in tools):
                    return None, "REA did not advertise its offline layout tool."
    except (OSError, ValueError, ProjectError, subprocess.SubprocessError) as exc:
        if isinstance(exc, ProjectError):
            return None, str(exc)
        return None, f"REA {REA_VERSION} did not pass the local protocol and dependency check."
    return rea, f"REA {REA_VERSION} offline ELF layout is available."


def layout_summary(rea: Rea, stream) -> dict:
    header = stream.read(64)
    if (len(header) != 64 or header[:6] != b"\x7fELF\x02\x01" or header[18:20] != b"\x3e\x00"
            or header[16:18] not in (b"\x01\x00", b"\x02\x00", b"\x03\x00")):
        raise ProjectError("REA layout requires a little-endian x86-64 ELF object, executable or shared library.")
    with tempfile.TemporaryDirectory(prefix="cpt-elf-") as directory:
        temporary = Path(directory)
        snapshot = temporary / "artifact.elf"
        stream.seek(0)
        data = stream.read(MAX_ARTIFACT + 1)
        if len(data) > MAX_ARTIFACT:
            raise ProjectError("The artifact grew past its size limit.")
        snapshot.write_bytes(data)
        with rea_session(rea, temporary) as session:
            reply = session.request("tools/call", {"name": REA_TOOL, "arguments": {"path": str(snapshot), "detail": "summary"}}, timeout=25)
    if reply.get("isError"):
        raise ProjectError("REA could not decode this ELF artifact.")
    candidates = [reply.get("structuredContent")]
    for item in reply.get("content", []):
        if isinstance(item, dict) and item.get("type") == "text" and isinstance(item.get("text"), str):
            with contextlib.suppress(ValueError):
                candidates.append(json.loads(item["text"]))
    for item in candidates:
        if not isinstance(item, dict):
            continue
        normalized = item.get("normalized_result", item)
        summary = normalized.get("summary") if isinstance(normalized, dict) else None
        if not isinstance(summary, dict) or summary.get("format") != "elf":
            continue
        counts = summary.get("counts", {})
        keys = ("sections", "segments", "symbols", "relocations")
        if (not isinstance(counts, dict) or any(type(counts.get(key)) is not int or counts[key] < 0 for key in keys)
                or summary.get("image_type") not in ("ET_EXEC", "ET_DYN", "ET_REL")):
            continue
        return {"format": "elf", "architecture": "x86-64", "image_type": summary["image_type"],
                "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(), "counts": {key: counts[key] for key in keys},
                "provider": f"REA {REA_VERSION}"}
    raise ProjectError("REA returned an unrecognized layout summary.")


def descriptions(rea: Rea | None) -> list[dict]:
    text = {"artifact_type": "Identify an explicitly selected project artifact by header bytes.",
            "artifact_sha256": "Compute SHA-256 for an explicitly selected project artifact.",
            "zip_list": "List names and sizes in a project ZIP file without extracting it.",
            "elf_layout_summary": "Summarize structural counts in a local x86-64 ELF artifact using the offline REA provider."}
    names = TOOL_NAMES if rea else BASE_TOOLS
    return [{"name": name, "description": text[name], "annotations": {"readOnlyHint": True, "openWorldHint": False},
             "inputSchema": {"type": "object", "properties": {"path": {"type": "string", "description": "Path relative to this project"}},
                             "required": ["path"], "additionalProperties": False}} for name in names]


def call(root: Path, rea: Rea | None, params: dict) -> dict:
    name, args = params.get("name"), params.get("arguments")
    if name not in (TOOL_NAMES if rea else BASE_TOOLS):
        raise ProjectError("The tool is not available for this project.")
    if not isinstance(args, dict) or set(args) != {"path"} or not isinstance(args["path"], str):
        raise ProjectError("Specify one relative artifact path.")
    with artifact(root, args["path"]) as (stream, size):
        result = {"path": args["path"], "bytes": size}
        if name == "artifact_type":
            result["type"] = file_kind(stream.read(64))
        elif name == "artifact_sha256":
            hasher = hashlib.sha256()
            read = 0
            while chunk := stream.read(1024 * 1024):
                read += len(chunk)
                if read > MAX_ARTIFACT:
                    raise ProjectError("The artifact grew past its size limit.")
                hasher.update(chunk)
            result.update(bytes=read, sha256=hasher.hexdigest())
        elif name == "zip_list":
            result.update(zip_listing(stream))
        else:
            result.update(layout_summary(rea, stream))
        return result


def available(root: Path) -> bool:
    if read_file(root, JOURNAL, 32 * LIMIT) is not None:
        return False
    return load_state(root)[1]["enabled"]


def serve(root: Path) -> int:
    rea = None
    checked = False
    while raw := sys.stdin.buffer.readline(MAX_LINE + 1):
        if len(raw) > MAX_LINE:
            return 2
        request_id = None
        try:
            message = json.loads(raw)
            if not isinstance(message, dict) or message.get("jsonrpc") != "2.0" or not isinstance(message.get("method"), str):
                raise ValueError("invalid request")
            if "id" not in message:
                continue
            request_id = message["id"]
            method, params = message["method"], message.get("params", {})
            if not isinstance(params, dict):
                raise ValueError("invalid params")
            if method == "initialize":
                wanted = params.get("protocolVersion")
                result = {"protocolVersion": wanted if wanted in MCP_VERSIONS else MCP_VERSION,
                          "capabilities": {"tools": {}}, "serverInfo": {"name": SERVER, "version": VERSION}}
            elif method == "ping":
                result = {}
            elif method in ("tools/list", "tools/call"):
                with locked(root):
                    enabled = available(root)
                    if enabled and not checked:
                        rea, _ = discover_rea(root)
                        checked = True
                    if method == "tools/list":
                        result = {"tools": descriptions(rea) if enabled else []}
                    elif enabled:
                        content = call(root, rea, params)
                        result = {"content": [{"type": "text", "text": json.dumps(content, ensure_ascii=True)}],
                                  "structuredContent": content}
                    else:
                        raise ProjectError("Project tools are disabled.")
            else:
                response = {"error": {"code": -32601, "message": "Method not found"}}
                result = None
            if result is not None:
                response = {"result": result}
        except (ProjectError, OSError, zipfile.BadZipFile, subprocess.SubprocessError) as exc:
            detail = str(exc) if isinstance(exc, ProjectError) else "Unable to read the requested artifact or layout."
            response = {"result": {"isError": True, "content": [{"type": "text", "text": detail}]}}
        except (TypeError, ValueError, UnicodeError, AttributeError, RecursionError):
            response = {"error": {"code": -32600, "message": "Invalid request"}}
        print(json.dumps({"jsonrpc": "2.0", "id": request_id, **response}, ensure_ascii=True), flush=True)
    return 0
