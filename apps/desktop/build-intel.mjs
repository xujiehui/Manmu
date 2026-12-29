import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

if (process.platform !== 'darwin') throw Error('Intel DMG 需要在 macOS 上构建')
const root = resolve(import.meta.dirname, '../..')
const output = join(root, 'work/release/intel')
const desktop = JSON.parse(readFileSync(join(import.meta.dirname, 'package.json')))
const name = desktop.build.productName
const dmg = name + '-' + desktop.version + '-intel-x64.dmg'
const electron = join(root, 'node_modules/electron')
const { version } = JSON.parse(readFileSync(join(electron, 'package.json')))
const zipName = 'electron-v' + version + '-darwin-x64.zip'
const zip = join(root, 'work/electron-cache/intel', zipName)
const args = [
  '--mac', 'dmg', '--x64',
  '--config.electronVersion=' + version,
  '--config.directories.output=' + output,
  '--config.dmg.artifactName=' + dmg,
]
if (existsSync(zip)) {
  const checksums = JSON.parse(readFileSync(join(electron, 'checksums.json')))
  if (createHash('sha256').update(readFileSync(zip)).digest('hex') !== checksums[zipName]) {
    throw Error('Intel Electron 校验失败：' + zip)
  }
  args.push('--config.electronDist=' + zip)
}

// npm resolves platform-specific optional dependencies at install time, not packaging time.
const stage = mkdtempSync(join(tmpdir(), 'manmu-intel-'))
try {
  for (const path of ['package.json', 'package-lock.json', 'apps/api', 'apps/desktop',
    'apps/web/package.json', 'apps/web/dist', 'packages/core', 'packages/media']) {
    cpSync(join(root, path), join(stage, path), {
      recursive: true,
      filter: source => basename(source) !== 'node_modules',
    })
  }
  execFileSync('npm', ['ci', '--os=darwin', '--cpu=x64', '--omit=dev', '--include=optional',
    '--ignore-scripts', '--no-audit', '--no-fund', '-w', '@manmu/desktop'], { cwd: stage, stdio: 'inherit' })
  const modules = join(stage, 'node_modules')
  for (const tool of ['ffmpeg', 'ffprobe']) {
    chmodSync(join(modules, '@' + tool + '-installer/darwin-x64', tool), 0o755)
  }
  // Bare's optional prebuilds are for a different JS runtime, including iOS and macOS 13.
  for (const name of ['bare-buffer', 'bare-fs', 'bare-path', 'bare-url']) {
    rmSync(join(modules, name, 'prebuilds'), { recursive: true, force: true })
  }
  execFileSync(join(root, 'node_modules/.bin/electron-builder'), args, {
    cwd: join(stage, 'apps/desktop'), stdio: 'inherit',
  })
  const image = join(output, dmg)
  const mount = join(stage, 'mounted')
  mkdirSync(mount)
  execFileSync('hdiutil', ['verify', image], { stdio: 'inherit' })
  execFileSync('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, image])
  try {
    execFileSync(process.execPath, [join(import.meta.dirname, 'verify-intel.mjs'),
      join(mount, name + '.app')], { stdio: 'inherit' })
  } finally {
    execFileSync('hdiutil', ['detach', mount])
  }
  console.log('Verified Intel DMG: ' + image)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
