/* ==== Buffy Voice patch v3 ==== */
/* Reads Buffy's new replies aloud with the Windows speech voice, and links
 * the Buffy chat with Voice Buffy on the same PC (voice input and Sol voice).
 * This file is appended to Freebuff Desktop's electron/hosted-preload.cjs by patch.cjs.
 * It runs in the page's preload world: DOM access only, no network calls, no keys.
 * Preload runs BEFORE the page exists, so nothing may touch document.body/head
 * until boot() sees them. */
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
  const bridge = { pendingRequest: null, taking: false, delivering: false }
  const bridgeState = { lastEvent: 'boot', lastError: '', lastStatusAt: 0, lastTakenId: '' }

  const callBridge = (channel, payload) => {
    if (!bridgeIpc || !bridgeIpc.invoke) return Promise.resolve(null)
    try {
      return Promise.resolve(bridgeIpc.invoke(channel, payload)).catch(() => null)
    } catch {
      return Promise.resolve(null)
    }
  }
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const bridgeLog = (message) => {
    try {
      if (bridgeIpc && bridgeIpc.invoke) {
        Promise.resolve(
          bridgeIpc.invoke('buffy-bridge:log', String(message || '').slice(0, 400))
        ).catch(() => {})
      }
    } catch {}
  }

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
  let uiReady = false
  let lastHref = ''
  let pending = 0

  // ------------------------------------------------------------------ UI (created only after the page exists)
  let pill = null
  let toggle = null
  let stopBtn = null
  let flashTimer = 0

  const drawPill = () => {
    if (!toggle) return
    if (!flashTimer) {
      if (!synth) toggle.textContent = 'Buffy voice: no voice found'
      else toggle.textContent = enabled ? 'Buffy voice: on' : 'Buffy voice: off'
    }
    toggle.dataset.on = String(enabled && !!synth)
    toggle.title = enabled
      ? 'Buffy reads her new replies aloud. Click to turn it off.'
      : 'Buffy voice is off. Click to turn it on.'
    if (stopBtn) stopBtn.hidden = pending <= 0
  }
  const flash = (message) => {
    if (!toggle) return
    clearTimeout(flashTimer)
    toggle.textContent = message
    flashTimer = setTimeout(() => {
      flashTimer = 0
      drawPill()
    }, 4000)
  }

  function ensureUi() {
    if (uiReady) return
    if (!document.head || !document.body) return
    uiReady = true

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

    pill = document.createElement('div')
    pill.id = 'buffy-voice-pill'
    pill.setAttribute('data-buffy-voice-ui', '1')
    toggle = document.createElement('button')
    toggle.id = 'buffy-voice-toggle'
    toggle.type = 'button'
    toggle.textContent = 'Buffy voice'
    stopBtn = document.createElement('button')
    stopBtn.id = 'buffy-voice-stop'
    stopBtn.type = 'button'
    stopBtn.textContent = 'Stop'
    stopBtn.hidden = true
    pill.append(toggle, stopBtn)
    document.body.appendChild(pill)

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
  const normText = (value) => String(value || '').replace(/\u200b/g, '').replace(/\s+/g, ' ').trim()
  const composerText = (input) => normText(input.textContent)

  function visibleComposer() {
    try {
      const inputs = Array.from(document.querySelectorAll('.composer-buffy-mode [data-composer-input]'))
      return inputs.find((el) => el.isContentEditable && !el.closest('[aria-hidden="true"], [inert]')) || null
    } catch {
      return null
    }
  }

  function composerInfo() {
    const input = visibleComposer()
    if (!input) {
      let chatOpen = false
      try {
        chatOpen = !!document.querySelector('.composer-buffy-mode')
      } catch {}
      return { input: null, buffyChatOpen: chatOpen, composerFound: false, composerEmpty: false }
    }
    const state = input.getAttribute('data-empty')
    return {
      input,
      buffyChatOpen: true,
      composerFound: true,
      composerEmpty: composerText(input).length === 0 && state !== 'false',
    }
  }

  function pushStatus(force) {
    if (!bridgeIpc || !bridgeIpc.invoke) return
    const now = Date.now()
    if (!force && now - bridgeState.lastStatusAt < 1500) return
    bridgeState.lastStatusAt = now
    const info = composerInfo()
    callBridge('buffy-bridge:status', {
      version: 3,
      at: now,
      buffyChatOpen: info.buffyChatOpen,
      composerFound: info.composerFound,
      composerEmpty: info.composerEmpty,
      state: bridge.delivering ? 'delivering' : bridge.pendingRequest ? 'waiting-reply' : 'idle',
      lastTakenId: bridgeState.lastTakenId,
      lastEvent: bridgeState.lastEvent,
      lastError: bridgeState.lastError,
      href: String(location.href || '').slice(0, 200),
    })
  }

  let lastEventKey = ''
  let lastEventAt = 0
  function setEvent(event, error) {
    bridgeState.lastEvent = event
    bridgeState.lastError = error ? String(error).slice(0, 280) : ''
    const now = Date.now()
    const key = event + '|' + bridgeState.lastError
    if (key !== lastEventKey || now - lastEventAt > 5000) {
      lastEventKey = key
      lastEventAt = now
      bridgeLog(event + (bridgeState.lastError ? ': ' + bridgeState.lastError : ''))
    }
    pushStatus(true)
  }

  const bridgeError = (id, message) => callBridge('buffy-bridge:reply', { id, error: message })

  function focusComposer(input) {
    try {
      input.focus({ preventScroll: true })
    } catch {
      try {
        input.focus()
      } catch {}
    }
    try {
      const range = document.createRange()
      range.selectNodeContents(input)
      range.collapse(false)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
    } catch {}
  }

  function composerState(input, text) {
    const dom = composerText(input)
    const wants = normText(text).slice(0, 50)
    return {
      dom,
      domHas: wants ? dom.includes(wants) : dom.length > 0,
      domEmpty: dom.length === 0,
      stateHas: input.getAttribute('data-empty') === 'false',
      stateEmpty: input.getAttribute('data-empty') === 'true',
    }
  }

  function dispatchInput(input, text, type) {
    try {
      input.dispatchEvent(
        new window.InputEvent('input', { inputType: type || 'insertText', data: text || null, bubbles: true })
      )
    } catch {
      try {
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
      } catch {}
    }
  }

  async function waitForInserted(input, text, timeoutMs) {
    const until = Date.now() + timeoutMs
    let state = composerState(input, text)
    while (Date.now() < until) {
      if (state.domHas && state.stateHas) return state
      await sleep(60)
      state = composerState(input, text)
    }
    return state
  }

  function resetComposer(input) {
    try {
      input.textContent = ''
      focusComposer(input)
      dispatchInput(input, '', 'deleteContentBackward')
    } catch {}
  }

  async function tryInsertMethod(input, text, method) {
    focusComposer(input)
    if (method === 'exec') {
      // Real browser typing command: fires beforeinput + input the way the composer expects.
      try {
        document.execCommand('insertText', false, text)
      } catch {}
    } else if (method === 'paste') {
      // Let the composer's own paste handler do the work, if this browser gives a
      // synthetic paste event real clipboard data.
      try {
        if (typeof window.ClipboardEvent === 'function' && typeof window.DataTransfer === 'function') {
          const data = new window.DataTransfer()
          data.setData('text/plain', text)
          input.dispatchEvent(
            new window.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
          )
        }
      } catch {}
    } else if (method === 'dom') {
      // Last resort: write the text and fire the input event the composer listens to.
      try {
        input.textContent = ''
        input.appendChild(document.createTextNode(text))
        focusComposer(input)
        dispatchInput(input, text, 'insertText')
      } catch {}
    }
    let state = await waitForInserted(input, text, 350)
    if (state.domHas && !state.stateHas) {
      // Text is in the box, but the composer state did not update yet (no send button).
      dispatchInput(input, text, 'insertText')
      state = await waitForInserted(input, text, 400)
    } else if (!state.domHas && method === 'paste') {
      // Some paste handlers accept the event but insert nothing; fire input once in case.
      dispatchInput(input, text, 'insertText')
      state = await waitForInserted(input, text, 200)
    }
    return state
  }

  // Types text into the Buffy message box and confirms BOTH the visible text AND the
  // composer's own state (data-empty="false") changed. A fake paste event can be
  // accepted while inserting nothing, so never trust a return value alone.
  async function insertIntoComposer(input, text) {
    for (const method of ['exec', 'paste', 'dom']) {
      const state = await tryInsertMethod(input, text, method)
      if (state.domHas && state.stateHas) return { ok: true, method }
      if (state.domEmpty && !state.stateHas) continue
      // A failed try left stray text or unsynced text: clear it before the next method.
      bridgeLog('insert ' + method + ' failed dom=' + state.domHas + ' state=' + state.stateHas)
      resetComposer(input)
      await sleep(120)
    }
    return { ok: false, method: '' }
  }

  function findSendButton(input) {
    try {
      const root = input.closest('.workspace-composer') || document
      const buttons = Array.from(root.querySelectorAll('button.send-key'))
      return (
        buttons.find(
          (button) =>
            !button.disabled &&
            button.getAttribute('aria-disabled') !== 'true' &&
            !button.closest('[aria-hidden="true"], [inert]')
        ) || null
      )
    } catch {
      return null
    }
  }

  function composerCleared(input) {
    const attr = input.getAttribute('data-empty')
    return composerText(input).length === 0 && attr !== 'false'
  }

  async function waitForCleared(input, timeoutMs) {
    const until = Date.now() + timeoutMs
    while (Date.now() < until) {
      if (composerCleared(input)) return true
      await sleep(70)
    }
    return composerCleared(input)
  }

  function pressEnter(input) {
    focusComposer(input)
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

  async function sendComposer(input) {
    let clicked = false
    let pressedEnter = false
    const until = Date.now() + 4000
    while (Date.now() < until) {
      const button = findSendButton(input)
      if (button) {
        if (!clicked) {
          clicked = true
          focusComposer(input)
          try {
            button.click()
          } catch {}
          bridgeLog('clicked send button')
        } else if (!pressedEnter) {
          pressedEnter = true
          pressEnter(input)
          bridgeLog('pressed Enter as fallback')
        }
      } else if (!pressedEnter) {
        pressedEnter = true
        pressEnter(input)
        bridgeLog('pressed Enter')
      }
      if (await waitForCleared(input, 180)) return true
    }
    return composerCleared(input)
  }

  async function deliverRequest(req) {
    bridge.delivering = true
    bridgeState.lastTakenId = req.id
    setEvent('taken')
    try {
      const info = composerInfo()
      const input = info.input
      if (!input) {
        const message = info.buffyChatOpen
          ? 'Freebuff could not find the Buffy message box. Click the Buffy chat, then try again.'
          : 'Open the Buffy chat in Freebuff Desktop first, then hold Space in VoiceBuffy and talk again.'
        setEvent('no-composer', message)
        await bridgeError(req.id, message)
        return
      }
      if (!info.composerEmpty) {
        const message =
          'The Buffy message box already has text. Send it or clear it, then hold Space in VoiceBuffy and talk again.'
        setEvent('has-text', message)
        await bridgeError(req.id, message)
        return
      }
      const inserted = await insertIntoComposer(input, req.text)
      if (!inserted.ok) {
        const message =
          'VoiceBuffy could not put your words into the Buffy message box. Click the message box once, then try again.'
        setEvent('insert-failed', message)
        await bridgeError(req.id, message)
        return
      }
      setEvent('inserted:' + inserted.method)
      bridge.pendingRequest = { id: req.id, at: Date.now(), claimed: false }
      await sleep(100)
      const sent = await sendComposer(input)
      if (!sent) {
        const message =
          'Freebuff did not send the message. The Buffy message box still has your words. Clear it, then try again.'
        bridge.pendingRequest = null
        setEvent('send-failed', message)
        await bridgeError(req.id, message)
        return
      }
      setEvent('sent')
    } catch (error) {
      const message =
        'Freebuff could not send your words: ' +
        String((error && error.message) || error || 'unknown error').slice(0, 120)
      bridge.pendingRequest = null
      setEvent('send-failed', message)
      await bridgeError(req.id, message)
    } finally {
      bridge.delivering = false
      pushStatus(true)
    }
  }

  async function pollBridge() {
    if (!bridgeIpc || bridge.taking) return
    if (bridge.pendingRequest) {
      if (Date.now() - bridge.pendingRequest.at > 180000) {
        bridge.pendingRequest = null
        setEvent('reply-timeout')
      } else return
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
    } catch (error) {
      setEvent('poll-error', String((error && error.message) || error || 'bad bridge'))
    } finally {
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
      pushStatus(true)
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
        setEvent('reply-started')
      }
      tracked.set(el, rec)
    }

    for (const [el, rec] of tracked) {
      if (!el.isConnected) {
        tracked.delete(el)
        if (rec.requestId && bridge.pendingRequest && bridge.pendingRequest.id === rec.requestId) {
          bridge.pendingRequest = null
          pushStatus(true)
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
        callBridge('buffy-bridge:reply', { id: rec.requestId, text: replyOut })
        if (bridge.pendingRequest && bridge.pendingRequest.id === rec.requestId) {
          bridge.pendingRequest = null
          setEvent('reply-sent')
        }
      }
      for (const directive of directives) runDirective(directive)
    }
  }

  let scanTimer = 0
  const schedule = () => {
    if (!uiReady || scanTimer) return
    scanTimer = setTimeout(() => {
      scanTimer = 0
      scan()
    }, 120)
  }

  window.addEventListener('pagehide', () => stopSpeaking(false))

  // ------------------------------------------------------------------ start (after the page DOM exists)
  function start() {
    if (uiReady) return true
    if (!document.documentElement || !document.head || !document.body) return false
    ensureUi()
    drawPill()
    bridgeLog('page ready ' + String(location.href || '').slice(0, 160))
    pushStatus(true)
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
    setInterval(() => pushStatus(false), 1500)
    setInterval(pollBridge, 450)
    scan()
    pollBridge()
    return true
  }

  function boot() {
    if (start()) return
    setTimeout(boot, 100)
  }

  if (document.readyState === 'loading' && !document.body) {
    document.addEventListener('DOMContentLoaded', boot, { once: true })
  }
  boot()
})()
