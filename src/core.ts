export const emptyProfile = (): Profile => ({ offset: 0, points: [], linear: false })
export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))
export const normalized = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
export const position = (x: Sample, now = Date.now()) =>
  clamp(x.t + (x.playing ? (clamp(now - x.at, 0, 2000) * x.rate) / 1000 : 0), 0, x.duration)
// Remove extra sections on the physical track before calibration. A point inside
// a source-only section holds the same programme time through the entire section.
function compact(t: number, side: Side, cuts: Cut[]) {
  let removed = 0,
    hold = false
  for (const c of cuts) {
    if (c.side !== side || t < c.start) continue
    removed += Math.min(t, c.end) - c.start
    if (t < c.end) hold = true
  }
  return { t: t - removed, hold }
}
// Restore Trancy's physical clock, choosing the end at every jump boundary.
function expand(t: number, cuts: Cut[]) {
  for (const c of cuts) if (c.side === 'trancy' && t >= c.start - 1e-8) t += c.end - c.start
  return t
}
function adjustedPoints(p: Profile) {
  if (!p.cuts?.length) return p.points
  return p.points.map((pt) => ({
    s: compact(pt.s, 'spotify', p.cuts!).t,
    t: compact(pt.t + p.offset, 'trancy', p.cuts!).t - p.offset,
  }))
}
export function timeline(raw: number, profile: Profile) {
  const cuts = profile.cuts || []
  const { t, hold } = compact(raw, 'spotify', cuts)
  let delta = 0,
    slope = 1
  const { linear, offset } = profile
  const points = adjustedPoints(profile)
  const next = points.findIndex((p) => p.s > t)
  const prev = next === -1 ? points.at(-1) : points[next - 1]
  if (prev) {
    delta = prev.t - prev.s
    if (linear && next >= 0) {
      const b = points[next]
      slope = (b.t - prev.t) / (b.s - prev.s)
      delta += (t - prev.s) * (slope - 1)
    }
  } else if (linear && points.length) delta = points[0].t - points[0].s
  const time = expand(t + delta + offset, cuts)
  return { time, delta: time - raw, slope, hold }
}
export function withAnchor(profile: Profile, point: Anchor) {
  const points = profile.points.filter((p) => Math.abs(p.s - point.s) > 0.25)
  points.push({ s: point.s, t: point.t - profile.offset })
  points.sort((a, b) => a.s - b.s)
  return { ...profile, points }
}
export function validProfile(p: Profile, sd: number, td: number) {
  const cuts = p.cuts || []
  const ends = { spotify: 0, trancy: 0 }
  if (cuts.length > 100) return false
  for (const c of cuts) {
    if (
      (c.side !== 'spotify' && c.side !== 'trancy') ||
      !Number.isFinite(c.start) ||
      !Number.isFinite(c.end) ||
      c.start < ends[c.side] ||
      c.end - c.start < 0.25 ||
      c.end > (c.side === 'spotify' ? sd : td)
    )
      return false
    ends[c.side] = c.end
  }
  if (
    p.draft &&
    (!Number.isFinite(p.draft.start) ||
      p.draft.start < 0 ||
      !['trancy', 'spotify'].includes(p.draft.side) ||
      p.draft.start >= (p.draft.side === 'spotify' ? sd : td))
  )
    return false
  if (
    !Array.isArray(p.points) ||
    p.points.some(
      (pt) =>
        pt.s > sd ||
        pt.t + p.offset > td ||
        compact(pt.s, 'spotify', cuts).hold ||
        compact(pt.t + p.offset, 'trancy', cuts).hold,
    )
  )
    return false
  return (
    Number.isFinite(p.offset) &&
    Math.abs(p.offset) <= 3600 &&
    typeof p.linear === 'boolean' &&
    Array.isArray(p.points) &&
    p.points.length <= 100 &&
    adjustedPoints(p).every(({ s, t }, i, a) => {
      if (
        !Number.isFinite(t) ||
        !(Number.isFinite(s) && s >= 0 && s <= sd && t + p.offset >= 0 && t + p.offset <= td)
      )
        return false
      if (!i) return true
      const ds = s - a[i - 1].s,
        dt = t - a[i - 1].t
      return ds > 0.24 && dt > 0 && (!p.linear || (dt / ds >= 0.8 && dt / ds <= 1.2))
    })
  )
}
export const format = (sec: number, precise = false) => {
  const deci = Math.round(Math.max(0, sec) * 10),
    n = precise ? Math.floor(deci / 10) : Math.floor(Math.max(0, sec))
  const two = (v: number) => String(v).padStart(2, '0')
  return (
    (n >= 3600 ? Math.floor(n / 3600) + ':' : '') +
    two(Math.floor(n / 60) % 60) +
    ':' +
    two(n % 60) +
    (precise ? '.' + (deci % 10) : '')
  )
}
export function parseTime(s: string) {
  if (!/^\d+(?::\d{1,2}){0,2}(?:\.\d+)?$/.test(s.trim())) return NaN
  return s
    .trim()
    .split(':')
    .reduce((v, n, i) => (i > 0 && Number(n) >= 60 ? NaN : v * 60 + Number(n)), 0)
}
export function target(s: Sample, t: Sample, p: Profile, force: boolean, now = Date.now()): Command {
  const { time, slope, hold } = timeline(position(s, now), p)
  return {
    id: t.id,
    at: now,
    time: clamp(time, 0, t.duration),
    rate: clamp(s.rate * slope, 0.25, 4),
    playing: s.playing && !hold && time >= 0 && time < t.duration && !s.issue,
    force,
  }
}

// At 20 bins per second, compare only offsets with at least 10 s of overlap.
// A weak or ambiguous correlation should not yield a calibration point.
export function correlate(a: Envelope, b: Envelope) {
  if (a.error || b.error || ![a.start, b.start].every(Number.isFinite)) return
  const scores: { lag: number; score: number }[] = []
  for (let lag = -120; lag <= 120; lag++) {
    const start = Math.max(-lag, 0),
      end = Math.min(a.values.length, b.values.length - lag)
    const n = end - start
    if (n < 200) continue
    let x = 0,
      y = 0,
      xx = 0,
      yy = 0,
      xy = 0
    for (let i = start; i < end; i++) {
      const u = a.values[i],
        v = b.values[i + lag]
      x += u
      y += v
      xx += u * u
      yy += v * v
      xy += u * v
    }
    const vx = xx - (x * x) / n,
      vy = yy - (y * y) / n
    if (vx < 4 * n || vy < 4 * n) continue
    scores.push({ lag, score: (xy - (x * y) / n) / Math.sqrt(vx * vy) })
  }
  scores.sort((x, y) => y.score - x.score)
  const best = scores[0]
  if (
    !best ||
    best.score < 0.72 ||
    scores.some((p) => Math.abs(best.lag - p.lag) > 4 && p.score > best.score - 0.12)
  )
    return
  return { s: a.start + 8, t: b.start + 8 + best.lag / 20, score: best.score }
}
