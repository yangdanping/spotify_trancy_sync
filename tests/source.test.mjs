import test from 'node:test'
import assert from 'node:assert/strict'
const nowPlaying = {
  pathname: '/episode/5cdu4y60lq6QXyUbhMpVWH',
  textContent: '#1675 - Quentin Tarantino',
}
const range = { max: '10386641', getAttribute: (name) => (name === 'value' ? '30922' : null) }
let ad = 'ad-type-none'
const bar = {
  querySelector(q) {
    return q === 'a[data-testid="context-item-link"][href*="/episode/"]'
      ? nowPlaying
      : q === '[data-testid="playback-progressbar"] input[type="range"]'
        ? range
        : null
  },
  getAttribute(name) {
    return name === 'data-testadtype' ? ad : null
  },
}
function create(duration) {
  return Object.assign(new EventTarget(), {
    localName: 'video',
    duration,
    currentTime: 30.922,
    playbackRate: 1,
    paused: true,
    volume: 1,
    readyState: 4,
  })
}
let video = create(10386.641),
  list = [create(10), video],
  pump
globalThis.document = Object.assign(new EventTarget(), {
  hidden: false,
  querySelector: (q) => (q === '[data-testid="now-playing-bar"]' ? bar : null),
  querySelectorAll: () => list,
})
globalThis.location = { hostname: 'open.spotify.com', pathname: '/show/example' }
globalThis.window = new EventTarget()
const messages = []
const last = () => messages.at(-1)?.data
const port = {
  postMessage: (msg) => messages.push(msg),
  onMessage: { addListener() {} },
  onDisconnect: { addListener() {} },
}
globalThis.chrome = { runtime: { id: 'self', connect: () => port } }
const old = setInterval
globalThis.setInterval = (fn) => {
  pump = fn
}
await import('../src/content.ts')
globalThis.setInterval = old
test('节目主页从底栏取单集，跳过短视频，保留毫秒精度', () => {
  assert.equal(last().id, '5cdu4y60lq6QXyUbhMpVWH')
  assert.equal(last().duration, 10386.641)
  assert.equal(last().visibleTime, 30.922)
  assert.equal(last().t, 30.922)
})
test('不依赖定时器处理隐藏、暂停、拖动、变速、缓冲', () => {
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  assert.ok(last().hidden)
  video.paused = false
  video.dispatchEvent(new Event('playing'))
  assert.equal(last().playing, true)
  video.currentTime = 5400
  video.dispatchEvent(new Event('seeked'))
  assert.equal(last().t, 5400)
  video.playbackRate = 1.25
  video.dispatchEvent(new Event('ratechange'))
  assert.equal(last().rate, 1.25)
  video.readyState = 2
  video.dispatchEvent(new Event('waiting'))
  assert.equal(last().playing, false)
  video.readyState = 4
  video.dispatchEvent(new Event('playing'))
  assert.equal(last().playing, true)
  video.paused = true
  video.dispatchEvent(new Event('pause'))
  assert.equal(last().playing, false)
})
test('拖动时短暂的零倍速不会把 Trancy 调到最小速度', () => {
  video.playbackRate = 1.2
  video.dispatchEvent(new Event('ratechange'))
  video.playbackRate = 0
  video.dispatchEvent(new Event('ratechange'))
  assert.equal(last().playing, false)
  assert.equal(last().rate, 1.2)
  video.playbackRate = 1
  video.dispatchEvent(new Event('ratechange'))
  assert.equal(last().rate, 1)
})
test('广告状态单独报告，播放器替换时解绑旧节点', () => {
  ad = 'ad-type-active'
  pump()
  assert.match(last().issue, /广告/)
  ad = 'ad-type-none'
  const previous = video
  video = create(10386.641)
  list = [video]
  pump()
  const count = messages.length
  previous.dispatchEvent(new Event('seeked'))
  assert.equal(messages.length, count)
  video.dispatchEvent(new Event('seeked'))
  assert.equal(last().issue, '')
  list = []
  pump()
  assert.equal(last(), null)
})
