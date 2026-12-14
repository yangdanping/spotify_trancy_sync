import test from 'node:test'
import assert from 'node:assert/strict'
const event = () => {
  const listeners = []
  return {
    addListener: (fn) => listeners.push(fn),
    emit: (...args) => listeners.forEach((fn) => fn(...args)),
  }
}
const open = event(),
  storage = {},
  tabs = new Map()
const icons = [],
  titles = []
globalThis.chrome = {
  action: {
    setBadgeText: async () => {},
    setIcon: async ({ path }) => {
      icons.push(path)
    },
    setTitle: async ({ title }) => {
      titles.push(title)
    },
  },
  runtime: { onConnect: open, id: 'self', getURL: (name) => 'chrome-extension://self/' + name },
  storage: {
    local: {
      get: async () => storage,
      set: async (data) => Object.assign(storage, structuredClone(data)),
    },
  },
  tabs: {
    get: async (id) => tabs.get(id),
    update: async (id, muted) => tabs.set(id, { mutedInfo: { extensionId: 'self', ...muted } }),
  },
}
await import('../src/background.ts')
const tick = () => new Promise((resolve) => setImmediate(resolve))
function connect(name, id, origin) {
  tabs.set(id, { mutedInfo: { muted: false } })
  const messages = []
  const peer = {
    name,
    sender:
      name === 'popup'
        ? { url: chrome.runtime.getURL('popup.html') }
        : { tab: { id }, origin, frameId: 0 },
    messages,
    postMessage: (data) => messages.push(structuredClone(data)),
    onMessage: event(),
    onDisconnect: event(),
  }
  open.emit(peer)
  return {
    messages,
    send: peer.onMessage.emit,
    close: () => peer.onDisconnect.emit(),
    last: () => messages.at(-1),
    sample: (t, playing, extras = {}) =>
      peer.onMessage.emit({
        data: {
          id: name,
          at: Date.now(),
          duration: 10400,
          title: '#1675 Quentin Tarantino',
          playing,
          rate: 1,
          t,
          kind: name === 'spotify' ? 'video' : '独立音频',
          ...extras,
        },
      }),
  }
}
const sp = () => connect('spotify', 1, 'https://open.spotify.com')
const tr = () => connect('trancy', 2, 'https://learn.trancy.org')
const popup = () => connect('popup', 3)
test('跨窗口配对、隔离不匹配的单集，断开后释放', () => {
  const a = sp(),
    b = tr(),
    p = popup()
  a.sample(30, true)
  b.sample(44, false, { title: 'completely different' })
  assert.equal(p.last().available, false)
  assert.equal(b.messages.filter((m) => m.cmd).length, 0)
  b.sample(44, false)
  assert.equal(p.last().available, true)
  assert.equal(b.last().cmd.playing, true)
  a.sample(150, false, { rate: 1.25 })
  assert.equal(b.last().cmd.time, 150)
  assert.equal(b.last().cmd.rate, 1.25)
  assert.equal(b.last().cmd.playing, false)
  const count = b.messages.length
  for (let i = 0; i < 20; i++) b.sample(150, false)
  assert.equal(b.messages.length, count)
  assert.ok(a.messages.every((x) => x.read))
  a.close()
  assert.equal(b.last().cmd, null)
  const c = sp()
  c.sample(20, false)
  assert.equal(b.last().cmd.time, 20)
  c.close()
  b.close()
  p.close()
})
test('只信任相应站点顶层的连接', () => {
  const a = connect('spotify', 1, 'https://example.com'),
    b = tr(),
    p = popup()
  a.sample(30, true)
  b.sample(31, true)
  assert.equal(p.last().s, undefined)
  a.close()
  b.close()
  p.close()
})
test('校准持久化、暂停、恢复、时长变更保护', () => {
  const a = sp(),
    b = tr(),
    p = popup()
  a.sample(40, false)
  b.sample(41, false)
  const pair = p.last().pair
  p.send({ action: 'offset', pair, value: 1.5 })
  assert.equal(storage.profiles[pair].offset, 1.5)
  assert.equal(b.last().cmd.time, 41.5)
  p.send({ action: 'enable', value: false })
  assert.equal(b.last().cmd, null)
  a.sample(80, false)
  assert.equal(b.last().cmd, null)
  p.send({ action: 'now', pair })
  assert.equal(b.last().cmd.time, 81.5)
  b.sample(81.5, false, { duration: 10455 })
  assert.equal(p.last().available, false)
  assert.equal(b.last().cmd, null)
  p.send({ action: 'reset', pair })
  assert.equal(b.last().cmd.time, 80)
  a.close()
  b.close()
  p.close()
})
test('页面控件回退先静音，退出后恢复本扩展设置的静音', async () => {
  const a = sp(),
    b = tr()
  a.sample(40, true)
  b.sample(35, false, { id: 'fallback', kind: '页面控件' })
  await tick()
  assert.ok(tabs.get(2).mutedInfo.muted)
  assert.equal(b.last().cmd.playing, true)
  a.close()
  await tick()
  assert.equal(tabs.get(2).mutedInfo.muted, false)
  b.close()
})
test('标记开始后弹窗可关闭，复开时恢复草稿，保存、删除并复原', () => {
  const a = sp(),
    b = tr()
  let p = popup()
  a.sample(65, false)
  b.sample(65, false)
  const pair = p.last().pair
  p.send({ action: 'beginCut', pair, side: 'trancy', start: 30 })
  assert.equal(b.last().cmd, null)
  assert.equal(p.last().enabled, false)
  p.close()
  p = popup()
  assert.equal(p.last().profile.draft.start, 30)
  p.send({ action: 'saveCut', pair, start: 30, end: 27 })
  assert.equal(p.last().enabled, false)
  p.send({ action: 'saveCut', pair, start: 30, end: 42 })
  assert.equal(p.last().enabled, true)
  assert.equal(b.last().cmd.time, 77)
  assert.equal(storage.profiles[pair].cuts[0].end, 42)
  p.send({ action: 'deleteCut', pair, side: 'trancy', start: 30 })
  assert.equal(b.last().cmd.time, 65)
  assert.equal(storage.profiles[pair], undefined)
  p.send({ action: 'beginCut', pair, side: 'spotify', start: 55 })
  p.send({ action: 'cancelCut', pair })
  assert.equal(p.last().enabled, true)
  assert.equal(storage.profiles[pair], undefined)
  a.close()
  b.close()
  p.close()
})
test('从播放器重新可见时无需等待下一轮心跳', () => {
  const a = sp(),
    b = tr()
  a.sample(100, true)
  b.sample(100, true, { hidden: true })
  const before = b.messages.length
  b.sample(96, false, { hidden: false })
  assert.equal(b.messages.length, before + 1)
  assert.equal(b.last().cmd.force, true)
  assert.equal(b.last().cmd.playing, true)
  a.close()
  b.close()
})
test('全局双箭头按两端分别点亮，暂停、变速和开关同步不重复绘制', async () => {
  await tick()
  assert.equal(icons.at(-1)[32], 'toolbar/offline-32.png')
  const a = sp(),
    b = tr()
  a.sample(0, false)
  await tick()
  assert.equal(icons.at(-1)[16], 'toolbar/spotify-16.png')
  assert.match(titles.at(-1), /Spotify 视频 · 已连接\nTrancy 字幕 · 未连接/)
  b.sample(0, false)
  await tick()
  assert.deepEqual(icons.at(-1), { 16: '16.png', 32: '32.png', 48: '48.png' })
  const count = icons.length,
    hints = titles.length
  const p = popup()
  p.send({ action: 'enable', value: false })
  for (let i = 0; i < 10; i++) {
    a.sample(i, !!(i % 2), { rate: 1.2 })
    b.sample(i, false, { hidden: true, muted: true })
  }
  p.send({ action: 'enable', value: true })
  await tick()
  assert.equal(icons.length, count)
  assert.equal(titles.length, hints)
  a.close()
  await tick()
  assert.equal(icons.at(-1)[32], 'toolbar/trancy-32.png')
  assert.match(titles.at(-1), /Spotify 视频 · 未连接\nTrancy 字幕 · 已连接/)
  b.close()
  p.close()
  await tick()
  assert.equal(icons.at(-1)[48], 'toolbar/offline-48.png')
})
test('独立的连接状态不等同于配对，媒体失效和恢复只影响对应箭头', async () => {
  const a = sp(),
    b = tr()
  a.sample(20, false)
  b.sample(30, true, { title: 'another episode' })
  await tick()
  assert.equal(icons.at(-1)[32], '32.png')
  assert.match(titles.at(-1), /暂未配对/)
  b.sample(30, false, { unavailable: true })
  await tick()
  assert.equal(icons.at(-1)[32], 'toolbar/spotify-32.png')
  b.sample(40, false)
  a.sample(40, false, { unavailable: true })
  await tick()
  assert.equal(icons.at(-1)[32], 'toolbar/trancy-32.png')
  a.sample(40, false, { issue: 'Spotify 缓冲中' })
  await tick()
  assert.equal(icons.at(-1)[32], '32.png')
  assert.doesNotMatch(titles.at(-1), /暂未配对/)
  b.send({ data: null })
  await tick()
  assert.equal(icons.at(-1)[32], 'toolbar/spotify-32.png')
  a.close()
  b.close()
  await tick()
})
test('短时间多次断开与重连，旧图标的异步结果不会覆盖最新状态', async () => {
  const original = chrome.action.setIcon
  let release
  chrome.action.setIcon = ({ path }) =>
    new Promise((resolve) => {
      release = () => {
        icons.push(path)
        resolve()
      }
    })
  const a = sp(),
    b = tr()
  try {
    a.sample(0, false)
    b.sample(0, false)
    a.close()
    chrome.action.setIcon = original
    release()
    await tick()
    assert.equal(icons.at(-1)[32], 'toolbar/trancy-32.png')
  } finally {
    chrome.action.setIcon = original
    b.close()
  }
  await tick()
})
test('停止上报的播放器自动变灰，心跳恢复重新点亮', async () => {
  const a = sp(),
    b = tr()
  try {
    a.sample(0, false, { at: Date.now() - 15975 })
    b.sample(0, false)
    await new Promise((resolve) => setTimeout(resolve, 55))
    assert.equal(icons.at(-1)[32], 'toolbar/trancy-32.png')
    a.sample(20, false)
    await tick()
    assert.equal(icons.at(-1)[32], '32.png')
  } finally {
    a.close()
    b.close()
  }
})

test('同一 Trancy 标签刷新，标题延迟出现后跟随暂停位置，拒绝其他单集', async () => {
  const a = sp(),
    b = tr(),
    p = popup()
  let refreshed
  try {
    a.sample(249.5, false)
    b.sample(249.5, false)
    const pair = p.last().pair
    assert.ok(pair)
    b.close()
    refreshed = tr()
    refreshed.sample(290.8, false, { title: '' })
    await tick()
    assert.equal(p.last().available, false)
    assert.match(p.last().status, /等待 Trancy 单集标题/)
    assert.match(titles.at(-1), /Trancy 字幕 · 等待单集标题/)
    assert.equal(icons.at(-1)[32], 'toolbar/spotify-32.png')
    refreshed.sample(290.8, false, { title: '#1676 - Quentin Tarantino' })
    assert.equal(p.last().status, '单集标题不一致')
    assert.equal(refreshed.messages.filter((m) => m.cmd).length, 0)
    refreshed.sample(290.8, false, { title: '#1675 - Quentin Tarantino' })
    await tick()
    assert.equal(p.last().pair, pair)
    assert.equal(icons.at(-1)[32], '32.png')
    assert.equal(refreshed.last().cmd.time, 249.5)
    assert.equal(refreshed.last().cmd.force, true)
    assert.equal(refreshed.last().cmd.playing, false)
    a.sample(249.5, true)
    assert.equal(refreshed.last().cmd.playing, true)
  } finally {
    a.close()
    refreshed?.close()
    p.close()
  }
})

test('同标签新端口先到，迟到的旧消息和断开不影响配对，另一标签仍冲突', () => {
  const a = sp(),
    old = tr(),
    p = popup()
  a.sample(1100, true)
  old.sample(100, false)
  const b = tr()
  try {
    b.sample(0, false)
    assert.equal(p.last().matches, 1)
    assert.equal(b.last().cmd.playing, true)
    old.sample(300, true)
    old.close()
    assert.equal(p.last().t.t, 0)
    assert.equal(p.last().available, true)
    const other = connect('trancy', 8, 'https://learn.trancy.org')
    other.sample(0, false)
    assert.equal(p.last().available, false)
    other.close()
    assert.equal(p.last().available, true)
    assert.ok(a.messages.every((m) => m.read))
  } finally {
    old.close()
    a.close()
    b.close()
    p.close()
  }
})

test('暂停期间进度条或同类型媒体后挂载，马上下发一次新指令', () => {
  const a = sp(),
    b = tr()
  try {
    a.sample(1200, false)
    b.sample(0, false, { revision: 1 })
    const before = b.messages.length
    b.sample(0, false, { revision: 2 })
    b.sample(0, false, { revision: 2 })
    assert.equal(b.messages.length, before + 1)
    assert.equal(b.last().cmd.time, 1200)
    assert.equal(b.last().cmd.force, true)
  } finally {
    a.close()
    b.close()
  }
})

test('恢复草稿有工具栏提示，保存第二段不改第一段、微调或对白点', async () => {
  const a = sp(),
    b = tr(),
    p = popup()
  const badges = []
  chrome.action.setBadgeText = async ({ text }) => badges.push(text)
  a.sample(1174.1, false)
  b.sample(1370, false)
  const pair = p.last().pair
  const startCut = (start) => p.send({ action: 'beginCut', pair, side: 'trancy', start })
  const save = (start, end) => p.send({ action: 'saveCut', pair, start, end })
  try {
    p.send({ action: 'offset', pair, value: 0.3 })
    p.send({ action: 'add', pair, point: { s: 20, t: 20.3 } })
    startCut(416.8)
    save(416.8, 591.1)
    const first = structuredClone(storage.profiles[pair])
    startCut(1367.2)
    b.close()
    const refreshed = tr()
    try {
      refreshed.sample(1370, false, { visibleTime: 0 })
      await tick()
      assert.equal(p.last().enabled, false)
      assert.equal(refreshed.messages.filter((x) => x.cmd).length, 0)
      assert.match(titles.at(-1), /插播/)
      assert.equal(badges.at(-1), '!')
      save(1363, 1493)
      assert.equal(badges.at(-1), '')
      assert.equal(p.last().enabled, true)
      const { draft, cuts, ...rest } = storage.profiles[pair]
      assert.equal(draft, undefined)
      assert.deepEqual(cuts, [first.cuts[0], { side: 'trancy', start: 1363, end: 1493 }])
      assert.deepEqual({ ...rest, cuts: first.cuts, draft: undefined }, first)
      assert.ok(Math.abs(refreshed.last().cmd.time - 1348.7) < 0.001)
      a.sample(1200, false)
      assert.ok(Math.abs(refreshed.last().cmd.time - 1504.6) < 0.001)
    } finally {
      p.send({ action: 'reset', pair })
      refreshed.close()
    }
  } finally {
    a.close()
    p.close()
  }
})

test('端口探活不覆盖最后一份媒体样本', () => {
  const a = sp(),
    b = tr(),
    p = popup()
  try {
    a.sample(45, false)
    b.sample(45, false)
    b.send({ ping: true })
    assert.equal(b.last().pong, true)
    assert.equal(p.last().available, true)
  } finally {
    a.close()
    b.close()
    p.close()
  }
})
