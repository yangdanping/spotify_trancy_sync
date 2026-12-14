import test from 'node:test'
import assert from 'node:assert/strict'

const ports = [],
  timers = new Map(),
  commands = []
let now = 100000,
  pump,
  timer = 0
Date.now = () => now
globalThis.location = { hostname: 'learn.trancy.org', pathname: '/practice/test' }
globalThis.document = new EventTarget()
globalThis.window = Object.assign(new EventTarget(), {
  setTimeout(fn) {
    timers.set(++timer, fn)
    return timer
  },
  clearTimeout(id) {
    timers.delete(id)
  },
})
globalThis.chrome = {
  runtime: {
    id: 'test',
    connect() {
      const p = {
        sent: [],
        onDisconnect: {
          addListener(fn) {
            p.drop = fn
          },
        },
        onMessage: {
          addListener(fn) {
            p.receive = fn
          },
        },
        postMessage(m) {
          p.sent.push(m)
        },
        disconnect() {
          p.closed = true
        },
      }
      ports.push(p)
      return p
    },
  },
}
let revision = 1
const report = () =>
  document.dispatchEvent(
    new CustomEvent('sts:trancy:1:state', {
      detail: {
        id: 'test',
        title: 'test',
        t: 1370,
        visibleTime: 0,
        duration: 10947,
        rate: 1,
        kind: '独立音频',
        revision,
      },
    }),
  )
document.addEventListener('sts:trancy:1:cmd', ({ detail }) => {
  if (detail === 'read') report()
  else commands.push(detail)
})
const oldInterval = globalThis.setInterval
globalThis.setInterval = (fn) => {
  pump = fn
}
await import('../src/content.ts')
globalThis.setInterval = oldInterval
function runTimers() {
  const scheduled = [...timers.values()]
  timers.clear()
  scheduled.forEach((fn) => fn())
}
test('同一暂停位置的挂载通知绕过节流', () => {
  const p = ports.at(-1)
  const count = p.sent.length
  revision++
  report()
  assert.equal(p.sent.length, count + 1)
  assert.equal(p.sent.at(-1).data.revision, revision)
})
test('端口断开重连重发当前样本，旧端口的控制消息失效', () => {
  const old = ports.at(-1)
  old.drop()
  runTimers()
  const next = ports.at(-1)
  assert.notEqual(old, next)
  assert.equal(next.sent.at(-1).data.t, 1370)
  old.receive({ cmd: { time: 0 } })
  assert.equal(commands.at(-1), 'stop')
})
test('pagehide 取消重连，pageshow 再建一个端口', () => {
  const count = ports.length
  ports.at(-1).drop()
  window.dispatchEvent(new Event('pagehide'))
  runTimers()
  const hidden = ports.length
  window.dispatchEvent(new Event('pageshow'))
  assert.equal(hidden, count)
  assert.equal(ports.length, count + 1)
})
test('端口无响应时主动重连，有响应时不打断跟随', () => {
  const p = ports.at(-1)
  now += 9000
  pump()
  assert.equal(p.sent.at(-1).ping, true)
  const before = commands.length
  p.receive({ pong: true })
  assert.equal(commands.length, before)
  now += 9000
  pump()
  assert.equal(ports.at(-1), p)
  now += 6000
  pump()
  runTimers()
  assert.notEqual(ports.at(-1), p)
  assert.equal(ports.at(-1).sent.at(-1).data.t, 1370)
})
