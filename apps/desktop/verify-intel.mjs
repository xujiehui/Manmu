import { execFileSync } from 'node:child_process'
import { accessSync, closeSync, constants, openSync, readdirSync, readSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const app = process.argv[2]
if (process.platform !== 'darwin' || process.argv.length !== 3 || !app?.endsWith('.app')) {
  console.error('Usage on macOS with Xcode Command Line Tools: node verify-intel.mjs "/path/to/Manmu Studio.app"')
  process.exit(2)
}
const contents = resolve(app, 'Contents')
const tool = (name, ...args) =>
  execFileSync('/usr/bin/' + name, args, { encoding: 'utf8', stdio: 'pipe' }).trim()

// Include extensionless executables and universal binaries, but skip framework symlink aliases.
const magic = new Set(['feedface', 'cefaedfe', 'feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca'])
function* machFiles(dir) {
  const header = Buffer.alloc(4)
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* machFiles(path)
    if (!entry.isFile()) continue
    const fd = openSync(path, 'r')
    let bytes
    try {
      bytes = readSync(fd, header)
    } finally {
      closeSync(fd)
    }
    if (bytes === 4 && magic.has(header.toString('hex'))) yield path
  }
}

function verifyBinary(path) {
  const archs = tool('lipo', '-archs', path)
  if (!archs.split(/\s+/).includes('x86_64')) throw Error('missing x86_64 (found ' + archs + ')')
  // otool-classic parses a trailing "(GPU)" or "(Renderer)" as an archive member.
  const output = tool('vtool', '-arch', 'x86_64', '-show-build', path)
  const minimum = output.match(/cmd LC_BUILD_VERSION\s+cmdsize \d+\s+platform (?:MACOS|1)\s+minos ([\d.]+)/i)?.[1]
    ?? output.match(/cmd LC_VERSION_MIN_MACOSX\s+cmdsize \d+\s+version ([\d.]+)/)?.[1]
  if (!minimum) throw Error('no macOS deployment target in x86_64 slice')
  const [major, minor = 0, patch = 0] = minimum.split('.').map(Number)
  if (major > 12 || (major === 12 && (minor || patch))) throw Error('requires macOS ' + minimum + ' (> 12.0)')
  if (tool('file', '-b', path).includes('executable')) accessSync(path, constants.X_OK)
  return minimum
}

function verify() {
  const info = JSON.parse(tool('plutil', '-convert', 'json', '-o', '-', join(contents, 'Info.plist')))
  const main = 'MacOS/' + info.CFBundleExecutable
  const required = {
    main: path => path === main,
    Helper: path => /^Frameworks\/.+ Helper\.app\/Contents\/MacOS\/.+ Helper$/.test(path),
    'Electron Framework': path => path.endsWith('/Electron Framework'),
    Canvas: path => path.endsWith('/@napi-rs/canvas-darwin-x64/skia.darwin-x64.node'),
    FFmpeg: path => path.endsWith('/@ffmpeg-installer/darwin-x64/ffmpeg'),
    FFprobe: path => path.endsWith('/@ffprobe-installer/darwin-x64/ffprobe'),
  }
  const errors = []
  if (!['12.0', '12.0.0'].includes(info.LSMinimumSystemVersion)) {
    errors.push('Info.plist: LSMinimumSystemVersion must be 12.0, got ' + info.LSMinimumSystemVersion)
  }
  let count = 0
  for (const path of machFiles(contents)) {
    const file = relative(contents, path)
    for (const [key, match] of Object.entries(required)) {
      if (match(file)) delete required[key]
    }
    try {
      const minimum = verifyBinary(path)
      console.log('x86_64 macOS ' + minimum + '  ' + file)
      count++
    } catch (error) {
      errors.push(file + ': ' + error.message)
    }
  }
  for (const name of Object.keys(required)) errors.push('Missing Mach-O: ' + name)
  if (errors.length) throw Error(errors.join('\n'))
  console.log('Intel macOS 12.0: Info.plist and ' + count + ' Mach-O files verified')
}

try {
  verify()
} catch (error) {
  console.error('Intel compatibility check failed:\n' + error.message)
  process.exitCode = 1
}
