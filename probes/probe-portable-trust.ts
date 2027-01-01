// A legacy marker and a trusted ancestor must not pre-authorize a child.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const root = mkdtempSync(join(tmpdir(), 'trust-'))
const child = join(root, 'C')
const config = join(root, '.claude')
const accepted = join(root, 'Accepted')
for (const [index, dir] of [root, child, accepted].entries()) {
  mkdirSync(join(dir, '.claude'), { recursive:true })
  writeFileSync(join(dir, '.claude/project-id'), String(index).repeat(32))
  writeFileSync(join(dir, '.claude/.claude-portable'), '')
}
process.env.CLAUDE_CONFIG_DIR = config
delete process.env.FLORIA_PORTABLE_ROOT
writeFileSync(join(config,'.claude.json'), JSON.stringify({
  projects: Object.fromEntries([root,accepted].map(p=>[p.replaceAll('\\','/'), {hasTrustDialogAccepted:true}]))
}))
// A working directory below a nested project must not inherit the outer Git key.
if (process.argv.includes('--git')) mkdirSync(join(root, '.git'))
const legacy = process.argv.includes('--legacy')
const start = legacy ? join(root, 'Legacy') : child
if (legacy) mkdirSync(join(start, '.claude', 'projects'), { recursive: true })
const cwd = process.argv.includes('--below') ? join(start, 'src') : start
mkdirSync(cwd, { recursive: true })
process.chdir(cwd)
const { isPathTrusted, checkHasTrustDialogAccepted, enableConfigs, getProjectPathForConfig } = await import('../src/utils/config.js')
enableConfigs()
assert.equal(getProjectPathForConfig(), (process.argv.includes('--git') ? start : cwd).replaceAll('\\', '/'))
assert.equal(checkHasTrustDialogAccepted(),false)
assert.equal(isPathTrusted(cwd),false)
assert.equal(isPathTrusted(child),false)
assert.equal(isPathTrusted(root),true)
assert.equal(isPathTrusted(accepted),true)
console.log('PASS exact trust, legacy markers and ancestor isolation', process.argv.slice(2))
