// The action is shared by all windows. Track actual samples, not open tabs or playback.
const timeout = 16_000
let source: Sample | undefined,
  sink: Sample | undefined,
  paired = false,
  marking = false
let badge: string | undefined
let nextCheck: ReturnType<typeof setTimeout> | undefined
let deadline = Infinity
let wanted = '',
  drawn = '',
  title = '',
  drawing = false

// Decoding the PNGs is asynchronous. A slower previous update must not win a reconnect.
async function paint() {
  if (drawing || wanted === drawn) return
  drawing = true
  try {
    while (drawn !== wanted) {
      const key = wanted
      const prefix = key === 'both' ? '' : 'toolbar/' + key + '-'
      const path = { 16: prefix + '16.png', 32: prefix + '32.png', 48: prefix + '48.png' }
      try {
        await chrome.action.setIcon({ path })
        drawn = key
      } catch {
        // Allow a subsequent heartbeat to retry without interrupting playback.
        if (wanted === key) break
      }
    }
  } finally {
    drawing = false
  }
}

function refresh() {
  const now = Date.now()
  function indicator(x?: Sample) {
    const left =
      x && x.id && x.duration > 0 && Number.isFinite(x.at)
        ? Math.max(0, timeout - Math.max(0, now - x.at))
        : 0
    if (!left || !x) return { left: 0, live: false, label: '未连接' }
    if (x.unavailable) return { left, live: false, label: '暂不可用' }
    if (!x.title.trim()) return { left, live: false, label: '等待单集标题' }
    return { left, live: true, label: '已连接' }
  }
  const upper = indicator(source),
    lower = indicator(sink)
  wanted = upper.live ? (lower.live ? 'both' : 'spotify') : lower.live ? 'trancy' : 'offline'
  void paint()
  const hint = [
    'Spotify × Trancy Sync',
    'Spotify 视频 · ' + upper.label,
    'Trancy 字幕 · ' + lower.label,
  ]
  if (upper.live && lower.live && !paired) hint.push('暂未配对，请查看弹窗')
  if (marking) hint.push('插播标记未完成，跟随已暂停。请打开扩展保存或取消。')
  const nextBadge = marking ? '!' : ''
  if (nextBadge !== badge) {
    badge = nextBadge
    void chrome.action.setBadgeText({ text: nextBadge }).catch(() => {
      if (badge === nextBadge) badge = undefined
    })
  }
  const nextTitle = hint.join('\n')
  if (nextTitle !== title) {
    title = nextTitle
    void chrome.action.setTitle({ title }).catch(() => {
      if (title === nextTitle) title = ''
    })
  }

  // Recheck only at the earliest possible timeout, even if both tabs stop responding.
  const delay = Math.min(upper.left || Infinity, lower.left || Infinity)
  if (!upper.left && !lower.left) {
    clearTimeout(nextCheck)
    deadline = Infinity
    nextCheck = undefined
  } else if (now + delay < deadline) {
    clearTimeout(nextCheck)
    deadline = now + delay
    nextCheck = setTimeout(() => {
      deadline = Infinity
      nextCheck = undefined
      refresh()
    }, delay)
  }
}

export function updateToolbar(
  s: Sample | undefined,
  t: Sample | undefined,
  available: boolean,
  draft: boolean,
) {
  source = s
  sink = t
  marking = draft
  paired = available
  refresh()
}
