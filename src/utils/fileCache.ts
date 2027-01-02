import { lstatSync } from 'node:fs'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { link, open, readFile, unlink } from 'fs/promises'
import { getProjectRoot, getSessionId } from '../bootstrap/state.js'

export const FILE_CACHE_DIR = 'file-ache'
export const PENDING_FILE_DIR = '_pending'

export function getFileCacheDir(projectRoot: string, dirKey: string): string {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(dirKey)) throw new Error('Invalid file-ache session')
  let dir = projectRoot
  for (const name of ['.claude', FILE_CACHE_DIR, dirKey]) {
    dir = join(dir, name)
    const meta = lstatSync(dir, { throwIfNoEntry: false })
    if (meta && (!meta.isDirectory() || meta.isSymbolicLink())) throw new Error('Invalid file-ache directory')
  }
  return dir
}

export function getSessionFileCacheDir(dirKey: string = getSessionId()): string {
  return getFileCacheDir(getProjectRoot(), dirKey)
}

// Publish only complete bytes. Replays can reuse the same ID only for the same data.
export async function publishFile(path: string, data: Buffer): Promise<void> {
  const temp = path + '.' + randomUUID() + '.tmp'
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(data)
      await file.datasync()
    } finally {
      await file.close()
    }
    try {
      await link(temp, path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const meta = lstatSync(path)
      if (!meta.isFile() || meta.isSymbolicLink() || meta.nlink !== 1 || !(await readFile(path)).equals(data)) throw error
    }
  } finally {
    await unlink(temp).catch(() => {})
  }
}
