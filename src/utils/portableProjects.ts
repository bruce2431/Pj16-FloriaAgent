import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const projectId = /^(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i
const reserved = /^[._]|^(node_modules|target|dist|vendor|build|全局根 · 散装对话)$/i

function stat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })
}

function homePaths(): Set<string> {
  return new Set([homedir(), process.env.USERPROFILE, process.env.HOME]
    .filter((p): p is string => !!p).map(p => key(resolve(p))))
}

function key(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

function inspect(path: string) {
  const config = join(path, '.claude')
  if (!stat(config)?.isDirectory()) return
  const projects = join(config, 'projects')
  const store = stat(projects)
  if (store && !store.isDirectory()) return
  const file = join(config, 'project-id')
  const info = stat(file)
  let id: string | undefined
  if (info) {
    if (!info.isFile() || info.size > 128) return
    id = readFileSync(file, 'utf8').trim()
    if (!projectId.test(id)) return
  }
  return { id, projects: store ? projects : undefined, sites: stat(join(config, 'sites'))?.isDirectory() }
}

// A site may connect two projects. Only an engine identity selects configuration.
export function workspace(start: string): string {
  const dir = realpathSync.native(start)
  const homes = homePaths()
  let root = dir
  for (let path = dir; dirname(path) !== path; path = dirname(path)) {
    if (reserved.test(basename(path)) || homes.has(key(path))) break
    const node = inspect(path)
    if (node?.id) root = path
    else if (path !== dir && !node?.sites) break
  }
  return root
}

// Used by the usage calendar and cross-project teammate lookup. Read-only
// discovery must never create an ID or traverse a cache, recording or junction.
export function projectStores(root: string): string[] {
  const homes = homePaths()
  const pending = [root]
  const stores: string[] = []
  const seen = new Set<string>()
  let remaining = 100_000
  while (pending.length) {
    const path = pending.pop()!
    const node = inspect(path)
    if (node?.id) {
      const id = node.id.toLowerCase()
      if (seen.has(id)) throw new Error('Duplicate project-id')
      seen.add(id)
    }
    if (node?.projects) stores.push(node.projects)
    if (path !== root && !node?.id && !node?.sites) continue
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (--remaining < 0) throw new Error('Project discovery limit exceeded')
      if (!entry.isDirectory() || reserved.test(entry.name)) continue
      const child = join(path, entry.name)
      if (!homes.has(key(child)) && stat(child)?.isDirectory()) pending.push(child)
    }
  }
  return stores
}
