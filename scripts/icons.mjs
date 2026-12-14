import { deflateSync, crc32 } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
const num = (x) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(x)
  return b
}
function chunk(tag, b) {
  const data = Buffer.concat([Buffer.from(tag), b])
  return Buffer.concat([num(b.length), data, num(crc32(data))])
}
const green = [78, 236, 146],
  violet = [186, 157, 255],
  gray = [104, 109, 114]
function draw(n, name, top, bottom) {
  const buf = Buffer.alloc(n * (4 * n + 1))
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const sums = [0, 0, 0, 0]
      for (let j = 0; j < 4; j++)
        for (let i = 0; i < 4; i++) {
          let u = ((x + (i + 0.5) / 4) * 32) / n - 16,
            v = ((y + (j + 0.5) / 4) * 32) / n - 16
          if (Math.hypot(Math.max(0, Math.abs(u) - 8), Math.max(0, Math.abs(v) - 8)) > 8) continue
          const upper = v < 0
          if (!upper) {
            u = -u
            v = -v
          }
          const stroke = Math.abs(Math.hypot(u, v) - 9.4) < 1.8 && v < -0.7 && u < 7.8
          const head =
            (u >= 2 && u <= 10.5 && v >= -4.5 && v <= -2) ||
            (u >= 8 && u <= 10.5 && v >= -10.5 && v <= -2)
          const c = stroke || head ? (upper ? top : bottom) : [19, 23, 26]
          for (let k = 0; k < 3; k++) sums[k] += c[k]
          sums[3]++
        }
      const idx = y * (4 * n + 1) + 1 + 4 * x
      for (let k = 0; k < 3; k++) buf[idx + k] = Math.round(sums[k] / (sums[3] || 1))
      buf[idx + 3] = Math.round((sums[3] * 255) / 16)
    }
  writeFileSync(
    'public/' + name + n + '.png',
    Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk('IHDR', Buffer.concat([num(n), num(n), Buffer.from([8, 6, 0, 0, 0])])),
      chunk('IDAT', deflateSync(buf)),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  )
}

mkdirSync('public/toolbar', { recursive: true })
for (const n of [16, 32, 48, 128]) {
  draw(n, '', green, violet)
  if (n === 128) continue
  draw(n, 'toolbar/offline-', gray, gray)
  draw(n, 'toolbar/spotify-', green, gray)
  draw(n, 'toolbar/trancy-', gray, violet)
}
