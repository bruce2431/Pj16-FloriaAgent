import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'fresh-peer-'))
Object.defineProperty(process, 'execPath', {value:join(dir,'cli.exe'), configurable:true})
delete process.env.CLAUDE_CONFIG_DIR
delete process.env.FLORIA_PORTABLE_ROOT
const { getClaudeConfigHomeDir, gatewayRoot } = await import('../src/utils/envUtils.js')
assert.equal(getClaudeConfigHomeDir(), join(dir,'.claude'))
assert.equal(gatewayRoot(), dir)
assert(!existsSync(join(dir,'.claude')))
console.log('PASS clean host resolves beside executable, no implicit trust')
