/* ==== Buffy Voice bridge (main) v2 ==== */
/* Local file bridge between Freebuff Desktop and Voice Buffy (same PC).
 * Appended to electron/main.cjs by patch.cjs. No network, no keys.
 * Folder: %APPDATA%\Freebuff\buffy-bridge\
 *   request.json  VoiceBuffy -> Desktop  { id, text, ts }
 *   reply.json    Desktop -> VoiceBuffy  { id, text, error, ts }
 *   commands\     Desktop -> VoiceBuffy  { id, action, text, ts } (one file each)
 *   status.json   Desktop -> VoiceBuffy  heartbeat + what the page is doing
 *   log.txt       short event log for support
 */
;(() => {
  try {
    const bridgeFs = require('node:fs')
    const bridgePath = require('node:path')
    const bridgeOs = require('node:os')
    const bridgeCrypto = require('node:crypto')
    const appData = process.env.APPDATA || bridgePath.join(bridgeOs.homedir(), 'AppData', 'Roaming')
    const folder = bridgePath.join(appData, 'Freebuff', 'buffy-bridge')
    const fileOf = (name) => bridgePath.join(folder, name)

    const logLine = (message) => {
      try {
        bridgeFs.mkdirSync(folder, { recursive: true })
        const target = fileOf('log.txt')
        try {
          if (bridgeFs.statSync(target).size > 150000) bridgeFs.writeFileSync(target, '', 'utf8')
        } catch {}
        bridgeFs.appendFileSync(
          target,
          `${new Date().toISOString()} ${String(message).replace(/\s+/g, ' ').slice(0, 500)}\n`,
          'utf8'
        )
      } catch {}
    }

    const readJson = (name) => {
      try {
        return JSON.parse(bridgeFs.readFileSync(fileOf(name), 'utf8'))
      } catch {
        return null
      }
    }
    const writeJson = (name, value) => {
      try {
        const target = fileOf(name)
        bridgeFs.mkdirSync(bridgePath.dirname(target), { recursive: true })
        const tmp = target + '.' + process.pid + '.tmp'
        bridgeFs.writeFileSync(tmp, JSON.stringify(value), 'utf8')
        bridgeFs.renameSync(tmp, target)
        return true
      } catch {
        return false
      }
    }

    let lastRequestId = ''
    let commandSeq = 0

    ipcMain.handle('buffy-bridge:take', () => {
      const req = readJson('request.json')
      if (!req || typeof req.id !== 'string' || !req.id || typeof req.text !== 'string' || !req.text.trim()) return null
      if (req.id === lastRequestId) return null
      // Ignore old requests (VoiceBuffy gave up long ago, or the app restarted).
      const ts = Number(req.ts)
      if (Number.isFinite(ts) && ts > 0 && Date.now() - ts > 150000) {
        logLine(`old request ignored ${req.id}`)
        return null
      }
      lastRequestId = req.id
      logLine(`request taken ${req.id}`)
      return { id: req.id, text: req.text.slice(0, 4000) }
    })

    ipcMain.handle('buffy-bridge:reply', (_event, payload) => {
      if (!payload || typeof payload !== 'object') return false
      const text = typeof payload.text === 'string' ? payload.text.slice(0, 20000) : ''
      const error = typeof payload.error === 'string' ? payload.error.slice(0, 300) : ''
      if (!text.trim() && !error.trim()) return false
      const ok = writeJson('reply.json', { id: String(payload.id || ''), text, error, ts: Date.now() })
      logLine(`reply written ${payload.id || ''}${error ? ' error=' + error : ''} ok=${ok}`)
      return ok
    })

    ipcMain.handle('buffy-bridge:command', (_event, payload) => {
      if (!payload || typeof payload !== 'object') return false
      const action = payload.action
      if (action !== 'say' && action !== 'listen' && action !== 'stop') return false
      const text = action === 'say' && typeof payload.text === 'string' ? payload.text.slice(0, 2000) : ''
      if (action === 'say' && !text.trim()) return false
      const id = bridgeCrypto.randomUUID()
      const now = Date.now()
      commandSeq += 1
      const seq = String(commandSeq).padStart(4, '0')
      // One file per command keeps several tags (say + listen) in order.
      const ok = writeJson(bridgePath.join('commands', `${now}-${seq}-${id}.json`), { id, action, text, ts: now })
      logLine(`command ${action} ok=${ok}`)
      return ok
    })

    ipcMain.handle('buffy-bridge:status', (_event, payload) => {
      if (!payload || typeof payload !== 'object') return false
      const status = {
        version: Number(payload.version) || 0,
        at: Number(payload.at) || Date.now(),
        buffyChatOpen: payload.buffyChatOpen === true,
        composerFound: payload.composerFound === true,
        composerEmpty: payload.composerEmpty === true,
        state: String(payload.state || '').slice(0, 40),
        lastTakenId: String(payload.lastTakenId || '').slice(0, 80),
        lastEvent: String(payload.lastEvent || '').slice(0, 60),
        lastError: String(payload.lastError || '').slice(0, 300),
        href: String(payload.href || '').slice(0, 200),
        ts: Date.now(),
      }
      return writeJson('status.json', status)
    })

    ipcMain.handle('buffy-bridge:log', (_event, message) => {
      if (typeof message === 'string' && message.trim()) logLine('page: ' + message)
      return true
    })

    logLine('main bridge ready v2')
  } catch {}
})()
