// Assistant-mode (KAIROS) per-day transcript segments.
//
// Compaction and midnight rollover flush a reduced copy of the conversation
// into <autoMem>/sessions/YYYY/MM/YYYY-MM-DD.jsonl so the nightly /dream skill
// can review recent work even when no transcript is available. Segments are
// bucketed by each message's own local date, not by the date the flush runs.
//
// Compatible with the sliding context window (autoCompactWindow): compactions
// pass overlapping / preserved message ranges, and a resumed session may replay
// messages already flushed before the restart. Every line carries the message
// uuid and each date file's existing uuids are loaded on first touch, so a
// message is never written twice across windows or restarts.

import { appendFile, mkdir, readFile } from 'fs/promises'
import { dirname, join } from 'path'
import { getKairosActive } from '../../bootstrap/state.js'
import { getAutoMemPath, isAutoMemoryEnabled } from '../../memdir/paths.js'
import type { Message } from '../../types/message.js'
import { logForDebugging } from '../../utils/debug.js'
import { getAssistantMessageText, getUserMessageText } from '../../utils/messages.js'

const MAX_TEXT_CHARS = 2000

const writtenUuids = new Set<string>()
const loadedFiles = new Set<string>()
let flushChain: Promise<void> = Promise.resolve()

type TranscriptEntry = {
  ts: string
  role: 'user' | 'assistant'
  text: string
  uuid?: string
}

type Bucket = {
  entries: TranscriptEntry[]
  uuids: string[]
}

function truncate(text: string): string {
  const trimmed = text.trim()
  return trimmed.length <= MAX_TEXT_CHARS
    ? trimmed
    : `${trimmed.slice(0, MAX_TEXT_CHARS)}…`
}

function localDateKey(date: Date): string {
  const yyyy = date.getFullYear().toString()
  const mm = (date.getMonth() + 1).toString().padStart(2, '0')
  const dd = date.getDate().toString().padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

function segmentFilePath(dateKey: string): string {
  const [yyyy, mm] = dateKey.split('-')
  return join(
    getAutoMemPath(),
    'sessions',
    yyyy ?? '',
    mm ?? '',
    `${dateKey}.jsonl`,
  )
}

function summarizeAssistant(message: Message): string {
  const content = (message as { message?: { content?: unknown } }).message
    ?.content
  if (!Array.isArray(content)) {
    return getAssistantMessageText(message) ?? ''
  }
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const b = block as { type?: string; text?: string; name?: string }
    if (b.type === 'text' && typeof b.text === 'string') {
      parts.push(b.text)
    } else if (b.type === 'tool_use' && typeof b.name === 'string') {
      parts.push(`[tool:${b.name}]`)
    }
  }
  return parts.join('\n')
}

function dedupeKey(message: Message): string | null {
  const uuid = (message as { uuid?: unknown }).uuid
  if (typeof uuid === 'string' && uuid.length > 0) return uuid
  return null
}

/** Skip synthetic / non-conversation messages the sliding window keeps around. */
function isConversationMessage(message: Message): boolean {
  if (!message) return false
  if (message.type !== 'user' && message.type !== 'assistant') return false
  const m = message as {
    isMeta?: unknown
    isCompactSummary?: unknown
    isVisibleInTranscriptOnly?: unknown
    isSidechain?: unknown
  }
  return !(
    m.isMeta ||
    m.isCompactSummary ||
    m.isVisibleInTranscriptOnly ||
    m.isSidechain
  )
}

function shouldWrite(): boolean {
  return getKairosActive() && isAutoMemoryEnabled()
}

/**
 * Group reduced entries by the message's local date. Messages without a
 * parseable timestamp or without visible text are skipped; uuids already
 * written (this process or a previous one) are dropped.
 */
function collectByDate(
  messages: Message[],
  acceptDate?: (dateKey: string) => boolean,
): Map<string, Bucket> {
  const buckets = new Map<string, Bucket>()
  const batchSeen = new Set<string>()
  for (const message of messages ?? []) {
    if (!isConversationMessage(message)) continue
    const ts = (message as { timestamp?: unknown }).timestamp
    if (typeof ts !== 'string') continue
    const date = new Date(ts)
    if (Number.isNaN(date.getTime())) continue
    const dateKey = localDateKey(date)
    if (acceptDate && !acceptDate(dateKey)) continue

    const key = dedupeKey(message)
    if (key !== null && (writtenUuids.has(key) || batchSeen.has(key))) continue

    const rawText =
      message.type === 'user'
        ? (getUserMessageText(message) ?? '')
        : summarizeAssistant(message)
    const text = truncate(rawText)
    if (text.length === 0) continue

    const entry: TranscriptEntry = {
      ts,
      role: message.type,
      text,
      ...(key !== null ? { uuid: key } : {}),
    }
    let bucket = buckets.get(dateKey)
    if (!bucket) {
      bucket = { entries: [], uuids: [] }
      buckets.set(dateKey, bucket)
    }
    bucket.entries.push(entry)
    if (key !== null) {
      bucket.uuids.push(key)
      batchSeen.add(key)
    }
  }
  return buckets
}

/** Load uuids already present in a date file so a restart/resume never duplicates. */
async function loadExistingUuids(file: string): Promise<void> {
  if (loadedFiles.has(file)) return
  loadedFiles.add(file)
  let raw: string
  try {
    raw = await readFile(file, 'utf-8')
  } catch {
    return
  }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const parsed = JSON.parse(line) as { uuid?: unknown }
      if (typeof parsed.uuid === 'string' && parsed.uuid.length > 0) {
        writtenUuids.add(parsed.uuid)
      }
    } catch {
      // A single malformed line must not block loading the rest of the file.
    }
  }
}

async function appendBuckets(buckets: Map<string, Bucket>): Promise<void> {
  for (const [dateKey, bucket] of buckets) {
    const file = segmentFilePath(dateKey)
    await loadExistingUuids(file)
    const fresh = bucket.entries.filter(
      entry => entry.uuid === undefined || !writtenUuids.has(entry.uuid),
    )
    if (fresh.length === 0) continue
    const addedUuids = fresh
      .map(entry => entry.uuid)
      .filter((uuid): uuid is string => uuid !== undefined)
    for (const key of addedUuids) writtenUuids.add(key)
    try {
      await mkdir(dirname(file), { recursive: true })
      await appendFile(
        file,
        `${fresh.map(entry => JSON.stringify(entry)).join('\n')}\n`,
        'utf-8',
      )
    } catch (error) {
      for (const key of addedUuids) writtenUuids.delete(key)
      logForDebugging(
        `[sessionTranscript] failed to append ${file}: ${(error as Error).message}`,
        { level: 'error' },
      )
    }
  }
}

function enqueue(buckets: Map<string, Bucket>): void {
  if (buckets.size === 0) return
  flushChain = flushChain
    .then(() => appendBuckets(buckets))
    .catch(error => {
      logForDebugging(
        `[sessionTranscript] flush failed: ${(error as Error).message}`,
        { level: 'error' },
      )
    })
}

/**
 * Flush a reduced transcript segment for the given messages (assistant mode
 * only). Fire-and-forget — errors are logged internally.
 */
export function writeSessionTranscriptSegment(messages: Message[]): void {
  if (!shouldWrite()) return
  enqueue(collectByDate(messages))
}

/**
 * Midnight rollover: flush every message older than `currentDate` so the
 * nightly /dream skill still finds yesterday's activity even if no compaction
 * fires that day. Messages from `currentDate` stay unwritten for later.
 */
export function flushOnDateChange(
  messages: Message[],
  currentDate: string,
): void {
  if (!shouldWrite()) return
  enqueue(collectByDate(messages, dateKey => dateKey < currentDate))
}
