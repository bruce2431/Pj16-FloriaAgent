import { copyFile, rename } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { getPortableRoot } from '../../utils/envUtils.js'

const CLI_EXE_RE = /^(cli(?:-dev)?)-(\d{14})(?:-(.+))?\.exe$/i

function listCliExes(dir: string): { path: string; name: string; ts: string }[] {
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const out: { path: string; name: string; ts: string }[] = []
  for (const name of names) {
    const m = CLI_EXE_RE.exec(name)
    if (!m) continue
    const p = join(dir, name)
    try {
      if (!statSync(p).isFile()) continue
    } catch {
      continue
    }
    out.push({ path: p, name, ts: m[2]! })
  }
  return out.sort((a, b) => a.ts.localeCompare(b.ts))
}

function moveToTrash(filePath: string, baseDir: string): void {
  try {
    const trashDir = join(baseDir, '.trash')
    mkdirSync(trashDir, { recursive: true })
    // Windows：正在运行的 exe 不能删，但同卷可改名移走
    renameSync(filePath, join(trashDir, basename(filePath)))
  } catch (e) {
    console.warn(`[gateway] 旧 exe 移入 .trash 失败（下次重试）${filePath}：${(e as Error).message}`)
  }
}

// 升级时先拷入临时文件。并发启动共用同一个 Promise，不阻塞 /clients 和 /ws。
const upgrades = new Map<string, Promise<string>>()

export function prepareExe(cwd?: string): Promise<string> {
  const target = resolve(cwd || getPortableRoot())
  const running = upgrades.get(target)
  if (running) return running
  const job = selectExe(target).finally(() => upgrades.delete(target))
  upgrades.set(target, job)
  return job
}

async function selectExe(targetDir: string): Promise<string> {
  try {
    const root = getPortableRoot()
    const globalNewest = listCliExes(root).at(-1)
    if (!globalNewest) return process.execPath
    if (resolve(targetDir) === resolve(root)) return globalNewest.path
    const local = listCliExes(targetDir)
    const localNewest = local.at(-1)
    if (localNewest && localNewest.ts >= globalNewest.ts) {
      for (const old of local.slice(0, -1)) moveToTrash(old.path, targetDir)
      return localNewest.path
    }
    const dest = join(targetDir, globalNewest.name)
    const temp = dest + '.' + randomUUID() + '.tmp'
    try {
      await copyFile(globalNewest.path, temp)
      await rename(temp, dest)
    } catch (error) {
      if (existsSync(temp)) moveToTrash(temp, targetDir)
      console.warn('[gateway] 会话 exe 升级失败，使用根目录原件', error)
      return globalNewest.path
    }
    for (const old of local) moveToTrash(old.path, targetDir)
    return dest
  } catch (error) {
    console.warn('[gateway] 会话 exe 选择失败，回落当前进程', error)
    return process.execPath
  }
}
