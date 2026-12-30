/* ==== Buffy Voice patch v1 ==== */
/* Reads Buffy's new replies aloud with the Windows speech voice.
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
    return t.replace(/[ \t]+/g, ' ').replace(/\s*\n+\s*/g, ' ').trim()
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

  function scan() {
    if (!document.body) return
    if (!enabled) {
      markExisting()
      return
    }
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
      tracked.set(el, { text: '', clean: '', spoken: 0, lastChange: now, finished: false, muted: false })
    }

    for (const [el, rec] of tracked) {
      if (!el.isConnected) {
        tracked.delete(el)
        continue
      }
      const busy = el.getAttribute('aria-busy') === 'true'
      const text = replyText(el)
      if (text !== rec.text) {
        rec.text = text
        rec.clean = cleanForSpeech(text)
        rec.lastChange = now
        if (rec.spoken > rec.clean.length) rec.spoken = rec.clean.length
      }
      if (rec.muted) continue

      const hasBusy = el.hasAttribute('aria-busy')
      const stableFor = now - rec.lastChange
      const done = !busy && stableFor >= (hasBusy ? QUIET_DONE_MS : SETTLE_MS)

      if (!done) {
        // Read complete sentences while Buffy is still writing.
        if (rec.clean.length > rec.spoken) {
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
      const rest = rec.clean.slice(rec.spoken)
      rec.spoken = rec.clean.length
      if (rest.trim()) speakClean(rest)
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
    scan()
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true })
  else boot()
})()
