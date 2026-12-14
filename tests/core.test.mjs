import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  emptyProfile,
  timeline,
  normalized,
  target,
  format,
  parseTime,
  validProfile,
  withAnchor,
  position,
} from '../src/core.ts'

const s = {
  id: 's',
  title: '#1675 - Quentin Tarantino',
  t: 30.922,
  duration: 10386.641,
  at: 1000,
  playing: true,
  rate: 1.5,
  issue: '',
}
const t = { id: 't', t: 31, duration: 10947 }
const base = emptyProfile()
test('时长差不能直接作为字幕补偿', () => {
  assert.equal(target(s, t, base, false, 1000).time, 30.922)
  assert.equal(format(10947 - 10386), '09:21')
  assert.equal(format(10892 - 10386), '08:26')
})
test('不同标点和大小写可匹配，集数必须一致', () => {
  assert.equal(normalized(s.title), normalized('#1675  quentin TARANTINO'))
  assert.notEqual(normalized(s.title), normalized('#1657  quentin TARANTINO'))
})
test('暂停锁定，倍速按消息采样时刻补偿，过期外推有上限', () => {
  assert.equal(position({ ...s, playing: false }, 4900), s.t)
  assert.equal(position(s, 1200), s.t + 0.3)
  assert.equal(position(s, 50000), s.t + 3)
  assert.equal(target(s, t, base, true, 1000).rate, 1.5)
  assert.equal(target({ ...s, issue: '缓冲' }, t, base, false, 1000).playing, false)
})
test('分段偏移在边界生效，向后拖动恢复原偏移', () => {
  const p = withAnchor(withAnchor(base, { s: 600, t: 650 }), { s: 100, t: 115 })
  for (const [a, b] of [
    [0, 0],
    [100, 115],
    [599, 614],
    [600, 650],
    [1000, 1050],
    [99, 99],
  ])
    assert.equal(timeline(a, p).time, b)
})
test('修改全局微调后重新校准不会重复叠加', () => {
  const p = withAnchor({ ...base, offset: 3 }, { s: 4, t: 8 })
  assert.equal(timeline(4, p).time, 8)
  assert.equal(withAnchor(p, { s: 4.1, t: 7 }).points.length, 1)
})
test('线性插值只用于连续变速，区间外斜率恢复 1', () => {
  const p = {
    ...base,
    linear: true,
    points: [
      { s: 10, t: 12 },
      { s: 110, t: 117 },
    ],
  }
  assert.ok(validProfile(p, 1000, 1000))
  assert.equal(timeline(50, p).time, 54)
  assert.equal(timeline(50, p).slope, 1.05)
  assert.equal(timeline(200, p).time, 207)
  assert.equal(timeline(0, p).time, 2)
})
test('拒绝顺序冲突、非数值、异常斜率和越界点', () => {
  for (const points of [
    [
      { s: 2, t: 7 },
      { s: 3, t: 4 },
    ],
    [{ s: 1, t: 10001 }],
    [{ s: NaN, t: 3 }],
    [
      { s: 2, t: 7 },
      { s: 4, t: 30 },
    ],
  ]) {
    assert.equal(validProfile({ ...base, linear: true, points }, 1000, 1000), false)
  }
})
test('负偏移片头与越界片尾都应暂停等待', () => {
  for (const offset of [-60, 200]) {
    const res = target(s, { ...t, duration: 100 }, { ...base, offset }, false, 1000)
    assert.equal(res.playing, false)
    assert.equal(res.time, offset < 0 ? 0 : 100)
  }
})
test('接受小时、分钟、秒与十分之一秒，排除歧义', () => {
  assert.equal(parseTime('3:02:27'), 10947)
  assert.equal(parseTime('62:01.5'), 3721.5)
  assert.equal(parseTime('93.7'), 93.7)
  assert.ok(Number.isNaN(parseTime('3:60:02')))
  assert.equal(format(3599.98, true), '1:00:00.0')
})
test('MV3 权限和站点范围', () => {
  const m = JSON.parse(readFileSync('public/manifest.json'))
  assert.equal(m.manifest_version, 3)
  assert.deepEqual(m.permissions, ['storage'])
  assert.equal(m.host_permissions, undefined)
  assert.deepEqual(
    new Set(m.content_scripts.flatMap((x) => x.matches)),
    new Set(['https://learn.trancy.org/*', 'https://open.spotify.com/*']),
  )
})
import { correlate } from '../src/core.ts'
test('合成音量包络能识别延迟和提前，响度改变不影响结果', () => {
  let seed = 672
  const seq = Array.from({ length: 600 }, () => ((seed = (seed * 16807) % 2147483647) % 45) - 60)
  for (const lag of [-96, 0, 61]) {
    const a = { start: 100, values: seq.slice(130, 450) },
      b = { start: 101, values: seq.slice(130 - lag, 450 - lag).map((x) => x * 0.75 + 2) }
    const r = correlate(a, b)
    assert.equal(r.t, 109 + lag / 20)
    assert.ok(r.score > 0.99)
  }
})
test('静音、重复音、错误状态均不能生成校准点', () => {
  for (const values of [Array(320).fill(-80), Array.from({ length: 320 }, (_, i) => i % 21), []]) {
    assert.equal(correlate({ start: 1, values }, { start: 30, values }), undefined)
  }
})

test('Trancy 独有区间按物理起止时间跳过，往回拖动也可逆', () => {
  const p = {
    ...base,
    cuts: [
      { side: 'trancy', start: 60, end: 70 },
      { side: 'trancy', start: 110, end: 125 },
    ],
  }
  for (const [x, y] of [
    [0, 0],
    [59, 59],
    [60, 70],
    [99, 109],
    [100, 125],
    [200, 225],
    [40, 40],
  ])
    assert.equal(timeline(x, p).time, y)
})
test('Spotify 多出片段，Trancy 在整段内暂停，结束时继续', () => {
  const p = { ...base, cuts: [{ side: 'spotify', start: 12, end: 30 }] }
  for (const [x, y, playing] of [
    [11, 11, true],
    [12, 12, false],
    [25, 12, false],
    [30, 12, true],
    [80, 62, true],
  ]) {
    const result = target({ ...s, t: x }, t, p, false, 1000)
    assert.equal(result.time, y)
    assert.equal(result.playing, playing)
  }
})
test('两边区间和既有校准点同时使用，补偿不会加两次', () => {
  let p = withAnchor(base, { s: 100, t: 120 })
  p.cuts = [
    { side: 'trancy', start: 30, end: 60 },
    { side: 'spotify', start: 50, end: 60 },
  ]
  assert.ok(validProfile(p, 200, 200))
  for (const [x, y] of [
    [30, 60],
    [55, 80],
    [60, 80],
    [99, 119],
    [100, 120],
    [130, 150],
  ])
    assert.equal(timeline(x, p).time, y)
  p.linear = true
  assert.equal(timeline(70, p).time, 90)
})
test('拒绝越界、同侧重叠、倒序和覆盖对白校准点的插播段', () => {
  const cut = { side: 'trancy', start: 12, end: 15 }
  for (const cuts of [
    [cut, cut],
    [{ ...cut, start: 20 }],
    [{ ...cut, end: 250 }],
    [{ ...cut, side: 'invalid' }],
  ]) {
    assert.equal(validProfile({ ...base, cuts }, 200, 200), false)
  }
  assert.equal(validProfile({ ...base, cuts: [cut], points: [{ s: 10, t: 14 }] }, 200, 200), false)
})
