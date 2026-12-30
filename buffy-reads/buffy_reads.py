"""Buffy Reads Aloud: speak copied text with the Sol voice.

Use it with Freebuff Desktop: copy Buffy's reply (the Copy button, or select
the text and press Ctrl+C). This small window speaks it aloud.

It uses the Sol voice files and the private Python that VoiceBuffy installed
in %LOCALAPPDATA%\\Programs\\VoiceBuffy. Start it with "Buffy Reads.bat".
"""

from __future__ import annotations

import logging
import os
import queue
import sys
import threading
from pathlib import Path

POLL_MS = 400
MIN_CHARS = 2
VOICEBUFFY_DIR = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "VoiceBuffy"


class Reader:
    """One utterance at a time. A new copy stops the old one and speaks the new text."""

    def __init__(self, speaker, events: "queue.Queue[tuple[str, str]]"):
        self.speaker = speaker
        self.events = events
        self._lock = threading.Lock()
        self._cancel: threading.Event | None = None
        self._thread: threading.Thread | None = None

    def speak(self, text: str) -> None:
        with self._lock:
            if self._cancel is not None:
                self._cancel.set()
            cancel = threading.Event()
            self._cancel = cancel
            self._thread = threading.Thread(target=self._run, args=(text, cancel), daemon=True)
            self.events.put(("status", "Reading aloud..."))
            self.speaker.interrupt()
            self._thread.start()

    def stop(self) -> None:
        with self._lock:
            if self._cancel is not None:
                self._cancel.set()
            self.events.put(("status", "Stopped."))
            self.speaker.interrupt()

    def _run(self, text: str, cancel: threading.Event) -> None:
        try:
            voice = self.speaker.speak(
                text,
                cancel_event=cancel,
                on_engine=lambda label: self.events.put(("status", f"Reading aloud with {label}...")),
            )
        except Exception as exc:  # VoiceError or anything unexpected: show it, do not crash
            if not cancel.is_set():
                logging.exception("Could not read the text aloud")
                self.events.put(("status", str(exc) or "Could not read the text aloud."))
            return
        if cancel.is_set():
            return
        self.events.put(("status", f"Done. Spoken with {voice}." if voice else "Done."))


def new_clipboard_text(previous: str, current: str | None) -> str | None:
    """Return the text to speak when the clipboard changed to new, useful text."""
    if current is None:
        return None
    text = current.replace("\x00", "").strip()
    if len(text) < MIN_CHARS or text == previous:
        return None
    return text


def read_clipboard(root) -> str:
    """Clipboard text, or "" when the clipboard holds no text."""
    for kind in ("UTF8_STRING", "STRING"):
        try:
            return root.clipboard_get(type=kind) or ""
        except Exception:
            continue
    return ""


def _load_voicebuffy_modules():
    """Import sol_voice and settings from the VoiceBuffy folder."""
    for folder in (Path(__file__).resolve().parent, VOICEBUFFY_DIR):
        if (folder / "sol_voice.py").is_file() and str(folder) not in sys.path:
            sys.path.insert(0, str(folder))
    import settings  # type: ignore
    import sol_voice  # type: ignore

    return sol_voice, settings


def run_gui() -> int:
    import tkinter as tk

    bg = "#15130F"
    panel = "#242019"
    fg = "#F5EFE4"
    muted = "#BFB39E"
    amber = "#F0A830"

    root = tk.Tk()
    root.title("Buffy Reads Aloud")
    root.configure(bg=bg)
    root.geometry("440x230")
    root.minsize(440, 230)

    try:
        sol_voice, settings = _load_voicebuffy_modules()
    except Exception as exc:
        logging.exception("Voice Buffy files were not found")
        message = (
            "Buffy Reads Aloud needs the Voice Buffy voice files.\n\n"
            "Run VoiceBuffy-Setup.exe again, then start Buffy Reads again.\n\n"
            f"Details: {exc}"
        )
        tk.Label(root, text=message, bg=bg, fg=fg, justify="left", wraplength=400).pack(padx=18, pady=18)
        tk.Button(root, text="Quit", command=root.destroy, bg=amber, fg="#1B1408", relief="flat", padx=18, pady=6).pack(pady=(0, 14))
        root.mainloop()
        return 1

    events: "queue.Queue[tuple[str, str]]" = queue.Queue()

    header = tk.Frame(root, bg=bg)
    header.pack(fill="x", padx=18, pady=(14, 4))
    tk.Label(header, text="Buffy Reads Aloud", font=("Segoe UI", 15, "bold"), bg=bg, fg=fg).pack(anchor="w")
    tk.Label(
        header,
        text=(
            "Copy Buffy's reply: click its Copy button, or select the text and press Ctrl+C.\n"
            "This window reads it aloud in the Sol voice."
        ),
        font=("Segoe UI", 9),
        bg=bg,
        fg=muted,
        justify="left",
        wraplength=404,
    ).pack(anchor="w", pady=(3, 0))

    status_var = tk.StringVar(value="Ready. Waiting for you to copy a reply.")
    status = tk.Label(
        root,
        textvariable=status_var,
        font=("Segoe UI", 10),
        bg=panel,
        fg=amber,
        anchor="w",
        justify="left",
        wraplength=396,
        padx=10,
        pady=8,
    )
    status.pack(fill="x", padx=18, pady=(8, 10))

    try:
        speaker = sol_voice.Speaker(settings.load_settings())
    except Exception as exc:
        status_var.set(f"Could not load the voice: {exc}")
        speaker = None
    reader = Reader(speaker, events) if speaker is not None else None

    buttons = tk.Frame(root, bg=bg)
    buttons.pack(fill="x", padx=18, pady=(0, 12))

    def stop_speaking() -> None:
        if reader is not None:
            reader.stop()

    def read_now() -> None:
        if reader is None:
            return
        text = read_clipboard(root).strip()
        if len(text) < MIN_CHARS:
            status_var.set("There is no text in the clipboard. Copy Buffy's reply first.")
            return
        reader.speak(text)

    def quit_app() -> None:
        if reader is not None:
            reader.stop()
        root.destroy()

    def make_button(parent, text: str, command, primary: bool = False):
        return tk.Button(
            parent,
            text=text,
            command=command,
            font=("Segoe UI", 10, "bold" if primary else "normal"),
            bg=amber if primary else panel,
            fg="#1B1408" if primary else fg,
            activebackground="#FFC45C" if primary else "#332C22",
            activeforeground="#1B1408" if primary else fg,
            relief="flat",
            bd=0,
            padx=14,
            pady=7,
            cursor="hand2",
        )

    make_button(buttons, "Read clipboard now", read_now, primary=True).pack(side="left")
    make_button(buttons, "Stop speaking", stop_speaking).pack(side="left", padx=(8, 0))
    make_button(buttons, "Quit", quit_app).pack(side="right")

    state = {"last": read_clipboard(root).replace("\x00", "").strip()}

    def drain_events() -> None:
        try:
            while True:
                kind, message = events.get_nowait()
                if kind == "status":
                    status_var.set(message)
        except queue.Empty:
            pass
        root.after(100, drain_events)

    def poll_clipboard() -> None:
        current = read_clipboard(root)
        text = new_clipboard_text(state["last"], current)
        state["last"] = current.replace("\x00", "").strip()
        if text is not None and reader is not None:
            reader.speak(text)
        root.after(POLL_MS, poll_clipboard)

    root.protocol("WM_DELETE_WINDOW", quit_app)
    root.after(100, drain_events)
    root.after(POLL_MS, poll_clipboard)
    root.mainloop()
    return 0


def main() -> int:
    log_path = Path(__file__).resolve().parent / "buffy-reads.log"
    try:
        logging.basicConfig(
            filename=str(log_path),
            level=logging.INFO,
            format="%(asctime)s %(levelname)s %(message)s",
        )
    except OSError:
        pass
    try:
        return run_gui()
    except Exception:
        logging.exception("Buffy Reads Aloud stopped with an error")
        return 1


if __name__ == "__main__":
    sys.exit(main())
