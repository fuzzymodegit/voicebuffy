"""Local file bridge between Voice Buffy and the Buffy chat in Freebuff Desktop.

Both apps run on the same PC. They share a small folder:
  %APPDATA%\\Freebuff\\buffy-bridge\\
    request.json  VoiceBuffy -> Desktop  {"id", "text", "ts"}
    reply.json    Desktop -> VoiceBuffy  {"id", "text", "error", "ts"}
    commands\\     Desktop -> VoiceBuffy  {"id", "action", "text", "ts"}
No internet, no keys.
"""

from __future__ import annotations

import json
import os
import time
import uuid
from pathlib import Path


def bridge_dir() -> Path:
    base = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
    return Path(base) / "Freebuff" / "buffy-bridge"


def read_json(path: Path):
    try:
        with path.open("r", encoding="utf-8") as handle:
            return json.load(handle)
    except Exception:
        return None


def write_json(path: Path, value) -> bool:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(value), encoding="utf-8")
        os.replace(tmp, path)
        return True
    except Exception:
        return False


def reply_timeout() -> float:
    try:
        value = float(os.environ.get("BUFFY_BRIDGE_TIMEOUT", "120") or 120)
        return value if value > 0 else 120.0
    except ValueError:
        return 120.0


def send_request(text: str) -> str:
    """Ask the Buffy chat in Freebuff Desktop. Returns the request id."""
    request_id = f"{int(time.time() * 1000)}-{uuid.uuid4().hex[:8]}"
    ok = write_json(
        bridge_dir() / "request.json",
        {"id": request_id, "text": str(text)[:4000], "ts": int(time.time() * 1000)},
    )
    if not ok:
        raise OSError("Could not write the Buffy bridge request file.")
    return request_id


def clear_request(request_id: str) -> None:
    """Remove our request file so a late or restarted Desktop cannot answer it."""
    path = bridge_dir() / "request.json"
    current = read_json(path)
    if isinstance(current, dict) and current.get("id") == request_id:
        try:
            path.unlink()
        except Exception:
            pass


def wait_for_reply(request_id: str, timeout: float | None = None) -> dict | None:
    """Wait for the reply with this request id. Returns None after the timeout."""
    deadline = time.monotonic() + (reply_timeout() if timeout is None else timeout)
    path = bridge_dir() / "reply.json"
    while time.monotonic() < deadline:
        reply = read_json(path)
        if isinstance(reply, dict) and reply.get("id") == request_id:
            clear_request(request_id)
            return reply
        time.sleep(0.25)
    clear_request(request_id)
    return None


def read_commands() -> list[dict]:
    """Read control commands from Buffy (say / listen / stop), oldest first."""
    folder = bridge_dir() / "commands"
    try:
        paths = sorted(folder.glob("*.json"))
    except Exception:
        return []
    commands: list[dict] = []
    for path in paths[:30]:
        command = read_json(path)
        if isinstance(command, dict):
            command["_file"] = str(path)
            commands.append(command)
        else:
            try:
                path.unlink()
            except Exception:
                pass
    return commands


def finish_command(command: dict) -> None:
    """Remove a command file after VoiceBuffy has picked it up."""
    path = command.get("_file")
    if path:
        try:
            Path(path).unlink()
        except Exception:
            pass
