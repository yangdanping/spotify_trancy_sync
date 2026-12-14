import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync, cpSync, readFileSync } from 'node:fs'
const dest = join(homedir(), 'Applications', 'Chrome Apps.localized', 'Spotify × Trancy Sync')
if (
  existsSync(dest) &&
  JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8')).name !== 'Spotify × Trancy Sync'
)
  throw Error('目标目录不是本扩展，已停止。')
cpSync('dist', dest, { recursive: true })
console.log('已发布至', dest, '。请在 chrome://extensions 重新加载扩展，再刷新两个播放器。')
