#!/usr/bin/env node
/* VoiceBuffy Link patch tool.
 *
 * Usage:
 *   node patch-voicebuffy.cjs install ["<VoiceBuffy folder>"] [--launch]
 *   node patch-voicebuffy.cjs restore ["<VoiceBuffy folder>"] [--launch]
 *
 * It makes VoiceBuffy talk to the Buffy chat in Freebuff Desktop on the same
 * PC. It keeps clean backups in <VoiceBuffy folder>\.buffy-link-backup so
 * "restore" can put everything back.
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const HERE = __dirname
const MARK = 'Buffy Link patch'
const BACKUP_DIR_NAME = '.buffy-link-backup'
const BACKED_UP = ['app.py', 'buffy_reply.py', 'speech_io.py']
const PATCH_ADDED = ['buffy_bridge.py']
const PACKAGE_FILES = ['buffy_reply.py', 'speech_io.py', 'buffy_bridge.py']

function fail(message) {
  console.error('\nERROR: ' + message)
  process.exit(1)
}

function isVbDir(dir) {
  return (
    !!dir &&
    fs.existsSync(path.join(dir, 'app.py')) &&
    fs.existsSync(path.join(dir, 'buffy_reply.py')) &&
    fs.existsSync(path.join(dir, 'speech_io.py'))
  )
}

function findVoiceBuffy(folderArg) {
  const candidates = []
  if (folderArg) candidates.push(path.resolve(folderArg))
  const local = process.env.LOCALAPPDATA || ''
  if (local) {
    candidates.push(path.join(local, 'Programs', 'VoiceBuffy'))
    candidates.push(path.join(local, 'Programs', 'voicebuffy'))
    candidates.push(path.join(local, 'VoiceBuffy'))
    try {
      for (const entry of fs.readdirSync(path.join(local, 'Programs'), { withFileTypes: true })) {
        if (entry.isDirectory()) candidates.push(path.join(local, 'Programs', entry.name))
      }
    } catch {}
  }
  return candidates.find(isVbDir) || null
}

const APP_PATCHES = [
  {
    name: 'state setup check',
    old: `    def _set_state(self, state: str) -> None:
        if state == "IDLE" and not self.settings.api_key:
            state = "SETUP"
        self._state = state`,
    new: `    def _set_state(self, state: str) -> None:
        # Buffy Link patch: no API key is needed when talking through Freebuff Desktop.
        self._state = state`,
  },
  {
    name: 'setup banner',
    old: `    def _update_info(self) -> None:
        if not self.settings.api_key:
            self.info_label.configure(
                text="Setup needed: open Settings and add your Freebuff API key.",
                fg="#FFD27A",
            )
            return
        voice_text = self._last_engine_label or self._configured_voice_text()
        self.info_label.configure(
            text=(
                f"Voice: {voice_text}\\n"
                f"Reply: Freebuff API - {self.settings.model}"
            ),
            fg=MUTED,
        )`,
    new: `    def _update_info(self) -> None:
        voice_text = self._last_engine_label or self._configured_voice_text()
        self.info_label.configure(
            text=(
                f"Voice: {voice_text}\\n"
                f"Reply: Buffy in Freebuff Desktop"
            ),
            fg=MUTED,
        )`,
  },
  {
    name: 'push-to-talk key check',
    old: `        if self._state in ("LISTENING", "THINKING"):
            return
        if not self.settings.api_key:
            self._open_settings()
            return
        if self._state == "SPEAKING":`,
    new: `        if self._state in ("LISTENING", "THINKING"):
            return
        if self._state == "SPEAKING":`,
  },
  {
    name: 'first run welcome',
    old: `    def _first_run(self) -> None:
        if not self.settings.api_key and not self._closing:
            self._add_note("Welcome. Add your Freebuff API key in Settings to start.")
            self._open_settings()`,
    new: `    def _first_run(self) -> None:
        if not self._closing:
            self._add_note("Connected to Buffy in Freebuff Desktop. Hold Space to talk.")`,
  },
  {
    name: 'bridge startup hook',
    old: `        self.root.after(350, self._first_run)
        self.root.after(100, self._focus_root)`,
    new: `        self.root.after(350, self._first_run)
        self.root.after(100, self._focus_root)
        # Buffy Link patch: listen for commands from Buffy (say / listen / stop).
        self._bridge_pending = []
        self.root.after(400, self._poll_bridge)`,
  },
  {
    name: 'bridge methods',
    old: `    def _poll_events(self) -> None:
        if self._closing:
            return`,
    new: `    # ------------------------------------------------------------------
    # Buffy Link patch: commands from Buffy in Freebuff Desktop
    # ------------------------------------------------------------------

    def _poll_bridge(self) -> None:
        if self._closing:
            return
        try:
            from buffy_bridge import finish_command, read_commands

            for command in read_commands():
                finish_command(command)
                try:
                    age_ms = time.time() * 1000 - float(command.get("ts") or 0)
                except (TypeError, ValueError):
                    age_ms = 0.0
                if age_ms > 60000:
                    continue
                action = str(command.get("action") or "")
                text = str(command.get("text") or "").strip()
                if action == "stop":
                    self._cancel_current()
                elif action in ("say", "listen"):
                    if action == "say" and not text:
                        continue
                    self._bridge_pending.append((action, text, age_ms))
            # Commands that come with a reply wait until VoiceBuffy finishes speaking it.
            while (
                self._bridge_pending
                and self._state == "IDLE"
                and not self._settings_open()
            ):
                action, text, age_ms = self._bridge_pending.pop(0)
                if age_ms > 60000:
                    continue
                if action == "say":
                    self._bridge_say(text[:2000])
                    break
                if action == "listen":
                    self._bridge_listen()
                    break
        except Exception:
            logging.exception("VoiceBuffy bridge command failed")
        if not self._closing:
            try:
                self.root.after(400, self._poll_bridge)
            except tk.TclError:
                pass

    def _bridge_say(self, text: str) -> None:
        """Buffy asked VoiceBuffy to speak this text in the chosen voice."""
        cancel = threading.Event()
        self._cancel_event = cancel
        turn_id = self._turn_id

        def worker() -> None:
            self._queue.put(("reply", turn_id, text))
            self._queue.put(("speaking", turn_id, None))
            try:
                self.speaker.speak(
                    text,
                    cancel_event=cancel,
                    on_engine=lambda label: self._queue.put(("engine", turn_id, label)),
                )
            except Exception as exc:
                if not cancel.is_set():
                    self._queue.put(
                        ("error", turn_id, f"Buffy's line is on screen, but I could not speak it. {exc}")
                    )
                return
            if not cancel.is_set() and turn_id == self._turn_id:
                self._queue.put(("done", turn_id, None))

        threading.Thread(target=worker, name="bridge-say", daemon=True).start()

    def _bridge_listen(self) -> None:
        """Buffy asked VoiceBuffy to listen. Recording stops by itself after the user speaks."""
        self._cancel_event = threading.Event()
        self._stop_recording = threading.Event()
        self._stop_recording.auto_silence = True  # type: ignore[attr-defined]
        self._turn_id += 1
        turn_id = self._turn_id
        self._set_state("LISTENING")
        threading.Thread(
            target=self._turn_worker,
            args=(turn_id, self._cancel_event, self._stop_recording),
            name=f"bridge-listen-{turn_id}",
            daemon=True,
        ).start()

    def _poll_events(self) -> None:
        if self._closing:
            return`,
  },
]

function backupPath(vbDir) {
  return path.join(vbDir, BACKUP_DIR_NAME)
}

function restoreFiles(vbDir) {
  const backup = backupPath(vbDir)
  for (const name of BACKED_UP) {
    const saved = path.join(backup, name)
    if (fs.existsSync(saved)) fs.copyFileSync(saved, path.join(vbDir, name))
  }
  for (const name of PATCH_ADDED) {
    try {
      fs.rmSync(path.join(vbDir, name), { force: true })
    } catch {}
  }
  try {
    fs.rmSync(backup, { recursive: true, force: true })
  } catch {}
}

function launchVoiceBuffy(vbDir) {
  if (process.platform !== 'win32') return
  const exe = ['pythonw.exe', 'python.exe']
    .map((name) => path.join(vbDir, 'python', name))
    .find((candidate) => fs.existsSync(candidate))
  if (!exe) {
    console.log('Open VoiceBuffy yourself.')
    return
  }
  try {
    const child = spawn(exe, [path.join(vbDir, 'app.py')], { cwd: vbDir, detached: true, stdio: 'ignore' })
    child.unref()
    console.log('VoiceBuffy is starting...')
  } catch {
    console.log('Open VoiceBuffy yourself.')
  }
}

function install(vbDir, doLaunch) {
  for (const name of PACKAGE_FILES) {
    if (!fs.existsSync(path.join(HERE, name))) fail(name + ' is missing next to patch-voicebuffy.cjs.')
  }
  const backup = backupPath(vbDir)
  const appPath = path.join(vbDir, 'app.py')
  const original = fs.readFileSync(appPath, 'utf8')

  if (fs.existsSync(backup)) {
    console.log('VoiceBuffy Link is already installed. Rebuilding it from the clean backup...')
    restoreFiles(vbDir)
  }
  fs.mkdirSync(backup, { recursive: true })
  for (const name of BACKED_UP) {
    fs.copyFileSync(path.join(vbDir, name), path.join(backup, name))
  }
  console.log('Saved clean backups of the VoiceBuffy files.')

  let source = fs.readFileSync(appPath, 'utf8')
  for (const patch of APP_PATCHES) {
    if (!source.includes(patch.old)) {
      restoreFiles(vbDir)
      fail(
        'This VoiceBuffy version is not supported (' +
          patch.name +
          ' not found).\nInstall VoiceBuffy again from the same download, then run this patch again.'
      )
    }
    source = source.replace(patch.old, patch.new)
  }
  fs.writeFileSync(appPath, source, 'utf8')
  for (const name of PACKAGE_FILES) {
    fs.copyFileSync(path.join(HERE, name), path.join(vbDir, name))
  }
  console.log('\nOK: VoiceBuffy Link is installed. VoiceBuffy now talks through Freebuff Desktop.')
  if (doLaunch) launchVoiceBuffy(vbDir)
}

function restore(vbDir, doLaunch) {
  if (!fs.existsSync(backupPath(vbDir))) {
    console.log('VoiceBuffy Link is not installed. Nothing to remove.')
    if (doLaunch) launchVoiceBuffy(vbDir)
    return
  }
  restoreFiles(vbDir)
  console.log('\nOK: VoiceBuffy Link was removed. VoiceBuffy is back to its clean copy.')
  if (doLaunch) launchVoiceBuffy(vbDir)
}

function main() {
  const args = process.argv.slice(2)
  const command = (args[0] || '').toLowerCase()
  const doLaunch = args.includes('--launch')
  const folder = args.slice(1).find((arg) => !arg.startsWith('--'))
  const vbDir = findVoiceBuffy(folder)
  if (!vbDir) {
    fail(
      'VoiceBuffy was not found.\nInstall VoiceBuffy first, or tell me where you installed it.\nLooked in: ' +
        path.join(process.env.LOCALAPPDATA || '%LOCALAPPDATA%', 'Programs', 'VoiceBuffy')
    )
  }
  if (command === 'install') install(vbDir, doLaunch)
  else if (command === 'restore') restore(vbDir, doLaunch)
  else {
    console.log('Usage: node patch-voicebuffy.cjs install|restore ["<VoiceBuffy folder>"] [--launch]')
    process.exitCode = 1
  }
}

try {
  main()
} catch (error) {
  fail(error && error.message ? error.message : String(error))
}
