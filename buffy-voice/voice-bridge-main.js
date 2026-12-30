/* ==== Buffy Voice bridge (main) v1 ==== */
/* Local file bridge between Freebuff Desktop and Voice Buffy (same PC).
 * Appended to electron/main.cjs by patch.cjs. No network, no keys.
 * Folder: %APPDATA%\Freebuff\buffy-bridge\
 *   request.json  VoiceBuffy -> Desktop  { id, text }
 *   reply.json    Desktop -> VoiceBuffy  { id, text, error }
 *   commands\     Desktop -> VoiceBuffy  { id, action, text }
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

    ipcMain.handle('buffy-bridge:take', () => {
      const req = readJson('request.json')
      if (!req || typeof req.id !== 'string' || !req.id || typeof req.text !== 'string' || !req.text.trim()) return null
      if (req.id === lastRequestId) return null
      // Ignore old requests (VoiceBuffy gave up long ago, or the app restarted).
      const ts = Number(req.ts)
      if (Number.isFinite(ts) && ts > 0 && Date.now() - ts > 150000) return null
      lastRequestId = req.id
      return { id: req.id, text: req.text.slice(0, 4000) }
    })

    ipcMain.handle('buffy-bridge:reply', (_event, payload) => {
      if (!payload || typeof payload !== 'object') return false
      const text = typeof payload.text === 'string' ? payload.text.slice(0, 20000) : ''
      const error = typeof payload.error === 'string' ? payload.error.slice(0, 300) : ''
      if (!text.trim() && !error.trim()) return false
      return writeJson('reply.json', { id: String(payload.id || ''), text, error, ts: Date.now() })
    })

    ipcMain.handle('buffy-bridge:command', (_event, payload) => {
      if (!payload || typeof payload !== 'object') return false
      const action = payload.action
      if (action !== 'say' && action !== 'listen' && action !== 'stop') return false
      const text = action === 'say' && typeof payload.text === 'string' ? payload.text.slice(0, 2000) : ''
      if (action === 'say' && !text.trim()) return false
      const id = bridgeCrypto.randomUUID()
      const now = Date.now()
      // One file per command keeps several tags (say + listen) in order.
      return writeJson(bridgePath.join('commands', `${now}-${id}.json`), { id, action, text, ts: now })
    })
  } catch {}
})()
