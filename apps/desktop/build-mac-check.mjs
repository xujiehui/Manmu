import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Use the app's embedded Node instead of requiring a separate Node installation on Monterey.
const root = resolve(import.meta.dirname, '../..')
const output = join(root, 'work/release/intel')
const stage = mkdtempSync(join(tmpdir(), 'manmu-mac-check-'))
const kit = join(stage, 'Manmu-Mac-Check')
try {
  mkdirSync(output, { recursive: true })
  mkdirSync(join(kit, 'node_modules'), { recursive: true })
  for (const file of ['Check-Mac.command', 'verify.mjs']) {
    cpSync(join(import.meta.dirname, file), join(kit, file))
  }
  chmodSync(join(kit, 'Check-Mac.command'), 0o755)
  for (const dep of ['playwright', 'playwright-core']) {
    cpSync(join(root, 'node_modules', dep), join(kit, 'node_modules', dep), { recursive: true })
  }
  const archive = join(output, 'Manmu-Mac-Check.zip')
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', kit, archive])
  console.log('Mac check kit: ' + archive)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
