import { spawnSync } from 'node:child_process'
import { join, relative, resolve } from 'node:path'
import { getProjectRoot, getSessionId } from '../bootstrap/state.js'
import { gatewayRoot } from './envUtils.js'
import { agentFile, agentFileHash } from './gatewayPayload.js'
import { materialize } from './gatewayHost.js'

// Capture the base before asking for permission. Only a matching path may
// use the closure after approval. The native tool rechecks under its lock.
export function agentFileExecutable() {
  return agentFileHash
    ? materialize(join(gatewayRoot(), '.claude', 'cache'), 'claw-agent-file.exe', agentFile, agentFileHash)
    : resolve(import.meta.dir, '../../../.tool/build/file-tool/release/claw-agent-file.exe')
}

function fileAdapter(absolute: string) {
  const root = getProjectRoot()
  const path = relative(root, absolute).replaceAll('\\', '/')
  const exe = agentFileExecutable()
  const sid = getSessionId()
  return function invoke(op: 'Check' | 'Snapshot' | 'History' | 'Edit' | 'Write', base: string | null, bytes = Buffer.alloc(0), version = 0) {
    const result = spawnSync(exe, [], {
      cwd: root, windowsHide: true, timeout: 35000, maxBuffer: 26 * 1024 * 1024,
      input: Buffer.concat([Buffer.from(JSON.stringify([op, path, base, sid, version]) + '\n'), bytes]),
      env: { SystemRoot: process.env.SystemRoot },
    })
    if (result.status !== 0) {
      throw new Error(result.stderr?.toString().includes('AlreadyExists')
        ? 'File changed during save. Read it again before editing.'
        : 'File tool rejected this path, encoding or project. Check the project identity and audit.')
    }
    const receipt = JSON.parse(result.stdout.toString())
    if (receipt.ok !== true) throw new Error('Invalid file tool receipt')
    return receipt
  }
}

export function snapshotAgentFile(absolute: string, version: number) {
  return fileAdapter(absolute)('Snapshot', null, Buffer.alloc(0), version).backup
}

export function captureFileInvocation(absolute: string, version?: unknown) {
  const invoke = fileAdapter(absolute)
  const { digest } = invoke('Check', null)
  if (version === undefined) return { absolute, commit: prepareCommit(invoke, digest) }
  if (digest === null || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new Error('Restore requires an existing file and a positive history version')
  }
  const { content } = invoke('History', null, Buffer.alloc(0), version)
  if (typeof content !== 'string') throw new Error('Invalid history response')
  const restore = { version, content }
  return { absolute, restore, commit: prepareCommit(invoke, digest, restore) }
}

export function prepareAgentFile(absolute: string, invocation?: ReturnType<typeof captureFileInvocation>) {
  if (!invocation || invocation.absolute !== absolute) throw new Error('File approval target changed. Request permission again.')
  return invocation.commit
}

function prepareCommit(invoke: ReturnType<typeof fileAdapter>, digest: string | null, restore?: { version: number, content: string }) {
  return (op: 'Write' | 'Edit', content: string, encoding: BufferEncoding, endings: string) => {
    if (encoding !== 'utf8' && encoding !== 'utf-8') throw new Error('Only UTF-8 text can be edited')
    const text = endings === 'CRLF' ? content.replaceAll('\r\n','\n').replaceAll('\n','\r\n') : content
    if (restore && (op !== 'Write' || restore.content !== text)) throw new Error('History content changed during approval')
    const { backup, changed } = invoke(digest === null ? 'Write' : op, digest, Buffer.from(text), restore?.version)
    return changed === false ? null : { ...backup, backupTime: new Date() }
  }
}

export function restoreAgentFile(absolute: string, version: number) {
  if (!Number.isSafeInteger(version) || version < 1) throw new Error('Invalid history version')
  const invoke = fileAdapter(absolute)
  const { digest } = invoke('Check', null)
  invoke(digest === null ? 'Write' : 'Edit', digest, Buffer.alloc(0), version)
}
