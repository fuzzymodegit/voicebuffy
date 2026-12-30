/* ==== Buffy Voice patch v2 ==== */
/* Reads Buffy's new replies aloud with the Windows speech voice, and links
 * the Buffy chat with Voice Buffy on the same PC (voice input and Sol voice).
 * This file is appended to Freebuff Desktop's electron/hosted-preload.cjs by patch.cjs.
 * It runs in the page's preload world: DOM access only, no network calls, no keys. */
;(() => {
  if (typeof window === 'undefined' || window.__buffyVoiceLoaded) return
  window.__buffyVoiceLoaded = true

  const SEL = 'article.buffy-reply, article.msg.assistant.workspace-response, [data-buffy-reply]'
  const STORE_KEY = 'buffyVoiceOn'
  const MAX_CHARS = 220
  const QUIET_DONE_MS = 600 // aria-busy is gone and the text was still for this long: reply is done
  const SETTLE_MS = 1500 // no aria-busy attribute on the reply: treat it as done after this quiet time

  let enabled = true
  try {
    enabled = window.localStorage.getItem(STORE_KEY) !== '0'
  } catch {}

  const synth = (() => {
    try {
      return window.speechSynthesis || null
    } catch {
      return null
    }
  })()

  // IPC to the bridge handlers in electron/main.cjs (file bridge, same PC only).
  const bridgeIpc = (() => {
    try {
      const electron = require('electron')
      if (electron && electron.ipcRenderer) return electron.ipcRenderer
    } catch {}
    return window.__buffyBridgeIpc || null
  })()
  const bridge = { pendingRequest: null, taking: false }

  let voices = []
  const loadVoices = () => {
    try {
      voices = (synth && synth.getVoices && synth.getVoices()) || []
    } catch {
      voices = []
    }
  }
  loadVoices()
  try {
    if (synth && synth.addEventListener) synth.addEventListener('voiceschanged', loadVoices)
  } catch {}

  const seen = new WeakSet()
  const tracked = new Map()
  let booted = false
  let lastHref = ''
  let pending = 0

  // ------------------------------------------------------------------ UI
  const style = document.createElement('style')
  style.id = 'buffy-voice-style'
  style.textContent = `
#buffy-voice-pill { position: fixed; right: 14px; bottom: 14px; z-index: 2147483000; display: flex; align-items: center; gap: 6px;
  font-family: system-ui, "Segoe UI", sans-serif; font-size: 12px; line-height: 1; user-select: none; -webkit-user-select: none; }
#buffy-voice-pill button { font: inherit; cursor: pointer; border-radius: 9px; border: 1px solid #3a3326; background: #15130f;
  color: #f5efe4; box-shadow: 0 2px 10px rgb(0 0 0 / 0.35); height: 28px; padding: 0 10px; display: inline-flex; align-items: center; gap: 6px; }
#buffy-voice-pill button:hover { border-color: #f0a830; }
#buffy-voice-pill button[hidden] { display: none; }
#buffy-voice-toggle::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: #8b8378; flex: none; }
#buffy-voice-toggle[data-on='true']::before { background: #f0a830; box-shadow: 0 0 6px #f0a830; }
#buffy-voice-stop { color: #ffb3aa; border-color: #5a2a25; }
`
  document.head.appendChild(style)

  const pill = document.createElement('div')
  pill.id = 'buffy-voice-pill'
  pill.setAttribute('data-buffy-voice-ui', '1')
  const toggle = document.createElement('button')
  toggle.id = 'buffy-voice-toggle'
  toggle.type = 'button'
  toggle.textContent = 'Buffy voice'
  const stopBtn = document.createElement('button')
  stopBtn.id = 'buffy-voice-stop'
  stopBtn.type = 'button'
  stopBtn.textContent = 'Stop'
  stopBtn.hidden = true
  pill.append(toggle, stopBtn)
  document.body.appendChild(pill)

  let flashTimer = 0
  const drawPill = () => {
    if (!flashTimer) {
      if (!synth) toggle.textContent = 'Buffy voice: no voice found'
      else toggle.textContent = enabled ? 'Buffy voice: on' : 'Buffy voice: off'
    }
    toggle.dataset.on = String(enabled && !!synth)
    toggle.title = enabled
      ? 'Buffy reads her new replies aloud. Click to turn it off.'
      : 'Buffy voice is off. Click to turn it on.'
    stopBtn.hidden = pending <= 0
  }
  const flash = (message) => {
    clearTimeout(flashTimer)
    toggle.textContent = message
    flashTimer = setTimeout(() => {
      flashTimer = 0
      drawPill()
    }, 4000)
  }

  // ------------------------------------------------------------------ speech
  function pickVoice() {
    if (!voices.length) loadVoices()
    const isEnglish = (v) => /^en([-_]|$)/i.test(String(v.lang || ''))
    return (
      voices.find((v) => /^en[-_]us$/i.test(String(v.lang || ''))) ||
      voices.find(isEnglish) ||
      voices.find((v) => v.default) ||
      null
    )
  }

  function cleanForSpeech(text) {
    let t = String(text || '')
    t = t.replace(/```[\s\S]*?```/g, ' code ')
    t = t.replace(/`([^`]*)`/g, '$1')
    t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    t = t.replace(/https?:\/\/\S+/g, ' a link ')
    t = t.replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+[.)])\s+/gm, '')
    t = t.replace(/[*_~>|]+/g, ' ')
    t = t.replace(/[\u2014\u2013]/g, ' - ')
    // Hide a directive that is still being typed, such as "[[lis".
    t = t.replace(/\[\[\s*(?:s|sa|say|l|li|lis|list|liste|listen|st|sto|stop)\b[^\]]*$/i, ' ')
    return t.replace(/[ \t]+/g, ' ').replace(/\s*\n+\s*/g, ' ').trim()
  }

  // Buffy can control VoiceBuffy with these tags in a reply (on their own line):
  //   [[say: words]]   VoiceBuffy speaks these words in Sol voice
  //   [[listen]]       VoiceBuffy starts listening for the next voice command
  //   [[stop]]         VoiceBuffy stops speaking
  function splitDirectives(text) {
    const directives = []
    const visible = String(text || '').replace(
      /\[\[\s*(say|listen|stop)(?:\s*:\s*([^\]]*?))?\s*\]\]/gi,
      (whole, action, words) => {
        const name = String(action || '').toLowerCase()
        const spoken = name === 'say' ? String(words || '').trim() : ''
        if (name === 'say' && !spoken) return ''
        directives.push({ action: name, text: spoken })
        return ''
      }
    )
    return { visible: visible.replace(/\n{3,}/g, '\n\n').trim(), directives }
  }

  function splitLong(sentence) {
    const out = []
    let rest = sentence.trim()
    while (rest.length > MAX_CHARS) {
      let cut = rest.lastIndexOf(', ', MAX_CHARS - 20)
      if (cut < 100) cut = rest.lastIndexOf(' ', MAX_CHARS - 20)
      if (cut < 60) cut = MAX_CHARS - 1
      out.push(rest.slice(0, cut + 1).trim())
      rest = rest.slice(cut + 1).trim()
    }
    if (rest) out.push(rest)
    return out
  }

  function speakClean(clean) {
    if (!enabled || !synth || !clean || !clean.trim()) return
    if (typeof window.SpeechSynthesisUtterance === 'undefined') return
    const voice = pickVoice()
    const sentences = clean
      .replace(/([.!?…])\s+/g, '$1\n')
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean)
    for (const sentence of sentences) {
      for (const part of splitLong(sentence)) {
        let done = false
        const utterance = new window.SpeechSynthesisUtterance(part)
        utterance.lang = 'en-US'
        if (voice) utterance.voice = voice
        utterance.rate = 1.05
        utterance.pitch = 1
        pending += 1
        const settled = () => {
          if (done) return
          done = true
          pending = Math.max(0, pending - 1)
          drawPill()
        }
        utterance.onend = settled
        utterance.onerror = settled
        try {
          synth.speak(utterance)
        } catch {
          settled()
        }
      }
    }
    drawPill()
  }

  function stopSpeaking(muteTracked) {
    pending = 0
    try {
      if (synth) synth.cancel()
    } catch {}
    if (muteTracked) {
      for (const rec of tracked.values()) {
        rec.muted = true
        rec.spoken = rec.clean.length
      }
    }
    drawPill()
  }

  // ------------------------------------------------------------------ reply text
  function replyText(el) {
    try {
      const clone = el.cloneNode(true)
      const bad = clone.querySelectorAll(
        '.msg-footer, .workspace-message-actions, .acts-toggle, button, [role="button"], svg, style, script, noscript, [aria-hidden="true"], pre'
      )
      for (const node of bad) {
        if (node.tagName === 'PRE') node.replaceWith(document.createTextNode(' code '))
        else node.remove()
      }
      // Keep a space between paragraphs, list items, headings and line breaks.
      for (const node of clone.querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6, blockquote, tr, section, br')) {
        node.after(document.createTextNode(node.tagName === 'BR' ? '\n' : ' '))
      }
      return (clone.textContent || '')
        .replace(/\u200b/g, '')
        .replace(/\r/g, '')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim()
    } catch {
      return ''
    }
  }

  // Index just after the last complete sentence (". " / "! " / "? ") in text, or -1.
  function sentenceEnd(text) {
    const re = /[.!?…](?=\s|$)/g
    let match
    let index = -1
    while ((match = re.exec(text))) index = match.index + 1
    return index
  }

  // ------------------------------------------------------------------ watcher
  function markExisting() {
    try {
      for (const el of document.querySelectorAll(SEL)) seen.add(el)
    } catch {}
    tracked.clear()
    stopSpeaking(false)
  }

  // ------------------------------------------------------------------ VoiceBuffy bridge
  const bridgeError = (id, message) => {
    try {
      Promise.resolve(bridgeIpc.invoke('buffy-bridge:reply', { id, error: message })).catch(() => {})
    } catch {}
  }

  function visibleComposer() {
    try {
      const inputs = Array.from(document.querySelectorAll('.composer-buffy-mode [data-composer-input]'))
      return inputs.find((el) => el.isContentEditable && !el.closest('[aria-hidden="true"], [inert]')) || null
    } catch {
      return null
    }
  }

  function insertIntoComposer(input, text) {
    try {
      input.focus()
    } catch {}
    try {
      const range = document.createRange()
      range.selectNodeContents(input)
      range.collapse(false)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
    } catch {}
    let handled = false
    // A paste event lets the composer's own paste handler insert the text and update its state.
    try {
      if (typeof window.ClipboardEvent === 'function' && typeof window.DataTransfer === 'function') {
        const data = new window.DataTransfer()
        data.setData('text/plain', text)
        const event = new window.ClipboardEvent('paste', {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        })
        input.dispatchEvent(event)
        handled = event.defaultPrevented
      }
    } catch {}
    if (!handled) {
      try {
        handled = document.execCommand('insertText', false, text)
      } catch {
        handled = false
      }
    }
    return !!handled
  }

  function findSendButton(input) {
    try {
      const root = input.closest('.workspace-composer') || document
      const buttons = Array.from(root.querySelectorAll('button.send-key'))
      return (
        buttons.find((button) => !button.disabled && !button.closest('[aria-hidden="true"], [inert]')) || null
      )
    } catch {
      return null
    }
  }

  async function deliverRequest(req) {
    const input = visibleComposer()
    if (!input) {
      bridgeError(req.id, 'Open the Buffy chat in Freebuff Desktop first, then hold Space in VoiceBuffy and talk again.')
      return
    }
    const existing = String(input.textContent || '').replace(/\u200b/g, '').trim()
    if (existing) {
      bridgeError(
        req.id,
        'The Buffy message box already has text. Send it or clear it, then hold Space in VoiceBuffy and talk again.'
      )
      return
    }
    if (!insertIntoComposer(input, req.text)) {
      bridgeError(
        req.id,
        'VoiceBuffy could not type into the Buffy message box. Click the Buffy message box once, then try again.'
      )
      return
    }
    bridge.pendingRequest = { id: req.id, at: Date.now(), claimed: false }
    let sent = false
    for (let attempt = 0; attempt < 6 && !sent; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 140 : 100))
      const button = findSendButton(input)
      if (button) {
        button.click()
        sent = true
      }
    }
    if (!sent) {
      try {
        input.dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
          })
        )
      } catch {}
    }
  }

  async function pollBridge() {
    if (!bridgeIpc || bridge.taking) return
    if (bridge.pendingRequest) {
      if (Date.now() - bridge.pendingRequest.at > 180000) bridge.pendingRequest = null
      else return
    }
    for (const rec of tracked.values()) {
      if (rec.requestId && !rec.finished) return
    }
    bridge.taking = true
    try {
      const req = await bridgeIpc.invoke('buffy-bridge:take')
      if (req && typeof req.id === 'string' && typeof req.text === 'string' && req.text.trim()) {
        await deliverRequest(req)
      }
    } catch {} finally {
      bridge.taking = false
    }
  }

  function runDirective(directive) {
    if (!bridgeIpc || !directive) return
    try {
      Promise.resolve(
        bridgeIpc.invoke('buffy-bridge:command', { action: directive.action, text: directive.text || '' })
      ).catch(() => {})
    } catch {}
  }

  function scan() {
    if (!document.body) return
    const href = location.href
    if (!booted) {
      booted = true
      lastHref = href
      markExisting()
      return
    }
    if (href !== lastHref) {
      lastHref = href
      markExisting()
      return
    }

    const now = Date.now()
    let els = []
    try {
      els = Array.from(document.querySelectorAll(SEL))
    } catch {}
    const fresh = els.filter((el) => !seen.has(el))
    const newest = els.length ? els[els.length - 1] : null

    for (const el of fresh) {
      seen.add(el)
      // Only the newest reply can be new. Many new replies at once mean a chat switch, not a reply.
      if (el !== newest) continue
      const busy = el.getAttribute('aria-busy') === 'true'
      if (!busy && fresh.length > 1) continue
      const rec = {
        text: '',
        clean: '',
        spoken: 0,
        lastChange: now,
        finished: false,
        muted: !enabled,
        requestId: null,
        silent: false,
      }
      // This new reply answers a question that came from VoiceBuffy.
      // VoiceBuffy will read it in Sol voice, so the Windows voice stays quiet.
      if (bridge.pendingRequest && !bridge.pendingRequest.claimed) {
        bridge.pendingRequest.claimed = true
        rec.requestId = bridge.pendingRequest.id
        rec.silent = true
      }
      tracked.set(el, rec)
    }

    for (const [el, rec] of tracked) {
      if (!el.isConnected) {
        tracked.delete(el)
        if (rec.requestId && bridge.pendingRequest && bridge.pendingRequest.id === rec.requestId) {
          bridge.pendingRequest = null
        }
        continue
      }
      const busy = el.getAttribute('aria-busy') === 'true'
      const text = replyText(el)
      if (text !== rec.text) {
        rec.text = text
        rec.clean = cleanForSpeech(splitDirectives(text).visible)
        rec.lastChange = now
        if (rec.spoken > rec.clean.length) rec.spoken = rec.clean.length
      }

      const canSpeak = enabled && !rec.muted && !rec.silent
      const hasBusy = el.hasAttribute('aria-busy')
      const stableFor = now - rec.lastChange
      const done = !busy && stableFor >= (hasBusy ? QUIET_DONE_MS : SETTLE_MS)

      if (!done) {
        // Read complete sentences while Buffy is still writing.
        if (canSpeak && rec.clean.length > rec.spoken) {
          const rest = rec.clean.slice(rec.spoken)
          const cut = sentenceEnd(rest)
          if (cut > 0) {
            const piece = rest.slice(0, cut)
            rec.spoken += cut
            speakClean(piece)
          }
        }
        continue
      }
      if (rec.finished) continue
      rec.finished = true

      const split = splitDirectives(rec.text)
      rec.clean = cleanForSpeech(split.visible)
      const rest = rec.clean.slice(rec.spoken)
      rec.spoken = rec.clean.length
      if (canSpeak && rest.trim()) speakClean(rest)

      const directives = split.directives.slice()
      let replyOut = split.visible.trim()
      if (rec.requestId && !replyOut) {
        const sayIndex = directives.findIndex((item) => item.action === 'say' && item.text)
        replyOut = sayIndex >= 0 ? directives.splice(sayIndex, 1)[0].text : 'Okay.'
      }
      if (rec.requestId && bridgeIpc) {
        try {
          Promise.resolve(bridgeIpc.invoke('buffy-bridge:reply', { id: rec.requestId, text: replyOut })).catch(() => {})
        } catch {}
        if (bridge.pendingRequest && bridge.pendingRequest.id === rec.requestId) bridge.pendingRequest = null
      }
      for (const directive of directives) runDirective(directive)
    }
  }

  let scanTimer = 0
  const schedule = () => {
    if (scanTimer) return
    scanTimer = setTimeout(() => {
      scanTimer = 0
      scan()
    }, 120)
  }

  toggle.addEventListener('click', (event) => {
    event.stopPropagation()
    if (!synth) {
      flash('No speech voice found')
      return
    }
    enabled = !enabled
    try {
      window.localStorage.setItem(STORE_KEY, enabled ? '1' : '0')
    } catch {}
    if (enabled) {
      loadVoices()
      for (const rec of tracked.values()) {
        rec.muted = true
        rec.spoken = rec.clean.length
      }
      flash('Buffy voice is on')
    } else {
      stopSpeaking(true)
    }
    drawPill()
    schedule()
  })
  stopBtn.addEventListener('click', (event) => {
    event.stopPropagation()
    stopSpeaking(true)
  })
  pill.addEventListener('pointerdown', (event) => event.stopPropagation())
  window.addEventListener('pagehide', () => stopSpeaking(false))

  function boot() {
    if (!document.body || !document.head) {
      setTimeout(boot, 50)
      return
    }
    drawPill()
    try {
      new MutationObserver(schedule).observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['aria-busy', 'data-has-content'],
      })
    } catch {}
    setInterval(scan, 500)
    setInterval(pollBridge, 450)
    scan()
    pollBridge()
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true })
  else boot()
})()
