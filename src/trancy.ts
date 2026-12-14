// Only runs on learn.trancy.org. No chrome APIs, media URLs or subtitles cross this bridge.
;(() => {
  /* inline fingerprint */
  let capture: AbortController | undefined
  const channel = 'sts:trancy:1'
  const candidates: WeakRef<HTMLMediaElement>[] = []
  let selected: HTMLMediaElement | undefined,
    originalMuted = false,
    originalRate = 1
  let active = false,
    lastSeek = -Infinity,
    lastUI = -Infinity,
    pausedTarget = -Infinity,
    lastPlay = -Infinity,
    attempts = 0,
    seeks = 0
  let issue = '',
    pendingPlay: Promise<void> | undefined,
    primedAt = -Infinity,
    waitingForCursor = false,
    mountedAt = -Infinity,
    autoplayBlocked = false,
    lastCommand = 0
  const practice = () => location.pathname.match(/^\/practice\/([a-zA-Z0-9_-]+)/)?.[1] || ''
  const query = (s: string) => document.querySelector<HTMLElement>('.practice-controls ' + s)
  function remember(el: HTMLMediaElement) {
    if (candidates.some((ref) => ref.deref() === el)) return
    candidates.unshift(new WeakRef(el))
    candidates.length = Math.min(candidates.length, 24)
    for (const event of ['loadedmetadata', 'durationchange', 'canplay', 'emptied']) {
      el.addEventListener(event, () => report(true))
    }
    el.addEventListener('timeupdate', () => {
      if (selected === el) report()
    })
    for (const name of ['seeked', 'playing', 'pause', 'ratechange', 'ended', 'error']) {
      el.addEventListener(name, () => {
        if (selected === el) report(true)
      })
    }
  }
  // Audio created outside the document does not bubble media events to document.
  window.Audio = new Proxy(window.Audio, {
    construct(C, args, receiver) {
      const a = Reflect.construct(C, args, receiver) as HTMLAudioElement
      remember(a)
      return a
    },
  })
  const nativeLoad = HTMLMediaElement.prototype.load
  HTMLMediaElement.prototype.load = function () {
    if (practice()) remember(this)
    return nativeLoad.call(this)
  }
  const nativePlay = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function () {
    if (practice()) remember(this)
    return nativePlay.call(this)
  }
  function clock(text: string) {
    return text
      .trim()
      .split(':')
      .reduce((n, v) => n * 60 + Number(v), 0)
  }
  function ui() {
    const stamp = query('.time-stamp')?.textContent?.match(/([\d:]+)\s*\/\s*([\d:]+)/)
    const duration = stamp ? clock(stamp[2]) : 0
    const fraction = parseFloat(query('.progress-filled')?.style.width || '') / 100
    const t = Number.isFinite(fraction) ? fraction * duration : stamp ? clock(stamp[1]) : 0
    const playing = !!query('.ctrl-btn-play .mgc_pause_fill')
    return { duration, t, playing }
  }
  function episodeTitle() {
    // The compact caption layout omits the cover. The adjacent avatar names
    // the show, not the episode. Read fresh on every report, including pauses.
    return (
      document.querySelector('.page-practice .page-navbar .page-title')?.textContent?.trim() ||
      document.querySelector<HTMLImageElement>('.podcast-cover-img img')?.alt?.trim() ||
      ''
    )
  }
  function locate(duration: number) {
    if (!duration) return
    document.querySelectorAll<HTMLMediaElement>('audio,video').forEach(remember)
    const list = candidates
      .map((r) => r.deref())
      .filter(
        (a): a is HTMLMediaElement =>
          !!a && a.readyState >= 1 && Math.abs(a.duration - duration) < 2.5,
      )
    return list.find((a) => !a.paused) || list[0]
  }
  function release() {
    capture?.abort()
    if (selected && active) {
      if (!selected.paused && ui().playing && practice()) query('.ctrl-btn-play')?.click()
      if (!selected.paused) selected.pause()
      selected.muted = originalMuted
      selected.playbackRate = originalRate
    } else if (active && ui().playing) query('.ctrl-btn-play')?.click()
    selected = undefined
    active = false
    issue = ''
    attempts = 0
    pendingPlay = undefined
    primedAt = -Infinity
    autoplayBlocked = false
    previousCommand = undefined
    waitingForCursor = false
    lastSeek = lastPlay = lastUI = pausedTarget = -Infinity
  }
  // The audio and the focus-mode bar mount independently. Announce a replacement
  // even if title, time, and kind are identical to the previous sample.
  let revision = 0,
    bar: HTMLElement | undefined,
    fallbackSince: number | undefined
  function getPlayer(d: number) {
    const a = locate(d)
    const node = d ? query('.progress-bar') : null
    const usable = node && node.getBoundingClientRect().width > 0 ? node : undefined
    if (bar !== usable) {
      bar = usable
      pausedTarget = -Infinity
      if (bar) {
        mountedAt = Date.now()
        revision++
      }
    }
    if (!d || a) fallbackSince = undefined
    else fallbackSince ??= Date.now()
    if (selected && selected !== a) release()
    if (a && !selected) {
      mountedAt = Date.now()
      revision++
      selected = a
      originalMuted = a.muted
      originalRate = a.playbackRate
    }
    return a
  }
  let lastReport = 0
  function report(force = false) {
    const at = Date.now(),
      id = practice()
    if (!force && at - lastReport < 450) return
    lastReport = at
    if (active && (!id || at - lastCommand > 12000)) release()
    if (!id) return
    const u = ui(),
      a = getPlayer(u.duration)
    // On a cold mount the timestamp can update before the caption list is
    // listening. Ask the worker for the latest target once, never replay an
    // earlier seek after a pause, a disconnect or a change of episode.
    const age = at - mountedAt
    if (waitingForCursor && bar && a && age >= 1200 && (a.readyState >= 2 || age >= 4000)) {
      waitingForCursor = false
      revision++
    }
    const data: Sample = {
      id,
      title: episodeTitle(),
      t: a?.currentTime ?? u.t,
      visibleTime: u.t,
      duration: u.duration,
      rate: a?.playbackRate ?? 1,
      playing: a ? !a.paused && !a.ended : u.playing,
      muted: a?.muted ?? false,
      at,
      hidden: document.hidden,
      kind: a ? (a.isConnected ? '媒体元素' : '独立音频') : '页面控件',
      issue,
      unavailable:
        !!a?.error || issue === '媒体暂不可控，等待重试' || issue === '请在 Trancy 点一次播放',
      seeks,
      revision,
    }
    document.dispatchEvent(new CustomEvent(channel + ':state', { detail: data }))
  }
  function seekUI(t: number, d: number) {
    const current = bar
    if (!current || !d) return false
    const b = current.getBoundingClientRect()
    if (!b.width) return false
    const opt = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: b.left + (b.width * t) / d,
      clientY: b.top + b.height / 2,
    }
    // An integer mouse coordinate loses several seconds on a three-hour track.
    // Keep the fractional position only on our own local events.
    for (const type of ['mousedown', 'mouseup', 'click']) {
      const ev = new MouseEvent(type, { ...opt, buttons: type === 'mousedown' ? 1 : 0 })
      Object.defineProperties(ev, {
        clientX: { value: opt.clientX },
        x: { value: opt.clientX },
        offsetX: { value: opt.clientX - b.left },
        pageX: { value: opt.clientX + (window.scrollX || 0) },
      })
      current.dispatchEvent(ev)
    }
    lastUI = Date.now()
    return true
  }
  let previousCommand: Command | undefined
  function apply(cmd: Command) {
    const now = Date.now(),
      u = ui()
    if (
      !cmd ||
      cmd.id !== practice() ||
      !cmd.id ||
      !u.duration ||
      !Number.isFinite(cmd.time) ||
      !Number.isFinite(cmd.rate) ||
      cmd.rate < 0.25 ||
      cmd.rate > 4 ||
      !Number.isFinite(cmd.at) ||
      Math.abs(now - cmd.at) > 4000
    )
      return
    const a = getPlayer(u.duration)
    const t = Math.max(
      0,
      Math.min(
        u.duration,
        cmd.time + (cmd.playing ? (Math.max(0, now - cmd.at) * cmd.rate) / 1000 : 0),
      ),
    )
    lastCommand = now
    const fresh = !active
    if (fresh && a) {
      originalMuted = a.muted
      originalRate = a.playbackRate
    }
    active = true
    if (fresh || cmd.force || !cmd.playing) {
      autoplayBlocked = false
      primedAt = -Infinity
      issue = ''
      attempts = 0
      lastPlay = -Infinity
    }
    if (cmd.playing) waitingForCursor = false
    const prior = previousCommand
    previousCommand = cmd
    if (document.hidden && cmd.playing) {
      // A hidden muted player may be suspended by Chrome or by Trancy.
      // Honor real source jumps without repeatedly seeking a frozen clock.
      const predicted = prior
        ? prior.time + (prior.playing ? ((cmd.at - prior.at) * prior.rate) / 1000 : 0)
        : t
      const jump = fresh || cmd.force || !prior?.playing || Math.abs(predicted - cmd.time) > 1.2
      if (a) {
        a.muted = true
        if (Math.abs(a.playbackRate - cmd.rate) > 0.001) a.playbackRate = cmd.rate
        if (jump && !a.seeking && Math.abs(t - a.currentTime) > 0.32) {
          a.currentTime = t
          lastSeek = now
          seeks++
        }
      }
      issue = !a || a.paused || Math.abs(t - a.currentTime) > 0.8 ? 'Trancy 在后台，切回时对齐' : ''
      report(fresh || cmd.force)
      return
    }
    if (!a) {
      // Give a newly constructed Audio a chance to publish its metadata.
      // Only use the tab-muted fallback once the page has usable controls.
      const button = query('.ctrl-btn-play')
      if (!bar || !button || now - (fallbackSince ?? now) < 2200) {
        issue = '等待 Trancy 播放器就绪'
        report()
        return
      }
      if (!cmd.playing && u.playing && now - lastPlay > 1000) {
        query('.ctrl-btn-play')?.click()
        lastPlay = now
      }
      if ((cmd.force || Math.abs(u.t - t) > 0.85) && now - lastUI > 2500 && seekUI(t, u.duration))
        seeks++
      if (cmd.playing && !u.playing && now - lastPlay > 2200 && attempts < 3) {
        query('.ctrl-btn-play')?.click()
        lastPlay = now
        attempts++
      }
      if (u.playing) attempts = 0
      issue = attempts >= 3 ? '请在 Trancy 点一次播放' : cmd.rate !== 1 ? '页面模式需手动调速' : ''
      report()
      return
    }
    try {
      if (!a.muted) a.muted = true
      if (!cmd.playing && (!a.paused || (u.playing && cmd.force))) {
        if (u.playing) query('.ctrl-btn-play')?.click()
        if (!a.paused) a.pause()
        lastPlay = -Infinity
      }
      if (Math.abs(a.playbackRate - cmd.rate) > 0.001) a.playbackRate = cmd.rate
      // Trancy updates the caption cursor through its transport when paused.
      // Never chase an unchanged paused target through repeated UI clicks.
      if (cmd.playing) {
        pausedTarget = -Infinity
        // On reload Audio may already have a saved position while the caption
        // cursor is still at zero. Position the transport before starting it.
        if (a.paused && (fresh || cmd.force || !prior?.playing) && Math.abs(u.t - t) > 0.18) {
          if (seekUI(t, u.duration)) primedAt = lastSeek = now
        }
        if (a.paused && (autoplayBlocked || attempts >= 3)) {
          // Seeking the transport moves captions even when Chrome denies play().
          // Do not keep seeking the independent audio behind a frozen UI.
          if (Math.abs(u.t - t) > 0.32 && now - lastUI >= 650) seekUI(t, u.duration)
          issue = bar
            ? autoplayBlocked
              ? '自动播放受限，字幕跟随中'
              : '音频未启动，字幕跟随中'
            : '请在 Trancy 点一次播放'
          report()
          return
        }
        if (a.paused && now - primedAt < 4000 && (a.seeking || a.readyState < 2)) {
          issue = '等待 Trancy 音频就绪'
          report(cmd.force || fresh)
          return
        }
      } else if (cmd.force || Math.abs(pausedTarget - t) > 0.15) {
        if (cmd.force && bar && now - mountedAt < 1200 && t > 0.18) waitingForCursor = true
        if (waitingForCursor) issue = '等待 Trancy 字幕就绪'
        else if (Math.abs(u.t - t) <= 0.18) pausedTarget = t
        else if (seekUI(t, u.duration)) {
          pausedTarget = t
          setTimeout(() => {
            if (active && selected === a) report(true)
          }, 240)
        }
      }
      const error = t - a.currentTime
      const hard = Math.abs(error) > 1.2
      if (
        (cmd.force || Math.abs(error) > (cmd.playing ? 0.32 : 0.09)) &&
        (!cmd.playing ||
          cmd.force ||
          fresh ||
          (!a.seeking && now - lastSeek > (hard ? 650 : 2800))) &&
        Math.abs(error) > 0.025
      ) {
        a.currentTime = t
        lastSeek = now
        seeks++
      }
      if (cmd.playing && a.paused && !pendingPlay && now - lastPlay > 1400 && attempts < 3) {
        lastPlay = now
        attempts++
        // Start Trancy's caption loop when its own transport is ready.
        if (!u.playing && query('.ctrl-btn-play .ri-play-fill') && attempts === 1) {
          query('.ctrl-btn-play')?.click()
        } else {
          const play = a.play()
          pendingPlay = play
          void play
            .catch((error) => {
              if (pendingPlay !== play || !active || selected !== a || !previousCommand?.playing)
                return
              autoplayBlocked = error?.name === 'NotAllowedError'
              issue = autoplayBlocked ? '自动播放受限' : 'Trancy 正在重试播放'
              report(true)
            })
            .finally(() => {
              if (pendingPlay === play) pendingPlay = undefined
            })
        }
      }
      if (!a.paused) {
        autoplayBlocked = false
        attempts = 0
        issue = ''
      }
      if (!cmd.playing && !waitingForCursor) issue = ''
      if (
        cmd.playing &&
        !document.hidden &&
        Math.abs(u.t - t) > 1.8 &&
        now - lastUI > 7000 &&
        now - lastSeek > 1500 &&
        !a.seeking
      ) {
        seekUI(t, u.duration)
      }
      if (cmd.playing && attempts >= 3 && a.paused && !bar) issue = '请在 Trancy 点一次播放'
    } catch {
      issue = '媒体暂不可控，等待重试'
    }
    report(cmd.force || fresh)
  }
  document.addEventListener(channel + ':cmd', (e) => {
    const msg = (e as CustomEvent).detail
    if (msg === 'cancel') {
      capture?.abort()
      return
    }
    if (msg?.measure && typeof msg.measure === 'string' && active) {
      capture?.abort()
      capture = new AbortController()
      void fingerprint(selected, capture.signal).then((result) => {
        document.dispatchEvent(
          new CustomEvent(channel + ':result', { detail: { result, measure: msg.measure } }),
        )
      })
      return
    }
    if (msg === 'stop') {
      release()
      report(true)
    } else if (msg === 'read') report(true)
    else apply(msg)
  })
  window.addEventListener('pagehide', release)
  document.addEventListener('visibilitychange', () => report(true))
  setInterval(() => {
    if (practice() || active) report()
  }, 1000)
})()
