import { stripTypeScriptTypes } from 'node:module'
import { cpSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const out = 'dist'
rmSync(out, { recursive: true, force: true })
cpSync('public', out, { recursive: true })
for (const file of readdirSync('src')) {
  if (!file.endsWith('.ts') || file.endsWith('.d.ts')) continue
  if (file === 'fingerprint.ts') continue
  const source = readFileSync(join('src', file), 'utf8')
  const helper = () => readFileSync('src/fingerprint.ts', 'utf8')
  const js = stripTypeScriptTypes(source.replace('/* inline fingerprint */', helper), {
    mode: 'strip',
  }).replaceAll(/(from ['"]\.\/\w+)\.ts(['"])/g, '$1.js$2')
  writeFileSync(join(out, file.replace(/\.ts$/, '.js')), js)
}
console.log('已构建', new URL('../dist/', import.meta.url).pathname)
