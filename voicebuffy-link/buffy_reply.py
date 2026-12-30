"""Get Buffy's reply from the Buffy chat in Freebuff Desktop (local bridge)."""

from __future__ import annotations

from typing import Any

import buffy_bridge
import settings as app_settings


SYSTEM_PROMPT = """You are Buffy, a warm, capable personal assistant.
The user is talking to you by voice. Your answer will be read aloud.
Reply in the user's language. Keep it short and natural for speech: usually one to three sentences.
Use plain text only. Do not use markdown, bullet lists, emojis, tables, or code blocks unless the user asks for them.
If you are not sure about something, say so briefly. Do not pretend you did an action you cannot do.
"""


class ReplyError(Exception):
    """A reply could not be fetched. The message is safe to show to the user."""


def get_buffy_reply(messages: list[dict[str, str]], settings: Any | None = None) -> str:
    """Send the last user words to the Buffy chat and wait for her reply."""
    last_user = None
    for item in reversed(messages):
        if item.get("role") == "user" and str(item.get("content") or "").strip():
            last_user = item
            break
    if last_user is None:
        raise ReplyError("There is nothing to send to Buffy.")

    try:
        request_id = buffy_bridge.send_request(str(last_user["content"]))
    except OSError as exc:
        raise ReplyError(
            "VoiceBuffy could not reach Buffy Desktop. Keep Freebuff Desktop open, then try again."
        ) from exc

    reply = buffy_bridge.wait_for_reply(request_id)
    if reply is None:
        raise ReplyError(
            "Buffy did not answer. Keep Freebuff Desktop open on the Buffy chat, then hold Space and try again."
        )

    error = str(reply.get("error") or "").strip()
    if error:
        raise ReplyError(error)
    text = str(reply.get("text") or "").strip()
    if not text:
        raise ReplyError("Buffy sent an empty reply. Try again.")
    return text
