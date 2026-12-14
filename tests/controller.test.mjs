import test from 'node:test'
import assert from 'node:assert/strict'
let now = 100000,
  attached = [],
  currentTitle = '#1675 Quentin Tarantino',
  uiTime = 0,
  uiPlaying = false,
  failPlay = false
Date.now = () => now
class AudioStub extends EventTarget {
  duration = 10947
  readyState = 4
  paused = true
  currentTime = 0
  muted = false
  isConnected = false
  playbackRate = 1
  plays = 0
  pauses = 0
  play() {
    this.plays++
    if (failPlay) return Promise.reject(new Error('blocked'))
    this.paused = false
    uiPlaying = true
    return Promise.resolve()
  }
  pause() {
    this.pauses++
    this.paused = true
    uiPlaying = false
  }
}
globalThis.HTMLMediaElement = AudioStub
globalThis.window = Object.assign(new EventTarget(), { Audio: AudioStub })
globalThis.document = Object.assign(new EventTarget(), {
  querySelectorAll: () => attached,
  querySelector: (q) => {
    if (q.includes('cover-img')) return { alt: currentTitle }
    if (q.endsWith('.time-stamp')) return { textContent: '00:00 / 3:02:27 AB' }
    if (q.endsWith('.progress-filled')) return { style: { width: (uiTime / 10947) * 100 + '%' } }
    if (q.includes('mgc_pause')) return uiPlaying ? {} : null
    return null
  },
})
globalThis.location = { pathname: '/practice/example' }
const realInterval = globalThis.setInterval
let pump
globalThis.setInterval = (fn) => {
  pump = fn
}
await import('../src/trancy.ts')
globalThis.setInterval = realInterval
let state
document.addEventListener('sts:trancy:1:state', (e) => {
  state = e.detail
})
function command(t, playing = true, rate = 1, force = false) {
  uiTime = t
  send({ id: 'example', time: t, playing, rate, force, at: now })
}
function send(detail) {
  document.dispatchEvent(new CustomEvent('sts:trancy:1:cmd', { detail }))
}
test('独立长音轨被选中，短查词音轨保持原状态', async () => {
  const a = new window.Audio(),
    word = new window.Audio()
  word.duration = 1.5
  await word.play()
  command(31, true, 1.25)
  await Promise.resolve()
  assert.equal(a.currentTime, 31)
  assert.equal(a.playbackRate, 1.25)
  assert.equal(word.muted, false)
  assert.equal(word.currentTime, 0)
  assert.equal(a.muted, true)
  assert.equal(a.paused, false)
  assert.equal(state.kind, '独立音频')
  now += 900
  command(31.02, false)
  assert.equal(a.paused, true)
  assert.equal(a.pauses, 1)
  assert.equal(a.currentTime, 31)
  send('stop')
  assert.equal(a.muted, false)
  assert.equal(a.playbackRate, 1)
  word.pause()
})
test('小误差不跳转，持续漂移仅修正一次，大幅跳转及时跟进', async () => {
  now += 1000
  const a = new window.Audio()
  command(300)
  await Promise.resolve()
  const start = state.seeks
  for (let i = 0; i < 20; i++) {
    now += 250
    command(300.15)
  }
  assert.equal(state.seeks, start)
  assert.equal(a.plays, 1)
  now += 700
  command(300.6)
  assert.equal(a.currentTime, 300.6)
  now += 800
  command(700)
  assert.equal(a.currentTime, 700)
  now += 1000
  command(255, false)
  assert.equal(a.currentTime, 255)
  assert.equal(a.paused, true)
  assert.equal(state.seeks, start + 3)
  send('stop')
})
test('播放器重新挂载、暂停心跳超时恢复静音，过时指令忽略', () => {
  now += 3000
  const a = new window.Audio()
  command(35, false)
  assert.equal(a.muted, true)
  a.readyState = 0
  const b = new window.Audio()
  command(70, false)
  assert.equal(a.muted, false)
  assert.equal(b.muted, true)
  assert.equal(b.currentTime, 70)
  send({ id: 'example', time: 999, rate: 1, playing: true, at: now - 30000 })
  assert.equal(b.currentTime, 70)
  now += 15000
  pump()
  assert.equal(b.muted, false)
})
test('自动播放受阻时重试次数有上限', async () => {
  now += 1000
  failPlay = true
  const a = new window.Audio()
  for (let i = 0; i < 12; i++) {
    now += 1600
    command(22)
    await new Promise((r) => setImmediate(r))
  }
  assert.equal(a.plays, 3)
  assert.match(state.issue, /点一次播放/)
  send('stop')
})

test('暂停跳转保留不足一个像素的精度，同一目标只刷新字幕一次', () => {
  now += 5000
  const old = document.querySelector
  globalThis.MouseEvent = class extends Event {
    constructor(name, opts) {
      super(name)
      this.clientX = Math.floor(opts.clientX)
    }
  }
  const bar = new EventTarget()
  bar.getBoundingClientRect = () => ({ left: 24.5, width: 1312, top: 40, height: 6 })
  let clicks = 0
  bar.addEventListener('click', (ev) => {
    uiTime = ((ev.clientX - 24.5) * 10947) / 1312
    clicks++
  })
  document.querySelector = (q) => (q.endsWith('.progress-bar') ? bar : old(q))
  const a = new window.Audio()
  uiTime = 93.9
  const go = () => send({ id: 'example', time: 105.9, playing: false, rate: 1, at: now })
  go()
  assert.ok(Math.abs(105.9 - uiTime) < 0.001)
  assert.equal(a.currentTime, 105.9)
  uiTime = 100.1
  for (let i = 0; i < 5; i++) {
    now += 5000
    go()
  }
  assert.equal(clicks, 1)
  send('stop')
  document.querySelector = old
})
test('后台暂停不追赶，保留主播放器主动跳转，重新可见时只校正一次', async () => {
  now += 5000
  failPlay = false
  const audio = new window.Audio()
  document.hidden = true
  command(50)
  const before = state.seeks
  for (let i = 1; i <= 360; i++) {
    now += 1000
    command(50 + i)
  }
  assert.equal(audio.plays, 0)
  assert.equal(state.seeks, before)
  assert.match(state.issue, /后台/)
  now += 1000
  command(555)
  assert.equal(audio.currentTime, 555)
  now += 4000
  document.hidden = false
  command(559, true, 1, true)
  assert.equal(audio.currentTime, 559)
  assert.equal(audio.plays, 1)
  await Promise.resolve()
  send('stop')
})

test('Trancy 无封面布局从导航栏读取单集，晚加载及切集时不复用旧标题', () => {
  const old = document.querySelector
  let header = null
  let cover = null
  document.querySelector = (selector) => {
    if (selector === '.page-practice .page-navbar .page-title') return header
    if (selector === '.podcast-cover-img img') return cover
    return old(selector)
  }
  try {
    send('read')
    assert.equal(state.title, '')
    header = { textContent: '  #1675 - Quentin Tarantino  ' }
    now += 1000
    pump()
    assert.equal(state.title, '#1675 - Quentin Tarantino')
    cover = { alt: 'The Joe Rogan Experience' }
    send('read')
    assert.equal(state.title, '#1675 - Quentin Tarantino')
    header.textContent = '#1676 - Different guest'
    send('read')
    assert.equal(state.title, header.textContent)
    cover = header = null
    send('read')
    assert.equal(state.title, '')
    header = { textContent: '  ' }
    cover = { alt: '  #1675 - Quentin Tarantino  ' }
    send('read')
    assert.equal(state.title, '#1675 - Quentin Tarantino')
  } finally {
    document.querySelector = old
  }
})

test('专注模式暂停目标在进度条缺失、宽度为零时不丢失，挂载后只定位一次', () => {
  const old = document.querySelector
  const bar = new EventTarget()
  let mounted = false,
    width = 0,
    clicks = 0
  bar.getBoundingClientRect = () => ({ width, height: 5, left: 0, top: 0 })
  bar.addEventListener('click', (e) => {
    uiTime = (e.clientX / width) * 10947
    clicks++
  })
  document.querySelector = (q) => (q.endsWith('.progress-bar') ? (mounted ? bar : null) : old(q))
  const audio = new window.Audio()
  audio.currentTime = 1370
  uiTime = 0
  const go = () => send({ id: 'example', time: 1348.4, playing: false, rate: 1, at: now })
  try {
    go()
    assert.equal(audio.currentTime, 1348.4)
    mounted = true
    now += 1000
    go()
    assert.equal(clicks, 0)
    width = 1250
    now += 1000
    pump()
    go()
    assert.equal(clicks, 1)
    assert.ok(Math.abs(uiTime - 1348.4) < 0.001)
    now += 5000
    go()
    assert.equal(clicks, 1)
  } finally {
    send('stop')
    document.querySelector = old
  }
})

test('同类独立音频替换后通知后台重新对齐，延迟播放结果不干扰新播放器', async () => {
  const a = new window.Audio()
  let reject
  a.play = () =>
    new Promise((resolve, fail) => {
      reject = fail
    })
  command(112, true)
  const before = state.revision
  a.readyState = 0
  const b = new window.Audio()
  b.dispatchEvent(new Event('loadedmetadata'))
  const after = state.revision
  command(115, true)
  reject(new Error('旧播放器被销毁'))
  await new Promise((resolve) => setImmediate(resolve))
  send('read')
  assert.equal(b.currentTime, 115)
  assert.equal(state.issue, '')
  assert.notEqual(after, before)
  send('stop')
})

test('刷新时控件先就绪，元数据加载中不误点播放，音频就绪后静音跟随', () => {
  const old = document.querySelector
  let clicks = 0
  const button = {
    click() {
      clicks++
    },
  }
  const pending = new window.Audio()
  pending.duration = 5000
  pending.readyState = 0
  document.querySelector = (q) => {
    if (q.endsWith('.time-stamp')) return { textContent: '00:00 / 1:23:20' }
    if (q.endsWith('.ctrl-btn-play')) return button
    return old(q)
  }
  try {
    uiTime = 0
    uiPlaying = false
    send('read')
    send({ id: 'example', time: 1174, rate: 1, playing: true, force: true, at: now })
    assert.equal(clicks, 0)
    assert.equal(pending.plays, 0)
    pending.readyState = 1
    pending.dispatchEvent(new Event('loadedmetadata'))
    assert.equal(state.kind, '独立音频')
    command(1176, true, 1, true)
    assert.equal(pending.currentTime, 1176)
    assert.equal(pending.muted, true)
    assert.equal(pending.plays, 1)
  } finally {
    send('stop')
    document.querySelector = old
  }
})

function withProgressBar() {
  const old = document.querySelector
  const bar = new EventTarget()
  const positions = []
  bar.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 4 })
  bar.addEventListener('click', (e) => {
    uiTime = (e.clientX * 10947) / 1000
    positions.push(uiTime)
  })
  document.querySelector = (q) => (q.endsWith('.progress-bar') ? bar : old(q))
  uiTime = 0
  uiPlaying = false
  return {
    positions,
    cleanup() {
      send('stop')
      document.querySelector = old
    },
  }
}
const follow = (time, force = false) =>
  send({ id: 'example', time, playing: true, force, rate: 1, at: now })
test('播放中刷新先通过进度条定位字幕，缓冲期间不反复打断媒体加载', () => {
  const a = new window.Audio()
  const { positions, cleanup } = withProgressBar()
  try {
    a.readyState = 1
    a.seeking = true
    a.currentTime = 1370
    follow(1355.4, true)
    assert.ok(Math.abs(uiTime - 1355.4) < 0.01)
    assert.equal(a.muted, true)
    const before = state.seeks
    for (let i = 1; i <= 3; i++) {
      now += 900
      follow(1355.4 + 0.9 * i)
    }
    assert.equal(positions.length, 1)
    assert.equal(a.plays, 0)
    assert.equal(state.seeks, before)
    a.readyState = 4
    a.seeking = false
    a.dispatchEvent(new Event('canplay'))
    now += 900
    follow(1359)
    assert.equal(a.plays, 1)
    assert.ok(Math.abs(a.currentTime - 1359) < 0.01)
    assert.equal(a.paused, false)
  } finally {
    cleanup()
  }
})

test('浏览器拒绝播放时仍按 Spotify 推进字幕，不重复请求播放，暂停与停止生效', async () => {
  const a = new window.Audio()
  const { positions, cleanup } = withProgressBar()
  a.play = () => {
    a.plays++
    return Promise.reject(new DOMException('blocked', 'NotAllowedError'))
  }
  try {
    for (let i = 0; i < 8; i++) {
      now += 1000
      follow(1500 + i, i === 0)
      await new Promise((resolve) => setImmediate(resolve))
    }
    send('read')
    assert.match(state.issue, /字幕跟随/)
    assert.ok(Math.abs(uiTime - 1507) < 1.1)
    assert.equal(a.plays, 1)
    assert.equal(a.muted, true)
    assert.ok(positions.length <= 8)
    now += 1000
    send({ id: 'example', time: 1508, rate: 1, playing: false, at: now })
    assert.ok(Math.abs(uiTime - 1508) < 0.01)
    assert.equal(a.paused, true)
  } finally {
    cleanup()
  }
  assert.equal(a.muted, false)
})

test('暂停刷新时先定位音频，字幕挂载稳定后重新取主控目标，只同步一次', () => {
  const a = new window.Audio()
  const { positions, cleanup } = withProgressBar()
  const pauseAt = (time, force) =>
    send({ id: 'example', time, playing: false, force, at: now, rate: 1 })
  try {
    send('read')
    const initial = state.revision
    pauseAt(1348.4, true)
    assert.equal(a.currentTime, 1348.4)
    assert.equal(positions.length, 0)
    now += 200
    pauseAt(1348.4, false)
    assert.equal(positions.length, 0)
    now += 2000
    pump()
    assert.notEqual(state.revision, initial)
    pauseAt(1352.5, true)
    assert.ok(Math.abs(uiTime - 1352.5) < 0.01)
    now += 6000
    pump()
    pauseAt(1352.5, false)
    assert.equal(positions.length, 1)
    assert.equal(a.plays, 0)
  } finally {
    cleanup()
  }
})
