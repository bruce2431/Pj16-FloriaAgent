import { createHash } from 'crypto'
import { mkdir, readFile } from 'fs/promises'
import { join } from 'path'
import { getSessionFileCacheDir, publishFile } from './fileCache.js'

export function hashPastedText(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

export async function storePastedText(hash: string, content: string): Promise<void> {
  if (hash !== hashPastedText(content)) throw new Error('Invalid paste digest')
  const dir = getSessionFileCacheDir('_text')
  await mkdir(dir, { recursive: true })
  await publishFile(join(dir, hash + '.txt'), Buffer.from(content))
}

export async function retrievePastedText(hash: string): Promise<string | null> {
  if (!/^(?:[a-f0-9]{16}|[a-f0-9]{64})$/.test(hash)) return null
  try {
    const content = await readFile(join(getSessionFileCacheDir('_text'), hash + '.txt'), 'utf8')
    return hashPastedText(content).startsWith(hash) ? content : null
  } catch {
    return null
  }
}
