;(() => {
  /* inline fingerprint */
  let capture: AbortController | undefined
  const source = location.hostname === 'open.spotify.com'
  const channel = 'sts:trancy:1'
  const emit = (detail: unknown) =>
    document.dispatchEvent(new CustomEvent(channel + ':cmd', { detail }))
  let port: chrome.runtime.Port | undefined
  let last = 0,
    was = '',
    lastSeen = '',
    retry = 500,
    timer = 0
  function send(data: Sample | null, force = false) {
    const key = data
      ? [
          data.id,
          data.kind,
          data.duration,
          data.revision,
          data.playing,
          data.rate,
          data.hidden,
          data.muted,
          data.issue,
          data.unavailable,
          data.title,
          data.playing ? null : Math.round(data.t * 10),
          data.playing || data.visibleTime == null ? null : Math.round(data.visibleTime * 10),
        ].join('|')
      : ''
    if (
      !port ||
      (!force && key === was && Date.now() - last < (data?.playing ? 650 : data ? 4500 : 20000))
    )
      return
    was = key
    last = Date.now()
    try {
      port.postMessage({ data })
    } catch {
      reconnect()
    }
  }
  let media: HTMLMediaElement | undefined
  const events = [
    'loadedmetadata',
    'durationchange',
    'play',
    'playing',
    'ratechange',
    'seeked',
    'pause',
    'waiting',
    'ended',
    'timeupdate',
    'emptied',
    'error',
    'volumechange',
  ]
  let stableRate = 1
  let buffering = false
  function event(e: Event) {
    if (e.type === 'waiting') buffering = true
    if (
      ['playing', 'pause', 'seeked', 'timeupdate'].includes(e.type) &&
      media &&
      media.readyState >= 3
    )
      buffering = false
    if (e.type !== 'timeupdate' || Date.now() - last > 640) read(e.type !== 'timeupdate')
  }
  function read(force = false) {
    if (!source) {
      if (force) last = 0
      emit('read')
      return
    }
    const bar = document.querySelector('[data-testid="now-playing-bar"]')
    const link = bar?.querySelector<HTMLAnchorElement>(
      'a[data-testid="context-item-link"][href*="/episode/"]',
    )
    const id = link?.pathname.match(/\/episode\/([a-zA-Z0-9]+)/)?.[1]
    const range = bar?.querySelector<HTMLInputElement>(
      '[data-testid="playback-progressbar"] input[type="range"]',
    )
    const duration = Number(range?.max) / 1000
    const list = [...document.querySelectorAll<HTMLMediaElement>('video,audio')]
    const valid = list.filter(
      (v) =>
        Number.isFinite(v.duration) &&
        v.duration > 0 &&
        (!duration || Math.abs(v.duration - duration) < Math.max(3, duration * 0.001)),
    )
    const next = valid.find((v) => !v.paused) || valid[0]
    if (media !== next) {
      events.forEach((name) => media?.removeEventListener(name, event))
      media = next
      stableRate = 1
      buffering = false
      force = true
      events.forEach((name) => media?.addEventListener(name, event))
    }
    if (!id || !link || !media || !duration) {
      send(null, force)
      return
    }
    const ad = bar?.getAttribute('data-testadtype')
    const blocked = ad && ad !== 'ad-type-none'
    // During a paused seek Spotify briefly emits rate=0. Carry the last real
    // speed through that transition instead of setting Trancy to its minimum.
    if (media.playbackRate > 0) stableRate = media.playbackRate
    const visibleTime = Number(range?.getAttribute('value')) / 1000
    send(
      {
        id,
        title: (link.textContent || '').trim().slice(0, 240),
        t: media.currentTime,
        duration,
        visibleTime,
        rate: stableRate,
        playing:
          media.playbackRate > 0 &&
          !media.paused &&
          !media.ended &&
          !buffering &&
          media.readyState >= 2,
        muted: media.muted || media.volume === 0,
        at: Date.now(),
        hidden: document.hidden,
        kind: media.localName,
        unavailable: !!media.error,
        issue: blocked ? 'Spotify 广告中' : buffering ? 'Spotify 缓冲中' : '',
      },
      force,
    )
  }
  if (!source)
    document.addEventListener(channel + ':state', (e) => {
      const x = (e as CustomEvent).detail
      if (
        !x ||
        typeof x.id !== 'string' ||
        x.id !== location.pathname.split('/')[2] ||
        !location.pathname.startsWith('/practice/')
      )
        return
      const { id, title, t, duration, rate, playing, muted, kind, issue, seeks, visibleTime } = x
      if (
        ![t, duration, rate, visibleTime].every(Number.isFinite) ||
        typeof title !== 'string' ||
        !['媒体元素', '独立音频', '页面控件'].includes(kind)
      )
        return
      lastSeen = location.pathname
      send(
        duration > 0
          ? {
              id,
              title: title.slice(0, 240),
              t,
              duration,
              rate,
              playing: !!playing,
              muted: !!muted,
              at: Date.now(),
              hidden: document.hidden,
              kind,
              unavailable: x.unavailable === true,
              issue: String(issue).slice(0, 50),
              revision: Number.isSafeInteger(x.revision) ? x.revision : 0,
              seeks: Number(seeks) || 0,
              visibleTime,
            }
          : null,
      )
    })
  let measurement = ''
  if (!source)
    document.addEventListener(channel + ':result', (e) => {
      const data = (e as CustomEvent).detail
      if (
        !measurement ||
        data?.measure !== measurement ||
        !Array.isArray(data.result?.values) ||
        data.result.values.length > 330
      )
        return
      measurement = ''
      port?.postMessage({
        measure: data.measure,
        result: {
          start: Number(data.result.start),
          values: data.result.values.map(Number),
          error: String(data.result.error || '').slice(0, 50),
        },
      })
    })
  let suspended = false,
    lastReply = 0,
    pingAt = 0
  function disconnect() {
    const old = port
    port = undefined
    capture?.abort()
    measurement = ''
    try {
      old?.disconnect()
    } catch {
      // The extension may already have been reloaded.
    }
    if (!source) emit('stop')
  }
  function reconnect() {
    if (suspended || timer) return
    disconnect()
    timer = window.setTimeout(() => {
      timer = 0
      connect()
    }, retry)
    retry = Math.min(retry * 2, 8000)
  }
  function connect() {
    if (port || suspended || !chrome.runtime?.id) return
    try {
      const p = chrome.runtime.connect({ name: source ? 'spotify' : 'trancy' })
      port = p
      last = 0
      lastReply = Date.now()
      pingAt = 0
      p.onDisconnect.addListener(() => {
        if (p === port) reconnect()
      })
      p.onMessage.addListener((m) => {
        if (p !== port) return
        retry = 500
        lastReply = Date.now()
        pingAt = 0
        if (m.pong) return
        if (m.cancel) {
          measurement = ''
          capture?.abort()
          if (!source) emit('cancel')
          return
        }
        if (m.measure) {
          if (!source) {
            measurement = m.measure
            emit({ measure: m.measure })
            return
          }
          capture?.abort()
          capture = new AbortController()
          void fingerprint(media, capture.signal).then((result) => {
            if (p === port) p.postMessage({ measure: m.measure, result })
          })
          return
        }
        if (m.read) {
          last = 0
          read(true)
        } else if (!source) emit(m.cmd ?? 'stop')
      })
      read(true)
    } catch {
      reconnect()
    }
  }
  document.addEventListener('visibilitychange', () => read(true))
  window.addEventListener('pageshow', () => {
    suspended = false
    if (!port && !timer) connect()
    else read(true)
  })
  window.addEventListener('pagehide', () => {
    suspended = true
    if (timer) window.clearTimeout(timer)
    timer = 0
    disconnect()
  })
  setInterval(() => {
    if (suspended) return
    // A silent port can still accept writes. Probe only active player pages.
    if (port && (source ? media : location.pathname.startsWith('/practice/'))) {
      const now = Date.now()
      if (pingAt && now - pingAt > 5000) reconnect()
      else if (!pingAt && now - lastReply > 8000) {
        pingAt = now
        try {
          port.postMessage({ ping: true })
        } catch {
          reconnect()
        }
      }
    }
    if (source) read()
    else if (lastSeen && lastSeen !== location.pathname) {
      lastSeen = ''
      emit('stop')
      send(null, true)
    }
  }, 1500)
  connect()
})()
