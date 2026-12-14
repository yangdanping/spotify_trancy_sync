import { position, timeline, format, parseTime } from './core.ts'
const el = (s: string) => document.getElementById(s)!
const input = (s: string) => el(s) as HTMLInputElement
const set = (id: string, value: string) => {
  if (el(id).textContent !== value) el(id).textContent = value
}
let view: View | undefined,
  rendered = '',
  confirmReset = 0
const port = chrome.runtime.connect({ name: 'popup' })
function send(action: string, value?: number | boolean, point?: Anchor) {
  set('tip', '')
  port.postMessage({ action, value, point, pair: view?.pair })
}
function toggle(btn: string, panel: string) {
  const p = el(panel)
  p.hidden = !p.hidden
  el(btn).setAttribute('aria-expanded', String(!p.hidden))
}
function read() {
  if (!view?.s || !view.t) return
  input('source').value = format(position(view.s), true)
  input('sink').value = format(position(view.t), true)
}
function profile(v: View) {
  const key = JSON.stringify([v.pair, v.profile])
  if (rendered === key) return
  rendered = key
  displayCuts(v)
  input('mode').value = v.profile.linear ? 'linear' : 'step'
  input('offset').value = String(+v.profile.offset.toFixed(3))
  el('list').replaceChildren()
  for (const p of v.profile.points) {
    const item = document.createElement('div'),
      button = document.createElement('button')
    button.textContent = '移除'
    button.className = 'link'
    button.onclick = () => send('remove', p.s)
    item.className = 'line'
    item.append(format(p.s, true) + ' → ' + format(p.t + v.profile.offset, true), button)
    el('list').append(item)
  }
}
let cutError = ''
function cutAction(action: string, fields: Record<string, unknown> = {}) {
  cutError = ''
  port.postMessage({ action, pair: view?.pair, ...fields })
}
function selectedSide(): Side {
  return view?.profile.draft?.side ?? (input('side').value === 'spotify' ? 'spotify' : 'trancy')
}
function clockNow() {
  const x = selectedSide() === 'spotify' ? view?.s : view?.t
  return x ? Math.round(position(x) * 10) / 10 : NaN
}
function displayCuts(v: View) {
  const { draft, cuts = [] } = v.profile
  el('beginRow').hidden = !!draft
  el('editing').hidden = !draft
  input('side').disabled = !!draft
  if (draft) {
    input('side').value = draft.side
    input('from').value = format(draft.start, true)
    input('to').value = ''
    el('cuts').hidden = false
    el('mark').setAttribute('aria-expanded', 'true')
    el('panel').hidden = true
    el('calibrate').setAttribute('aria-expanded', 'false')
  }
  set(
    'mark',
    draft ? '正在标记插播区间' : cuts.length ? '插播区间 · ' + cuts.length + ' 处' : '标记插播区间',
  )
  el('ranges').replaceChildren()
  for (const c of cuts) {
    const row = document.createElement('div'),
      text = document.createElement('span'),
      button = document.createElement('button')
    text.textContent =
      (c.side === 'spotify' ? 'Spotify 等待' : 'Trancy 跳过') +
      ' · ' +
      format(c.end - c.start, true) +
      '\n' +
      format(c.start, true) +
      ' 至 ' +
      format(c.end, true)
    button.className = 'link'
    button.textContent = '删除区间'
    button.disabled = !!draft
    button.onclick = () => cutAction('deleteCut', { side: c.side, start: c.start })
    row.className = 'line'
    row.append(text, button)
    el('ranges').append(row)
  }
}
function cutPreview(v: View) {
  const { draft } = v.profile
  const name = selectedSide() === 'spotify' ? 'Spotify' : 'Trancy'
  const time = clockNow()
  input('mark').disabled = !v.pair
  input('begin').disabled = !v.available
  input('enabled').disabled = !!draft
  input('calibrate').disabled = !!draft && v.available
  input('save').disabled = !v.available
  if (!draft) {
    set(
      'cutHelp',
      name === 'Spotify'
        ? '遇到这段时，Trancy 会暂停等待。Spotify 继续正常播放。'
        : '遇到这段时，Trancy 会自动跳至结尾。Spotify 继续正常播放。',
    )
  } else {
    set(
      'cutHelp',
      '起点已保留。可关闭弹窗，在 ' + name + ' 找到片段结尾，再回来保存。两端现可独立操作。',
    )
    const start = parseTime(input('from').value)
    const end = input('to').value.trim() ? parseTime(input('to').value) : time
    set(
      'preview',
      '当前 ' +
        name +
        ' ' +
        format(time, true) +
        (end > start ? ' · 区间 ' + format(end - start, true) : ' · 终点须晚于起点'),
    )
  }
  el('cutError').hidden = !v.warning && !cutError
  set('cutError', cutError || v.warning)
}
el('mark').onclick = () => {
  toggle('mark', 'cuts')
  el('panel').hidden = true
  el('calibrate').setAttribute('aria-expanded', 'false')
  if (!el('cuts').hidden) el('cuts').scrollIntoView({ block: 'nearest' })
}
for (const id of ['from', 'to'])
  el(id).oninput = () => {
    cutError = ''
  }
el('side').onchange = () => {
  if (view) cutPreview(view)
}
el('begin').onclick = () => cutAction('beginCut', { side: selectedSide(), start: clockNow() })
el('cancel').onclick = () => cutAction('cancelCut')
el('stamp').onclick = () => {
  input('to').value = format(clockNow(), true)
}
el('save').onclick = () => {
  const start = parseTime(input('from').value)
  const end = input('to').value.trim() ? parseTime(input('to').value) : clockNow()
  if (!Number.isFinite(start + end) || end <= start) {
    cutError = '请填入时间，终点须晚于起点。'
    return
  }
  cutAction('saveCut', { start, end })
}
function refresh() {
  if (!view) return
  const { s, t, profile: p, pair, enabled, status, warning, available } = view
  for (const [prefix, x, role] of [
    ['s', s, '主播放器'],
    ['t', t, '从播放器'],
  ] as const) {
    set(prefix + 't', x ? format(position(x)) : '--:--')
    set(prefix + 'd', x ? format(x.duration) : '')
    const muted = x?.muted || (prefix === 't' && x?.kind === '页面控件' && enabled && available)
    set(
      prefix + 's',
      role +
        ' · ' +
        (!x
          ? '等待连接'
          : (muted && prefix === 't' ? '已静音' : x.playing ? '播放中' : '已暂停') +
            ' · ' +
            +x.rate.toFixed(2) +
            '×'),
    )
  }
  const mapped = timeline(s ? position(s) : 0, p)
  const diff =
    t && s && pair ? Math.abs(position(t) - Math.max(0, Math.min(t.duration, mapped.time))) : NaN
  set('delta', (mapped.delta > 0 ? '+' : '') + mapped.delta.toFixed(1) + ' s')
  const screenDiff =
    t && !t.playing && t.visibleTime != null
      ? Math.abs(t.visibleTime - Math.max(0, Math.min(t.duration, mapped.time)))
      : 0
  set('error', Number.isFinite(diff) ? Math.max(diff, screenDiff).toFixed(2) + ' s' : '未配对')
  el('error').dataset.warn = String(!available || Math.max(diff, screenDiff) > 0.45)
  set('status', status)
  el('status').parentElement!.dataset.active = String(enabled && available && !s?.issue && !t?.issue)
  el('enabled').setAttribute('aria-checked', String(enabled))
  input('now').disabled = !available || !!p.draft
  cutPreview(view)
  set(
    'episode',
    s && t && !pair
      ? 'Spotify · ' + (s.title || '等待标题') + '\nTrancy · ' + (t.title || '等待标题')
      : s?.title || t?.title || '尚未发现播客',
  )
  const describe = (x?: Sample) =>
    x
      ? [
          x.kind,
          x.hidden ? '后台' : '可见',
          format(x.t, true),
          x.visibleTime == null ? '' : '页面 ' + format(x.visibleTime, true),
        ].join(' · ')
      : '未连接'
  set(
    'debug',
    'Spotify  ' +
      describe(s) +
      '\nTrancy  ' +
      describe(t) +
      '\n跳转 ' +
      (t?.seeks ?? 0) +
      ' 次 · 校准 ' +
      p.points.length +
      ' 处',
  )
  const discrepancy =
    !!pair &&
    enabled &&
    t?.visibleTime != null &&
    Math.abs(t.t - t.visibleTime) > (t.playing ? 1.4 : 0.35)
  const note =
    warning ||
    (t?.hidden && enabled && pair
      ? 'Trancy 在后台，切回后会立即核对字幕位置。'
      : discrepancy
        ? 'Trancy 页面进度与音频不一致，请重新同步'
        : s &&
            t &&
            pair &&
            Math.abs(t.duration - s.duration) > 4 &&
            !p.points.length &&
            !p.offset &&
            !p.cuts?.length &&
            !p.draft
          ? '两版相差 ' +
            format(Math.abs(Math.floor(t.duration) - Math.floor(s.duration))) +
            '，尚未校准台词。'
          : '')
  el('note').hidden = !note
  set('note', note)
}
el('match').onclick = () => send('measure')
port.onMessage.addListener((v: View & { hint?: string; point?: Anchor }) => {
  if (v.hint) {
    set('tip', v.hint)
    if (v.point) {
      input('source').value = format(v.point.s, true)
      input('sink').value = format(v.point.t, true)
    }
    el('tip').scrollIntoView({ block: 'nearest' })
    return
  }
  if (v.warning && !v.profile.draft) rendered = ''
  const changed = view?.pair !== v.pair
  view = v
  profile(v)
  refresh()
  if (changed && !v.profile.draft) {
    el('cuts').hidden = true
    el('mark').setAttribute('aria-expanded', 'false')
  }
  if (changed) {
    cutError = ''
    read()
  }
})
port.onDisconnect.addListener(() => {
  el('notice').hidden = false
  set('notice', '连接已断开，请重新打开扩展。')
})
el('settings').onclick = () => toggle('settings', 'details')
el('calibrate').onclick = () => {
  el('cuts').hidden = true
  el('mark').setAttribute('aria-expanded', 'false')
  toggle('calibrate', 'panel')
  read()
  if (!el('panel').hidden) el('panel').scrollIntoView({ block: 'nearest' })
}
el('enabled').onclick = () => send('enable', !view?.enabled)
el('now').onclick = () => {
  send('now')
  set('nowLabel', '已请求同步')
  setTimeout(() => set('nowLabel', '立即同步'), 1200)
}
el('tune').onsubmit = (e) => {
  e.preventDefault()
  send('offset', Number(input('offset').value))
}
for (const [id, n] of [
  ['minus', -0.5],
  ['plus', 0.5],
] as const)
  el(id).onclick = () => send('offset', Number(input('offset').value) + n)
el('mode').onchange = () => send('linear', input('mode').value === 'linear')
el('read').onclick = () => {
  send('read')
  setTimeout(read, 180)
}
el('reset').onclick = () => {
  if (Date.now() < confirmReset) {
    send('reset')
    confirmReset = 0
    set('reset', '清空校准和区间')
    return
  }
  confirmReset = Date.now() + 4000
  set('reset', '确认清空？')
  setTimeout(() => set('reset', '清空校准和区间'), 4100)
}
el('add').onsubmit = (e) => {
  e.preventDefault()
  const s = parseTime(input('source').value),
    t = parseTime(input('sink').value)
  if (!Number.isFinite(s + t)) {
    set('tip', '请填写秒数或 时:分:秒')
    return
  }
  send('add', undefined, { s, t })
}
setInterval(refresh, 250)
