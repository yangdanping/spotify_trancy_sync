import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'

const read = (path) => readFileSync(new URL('../public/' + path, import.meta.url))

// Our encoder writes one unfiltered RGBA data chunk. Compare the entire halves,
// including antialiased edges, so an accidentally inverted icon fails the test.
function halves(name, size) {
  const png = read(name)
  assert.equal(png.readUInt32BE(16), size)
  assert.equal(png.readUInt32BE(20), size)
  assert.equal(png.toString('ascii', 37, 41), 'IDAT')
  const data = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)))
  const stride = 1 + 4 * size
  assert.equal(data.length, stride * size)
  return [data.subarray(0, data.length / 2), data.subarray(data.length / 2)]
}

test('工具栏的三种分辨率均以双灰启动，连接时仅点亮对应半圈', () => {
  const defaults = JSON.parse(read('manifest.json')).action.default_icon
  for (const n of [16, 32, 48]) {
    assert.equal(defaults[n], 'toolbar/offline-' + n + '.png')
    const [top, bottom] = halves(defaults[n], n)
    const [green, purple] = halves(n + '.png', n)
    assert.notDeepEqual(green, top)
    assert.notDeepEqual(purple, bottom)
    assert.deepEqual(halves('toolbar/spotify-' + n + '.png', n), [green, bottom])
    assert.deepEqual(halves('toolbar/trancy-' + n + '.png', n), [top, purple])
  }
})
