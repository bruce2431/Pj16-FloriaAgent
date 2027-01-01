import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { projectStores, workspace } from '../src/utils/portableProjects.js'

const outer = mkdtempSync(join(tmpdir(), 'workspace-'))
const bridge = join(outer,'B')
const child = join(bridge,'C')
mkdirSync(join(bridge,'.claude/sites'),{recursive:true})
for (const path of [outer,child]) {
  mkdirSync(join(path,'.claude/projects'),{recursive:true})
  writeFileSync(join(path,'.claude/project-id'),path===outer?'a'.repeat(32):'c'.repeat(32))
}
writeFileSync(join(child,'.claude/.floria-workspace'),'')
assert.equal(workspace(child),outer)
assert.deepEqual(projectStores(outer),[outer,child].map(p=>join(p,'.claude/projects')))
process.env.HOME=outer
assert.equal(workspace(child),child)
console.log('PASS membership, Sites bridge, legacy locator and HOME cutoff')
