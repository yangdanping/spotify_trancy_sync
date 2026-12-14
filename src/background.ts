import { updateToolbar } from './toolbar.ts'
import {
  correlate,
  emptyProfile,
  normalized,
  target,
  timeline,
  position,
  validProfile,
  withAnchor,
} from './core.ts'
type Port = chrome.runtime.Port
type Peer = { port: Port; tab: number; side: Side; data?: Sample; connected: number }
const peers = new Set<Peer>(),
  views = new Set<Port>()
let master: Peer | undefined,
  slave: Peer | undefined,
  link = '',
  lastAction = 0
let enabled = true,
  profiles: Record<string, Profile> = {},
  ready = false,
  warning = ''
let attached: Peer | undefined,
  generation = 0
function post(p: Port, data: unknown) {
  try {
    p.postMessage(data)
  } catch {
    /* connection cleanup follows */
  }
}
function pick(side: Side) {
  const prior = side === 'spotify' ? master : slave
  return [...peers]
    .filter((p) => p.side === side && p.data && Date.now() - p.data.at < 16000)
    .sort(
      (a, b) =>
        Number(b.data!.playing) - Number(a.data!.playing) ||
        Number(b === prior) - Number(a === prior) ||
        b.connected - a.connected,
    )
}
const saved = () => profiles[link] || emptyProfile()
function matches(a: Peer, b: Peer) {
  const x = normalized(a.data!.title),
    y = normalized(b.data!.title)
  return x.length >= 3 && x === y
}
function restoreTab(tab: number) {
  void chrome.tabs
    .get(tab)
    .then((info) => {
      if (
        info.mutedInfo?.extensionId === chrome.runtime.id &&
        info.mutedInfo.muted &&
        !(attached?.tab === tab && attached.data?.kind === '页面控件')
      )
        return chrome.tabs.update(tab, { muted: false })
    })
    .catch(() => {})
}
function detach() {
  if (!attached) return
  const old = attached
  attached = undefined
  generation++
  post(old.port, { cmd: null })
  restoreTab(old.tab)
}
function compute(changed?: Peer, force = false) {
  if (!ready) return
  const sources = pick('spotify'),
    sinks = pick('trancy')
  const a = sources[0],
    b = (a && sinks.find((t) => matches(a, t))) || sinks[0]
  const ok = a && b && matches(a, b)
  const key = ok ? a.data!.id + ':' + b.data!.id : ''
  const fresh = master !== a || slave !== b || link !== key
  if (fresh) {
    detach()
    warning = ''
  }
  master = a
  slave = b
  link = key
  const s = a?.data,
    t = b?.data
  const profile = saved()
  const changedVersion = !!(
    s &&
    t &&
    profile.durations &&
    (Math.abs(s.duration - profile.durations[0]) > 3 ||
      Math.abs(t.duration - profile.durations[1]) > 3)
  )
  const conflict = sources.filter((p) => p.data?.playing).length > 1
  const ambiguous = !!(a && sinks.filter((t) => matches(a, t)).length > 1)
  const available = !!(link && !changedVersion && !conflict && !ambiguous)
  updateToolbar(s, t, available, !!profile.draft)
  const running = enabled && !profile.draft
  const hold = !!s && timeline(position(s), profile).hold
  const status = !s
    ? '等待 Spotify 播客'
    : !t
      ? '等待 Trancy 练习页'
      : !link
        ? !s.title.trim()
          ? '等待 Spotify 单集标题'
          : !t.title.trim()
            ? '等待 Trancy 单集标题'
            : '单集标题不一致'
        : ambiguous
          ? '请只保留一个同集练习页'
          : conflict
            ? '多个 Spotify 正在播放'
            : changedVersion
              ? '版本时长变化，请重新校准'
              : profile.draft
                ? '插播未完成，保存或取消后恢复跟随'
                : !enabled
                  ? '自动同步已暂停'
                  : s.issue ||
                    t.issue ||
                    (hold
                      ? 'Spotify 插播中，Trancy 等待'
                      : !s.playing
                        ? '跟随 Spotify 暂停'
                        : '自动同步运行中')
  if (
    experiment &&
    (experiment.pair !== link ||
      !available ||
      !running ||
      master !== experiment.a ||
      slave !== experiment.b)
  )
    finish('配对变化，已取消')
  if (!running || !available) detach()
  else if (
    s &&
    t &&
    (fresh || force || changed === a || !attached || Date.now() - lastAction > 4800)
  ) {
    lastAction = Date.now()
    const cmd = target(s, t, profile, force || fresh || !attached)
    if (s.issue) cmd.time = t.t
    const prev = attached
    attached = b
    const seq = ++generation
    if (t.kind === '页面控件') {
      // On builds without an accessible audio element, silence the tab before starting.
      void chrome.tabs
        .get(b.tab)
        .then(async (tab) => {
          if (seq !== generation) return
          if (!tab.mutedInfo?.muted) await chrome.tabs.update(b.tab, { muted: true })
          if (seq === generation) post(b.port, { cmd })
          else if (!attached || attached.tab !== b.tab) restoreTab(b.tab)
        })
        .catch(() => {
          warning = '静音失败，已停止控制'
        })
    } else {
      post(b.port, { cmd })
      if (!prev || changed === b) restoreTab(b.tab)
    }
  }
  if (views.size) {
    const v: View = {
      s,
      t,
      pair: link,
      profile,
      enabled: running,
      warning,
      matches: sinks.length,
      status,
      available,
    }
    for (const p of views) post(p, v)
  }
}
function persist() {
  void chrome.storage.local.set({ enabled, profiles }).catch(() => {
    warning = '本地设置保存失败'
    compute()
  })
}
let experiment:
  | {
      id: string
      pair: string
      owner: Port
      a: Peer
      b: Peer
      s?: Envelope
      t?: Envelope
      timer: ReturnType<typeof setTimeout>
    }
  | undefined
function finish(message: string, point?: Anchor) {
  if (!experiment) return
  const { a, b, owner, timer } = experiment
  experiment = undefined
  clearTimeout(timer)
  post(a.port, { cancel: true })
  post(b.port, { cancel: true })
  post(owner, { hint: message, point })
}
function receive(peer: Peer, id: string, result: Envelope) {
  const task = experiment
  if (!task || id !== task.id || !(task.a === peer || task.b === peer)) return
  if (result.error) {
    finish((peer === task.a ? 'Spotify · ' : 'Trancy · ') + result.error)
    return
  }
  if (peer === task.a) task.s = result
  else task.t = result
  if (task.s && task.t) {
    const point = correlate(task.s, task.t)
    finish(point ? '已填入建议时间。请核对后点添加。' : '相似度不足，未改动校准。', point)
  }
}
function handle(m: any, owner: Port) {
  if (!ready) return
  warning = ''
  const s = master?.data,
    t = slave?.data
  if (m.action === 'read') {
    for (const peer of peers) post(peer.port, { read: true })
    return
  }
  if ((m.action === 'now' || m.action === 'enable') && saved().draft) {
    warning = '请先保存或取消当前标记'
    compute()
    return
  }
  if (m.action === 'enable') {
    enabled = !!m.value
    persist()
    compute(undefined, enabled)
    return
  }
  if (m.action === 'now' && link && link === m.pair) {
    enabled = true
    persist()
    compute(undefined, true)
    return
  }
  if (!s || !t || !link || m.pair !== link) {
    warning = '请先打开同一集的两个播放器'
    compute()
    return
  }
  if (m.action === 'measure') {
    if (experiment) {
      finish('已取消匹配')
      return
    }
    if (
      !enabled ||
      !master ||
      !slave ||
      !attached ||
      !s.playing ||
      !t.playing ||
      s.rate !== 1 ||
      t.rate !== 1 ||
      s.hidden ||
      t.hidden
    ) {
      post(owner, { hint: '请先同步并保持两页可见，以 1× 播放。' })
      return
    }
    const id = crypto.randomUUID()
    experiment = {
      id,
      pair: link,
      a: master,
      b: slave,
      owner,
      timer: setTimeout(() => finish('匹配超时，未改动校准'), 24000),
    }
    post(owner, { hint: '正在本地比对 16 秒音量变化，请保持弹窗打开。' })
    post(master.port, { measure: id })
    post(slave.port, { measure: id })
    return
  }
  let profile = saved()
  const resume = m.action === 'saveCut'
  switch (m.action) {
    case 'beginCut': {
      if (profile.draft || !['spotify', 'trancy'].includes(m.side)) return
      const start = m.start
      profile = { ...profile, draft: { side: m.side, start } }
      break
    }
    case 'cancelCut':
      if (!profile.draft) return
      profile = { ...profile, draft: undefined }
      if (!profile.offset && !profile.points.length && !profile.linear && !profile.cuts?.length)
        delete profiles[link]
      else profiles[link] = profile
      persist()
      compute(undefined, true)
      return
    case 'saveCut': {
      if (!profile.draft) return
      const { side } = profile.draft
      const cut = { side, start: m.start, end: m.end }
      profile = {
        ...profile,
        draft: undefined,
        cuts: [...(profile.cuts || []), cut].sort((a, b) => a.start - b.start),
      }
      break
    }
    case 'deleteCut':
      profile = {
        ...profile,
        cuts: (profile.cuts || []).filter((c) => !(c.side === m.side && c.start === m.start)),
      }
      break
    case 'offset':
      profile = { ...profile, offset: m.value }
      break
    case 'add':
      profile = withAnchor(profile, m.point)
      break
    case 'remove':
      profile = { ...profile, points: profile.points.filter((p) => p.s !== m.value) }
      break
    case 'linear':
      profile = { ...profile, linear: !!m.value }
      break
    case 'reset':
      profile = emptyProfile()
      break
    default:
      return
  }
  if (!validProfile(profile, s.duration, t.duration)) {
    warning = resume ? '检查区间范围、重叠或区间内的校准点' : '检查时间顺序、范围或分段斜率'
    compute()
    return
  }
  if (
    profile.durations &&
    m.action !== 'reset' &&
    (Math.abs(profile.durations[0] - s.duration) > 3 ||
      Math.abs(profile.durations[1] - t.duration) > 3)
  ) {
    warning = '版本已变，请先清空旧校准'
    compute()
    return
  }
  if (resume) enabled = true
  if (
    !profile.offset &&
    !profile.points.length &&
    !profile.linear &&
    !profile.cuts?.length &&
    !profile.draft
  )
    delete profiles[link]
  else profiles[link] = { ...profile, durations: [s.duration, t.duration] }
  persist()
  compute(undefined, true)
}
chrome.runtime.onConnect.addListener((p) => {
  if (
    p.name === 'popup' &&
    !p.sender?.tab?.url?.startsWith('https:') &&
    p.sender?.url === chrome.runtime.getURL('popup.html')
  ) {
    views.add(p)
    p.onMessage.addListener((m) => handle(m, p))
    p.onDisconnect.addListener(() => {
      views.delete(p)
      if (experiment?.owner === p) finish('')
    })
    for (const x of peers) post(x.port, { read: true })
    compute()
    return
  }
  if (
    (p.name !== 'spotify' && p.name !== 'trancy') ||
    p.sender?.tab?.id == null ||
    p.sender.frameId !== 0 ||
    p.sender.origin !==
      (p.name === 'spotify' ? 'https://open.spotify.com' : 'https://learn.trancy.org')
  )
    return
  const peer: Peer = { port: p, side: p.name, tab: p.sender.tab.id, connected: Date.now() }
  // Navigation can deliver the new top-frame port before the old one disconnects.
  for (const old of peers) {
    if (old.tab === peer.tab && old.side === peer.side) peers.delete(old)
  }
  peers.add(peer)
  if (peer.side === 'trancy') restoreTab(peer.tab)
  p.onDisconnect.addListener(() => {
    if (peers.delete(peer)) compute()
  })
  p.onMessage.addListener(({ data, measure, result, ping }) => {
    if (!peers.has(peer)) return
    if (ping) {
      post(p, { pong: true })
      return
    }
    if (measure) {
      receive(peer, measure, result)
      return
    }
    if (
      data &&
      (!Number.isFinite(data.t) ||
        !Number.isFinite(data.duration) ||
        typeof data.title !== 'string')
    )
      return
    const resumed = peer.data?.hidden === true && data?.hidden === false
    const remounted = peer.data?.revision !== data?.revision
    const was = peer.data?.kind
    peer.data = data || undefined
    if (was === '页面控件' && data?.kind !== '页面控件') restoreTab(peer.tab)
    compute(peer, peer === slave && (resumed || remounted || was !== data?.kind))
  })
})
chrome.storage.local.get(['profiles', 'enabled']).then((store) => {
  profiles = (store.profiles || {}) as Record<string, Profile>
  enabled = store.enabled !== false
  ready = true
  compute()
})
