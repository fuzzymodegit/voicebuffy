"""Local file bridge between Voice Buffy and the Buffy chat in Freebuff Desktop.

Both apps run on the same PC. They share a small folder:
  %APPDATA%\\Freebuff\\buffy-bridge\\
    request.json  VoiceBuffy -> Desktop  {"id", "text", "ts"}
    reply.json    Desktop -> VoiceBuffy  {"id", "text", "error", "ts"}
    commands\\     Desktop -> VoiceBuffy  {"id", "action", "text", "ts"}
    status.json   Desktop heartbeat: what the Freebuff page is doing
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


def early_check_seconds() -> float:
    try:
        value = float(os.environ.get("BUFFY_BRIDGE_EARLY_CHECK", "4") or 4)
        return value if value > 0 else 4.0
    except ValueError:
        return 4.0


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


def desktop_status() -> dict | None:
    """The Freebuff page's latest heartbeat, or None if the patch is not running."""
    status = read_json(bridge_dir() / "status.json")
    return status if isinstance(status, dict) else None


def desktop_problem(status: dict | None, request_id: str) -> str | None:
    """A clear message when Freebuff cannot take this request yet. None means keep waiting."""
    if not isinstance(status, dict) or not status.get("at"):
        return (
            "Freebuff Desktop did not pick up your words. The Freebuff patch may not be running. "
            "Close Freebuff, run Install Buffy Voice.bat again, then open Freebuff Desktop on the Buffy chat."
        )
    try:
        age_ms = time.time() * 1000 - float(status.get("at") or 0)
    except (TypeError, ValueError):
        age_ms = 10_000_000.0
    if age_ms > 12000:
        return (
            "Freebuff Desktop stopped answering. Keep Freebuff Desktop open, "
            "then run Install Buffy Voice.bat again if this repeats."
        )
    taken = str(status.get("lastTakenId") or "")
    if taken != request_id:
        if not status.get("buffyChatOpen") or not status.get("composerFound"):
            return (
                "Open the Buffy chat in Freebuff Desktop first, "
                "then hold Space in VoiceBuffy and talk again."
            )
        if status.get("composerEmpty") is False:
            return (
                "The Buffy message box already has text. Send it or clear it, "
                "then hold Space in VoiceBuffy and talk again."
            )
        if str(status.get("state") or "") == "idle":
            return (
                "Freebuff Desktop is open, but it did not pick up your words. "
                "Close Freebuff completely, run Install Buffy Voice.bat again, then try again."
            )
        return None
    if str(status.get("lastEvent") or "") == "send-failed":
        detail = str(status.get("lastError") or "").strip()
        return "Freebuff could not send your words" + (": " + detail if detail else ".")
    return None


def wait_for_reply(request_id: str, timeout: float | None = None) -> dict | None:
    """Wait for the reply with this request id. Returns None after the timeout.

    If Freebuff clearly cannot take the request (patch not running, wrong chat,
    text already in the message box, send failed), returns a small error reply
    early so VoiceBuffy shows the reason instead of waiting two minutes.
    """
    deadline = time.monotonic() + (reply_timeout() if timeout is None else timeout)
    started = time.monotonic()
    path = bridge_dir() / "reply.json"
    while time.monotonic() < deadline:
        reply = read_json(path)
        if isinstance(reply, dict) and reply.get("id") == request_id:
            clear_request(request_id)
            return reply
        if time.monotonic() - started >= early_check_seconds():
            problem = desktop_problem(desktop_status(), request_id)
            if problem:
                clear_request(request_id)
                return {"id": request_id, "error": problem, "ts": int(time.time() * 1000)}
        time.sleep(0.25)
    problem = desktop_problem(desktop_status(), request_id)
    clear_request(request_id)
    if problem:
        return {"id": request_id, "error": problem, "ts": int(time.time() * 1000)}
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
