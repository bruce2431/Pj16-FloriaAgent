// bun probes/probe-storage-layout.ts — all data is generated in an isolated node.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'floria-layout-'))
const global = join(root, '.claude')
const node = join(root, 'Demo')
const local = join(node, '.claude')
function put(path: string, value = 'fixture') {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, value)
}
put(join(global, 'project-id'), 'a'.repeat(32))
put(join(local, 'project-id'), 'b'.repeat(32))
put(join(global, '.claude.json'), '{"numStartups":17}')
process.chdir(node)
process.env.FLORIA_PORTABLE_ROOT = root
process.env.CLAUDE_CONFIG_DIR = global
process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
process.env.DISABLE_TELEMETRY = '1'

const config = await import('../src/utils/config.js')
config.enableConfigs()
const { getSessionId } = await import('../src/bootstrap/state.js')
const sid = getSessionId()
const { createTask, getTask } = await import('../src/utils/tasks.js')
const { initTaskOutput, getTaskOutputPath } = await import('../src/utils/task/diskOutput.js')
const task = await createTask(sid, {
  subject: 'Persist', description: 'task', status: 'pending', blocks: [], blockedBy: [],
})
assert.equal((await getTask(sid, task))?.subject, 'Persist')
assert(existsSync(join(local, 'tasks', sid, task + '.json')))
const output = await initTaskOutput('shell-test')
assert.equal(output, join(local, 'runtime/logs/tasks', sid, 'shell-test.output'))
assert.equal(output, getTaskOutputPath('shell-test'))
assert(!existsSync(join(local, 'tasks', sid, 'shell-test.output')))
console.log('PASS task state and background output')

const { getSessionEnvDirPath } = await import('../src/utils/sessionEnvironment.js')
assert.equal(await getSessionEnvDirPath(), join(local, 'runtime/session-env', sid))
const { registerSession } = await import('../src/utils/concurrentSessions.js')
assert(await registerSession())
assert(existsSync(join(local, 'runtime/sessions', process.pid + '.json')))
const paste = await import('../src/utils/pasteStore.js')
const text = '合成文本'
const hash = paste.hashPastedText(text)
await paste.storePastedText(hash, text)
assert.equal(await paste.retrievePastedText(hash), text)
assert(existsSync(join(local, 'file-ache/_text', hash + '.txt')))
const { storeImage } = await import('../src/utils/imageStore.js')
const image = await storeImage({ id: 7, type: 'image', content: 'ZGVtbw==', mediaType: 'image/png' })
assert(image && dirname(image) === join(local, 'file-ache', sid))
const { imagesDir } = await import('../src/services/imagegen/store.js')
assert.equal(imagesDir(), join(node, '_assets'))
console.log('PASS PID, env, text, image and project assets')

const { getDebugLogPath } = await import('../src/utils/debug.js')
const { getErrorsPath, getMCPLogsPath } = await import('../src/utils/errorLogSink.js')
const { getStatsCachePath } = await import('../src/utils/statsCache.js')
assert.equal(getStatsCachePath(), join(global, 'cache/stats-cache.json'))
const logs = join(global, 'runtime/logs')
const aged = [getDebugLogPath(), getErrorsPath(), getMCPLogsPath('test:demo')]
const retained = [
  join(global, 'temp/unfinished/result'), join(global, 'history.jsonl'),
  join(local, 'projects', sid + '.jsonl'), join(local, 'projects', sid, 'tool-results/x.txt'),
  join(local, 'plans/important.md'), join(local, 'file-history', sid, 'v1'),
  join(logs, 'debug/manual.txt'), join(local, 'tasks', sid, '1.json'), image, output,
]
for (const file of aged) {
  assert(file.startsWith(logs))
  put(file)
}
for (const file of [...aged, ...retained]) {
  if (!existsSync(file)) put(file)
  utimesSync(file, 1, 1)
  utimesSync(dirname(file), 1, 1)
}
const { cleanupOldMessageFilesInBackground } = await import('../src/utils/cleanup.js')
await cleanupOldMessageFilesInBackground()
for (const path of aged) assert(!existsSync(path), path)
for (const path of retained) assert(existsSync(path), path)
console.log('PASS expired 3 diagnostic logs and retained', retained.length, 'old data files')

const backups = join(local, 'backups')
const prefix = '.claude.json.backup.'
const original = Date.now
const start = original()
try {
  for (const seconds of [0, 59, 60, 120, 180, 240, 300]) {
    Date.now = () => start + seconds * 1000
    config.saveGlobalConfig(c => ({ ...c, numStartups: 100 + seconds }))
    const files = readdirSync(backups).filter(name => name.startsWith(prefix)).sort()
    assert.equal(files.length, Math.min(5, Math.floor(seconds / 60) + 1))
    if (seconds === 0) assert.equal(JSON.parse(readFileSync(join(backups, files[0]!), 'utf8')).numStartups, 17)
    if (seconds === 300) assert.equal(files[0], prefix + (start + 60000))
  }
} finally {
  Date.now = original
}
for (const key of ['debug','sessions','shell-snapshots','usage-data','images','preview','neturon']) {
  assert(!existsSync(join(local, key)) && !existsSync(join(global, key)), key)
}
console.log('PASS write-before rotation at 0/59/60 seconds, latest 5, no legacy trees')
