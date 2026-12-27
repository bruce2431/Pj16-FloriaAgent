import type { FileEditOutput } from './types.js'

// Diff hunks include surrounding context. Only an adjacent deletion and
// addition at the same position prove a single replacement line.
export function singleEditedLine(
  patch: FileEditOutput['structuredPatch'],
): number | undefined {
  const hunk = patch[0]
  if (
    patch.length !== 1 ||
    !hunk ||
    hunk.newStart < 1 ||
    hunk.oldStart !== hunk.newStart ||
    hunk.oldLines !== hunk.newLines
  ) {
    return undefined
  }

  let line = hunk.newStart
  let removed: number | undefined
  let added: number | undefined
  for (const row of hunk.lines) {
    if (row.startsWith(' ')) line++
    else if (row.startsWith('-') && removed === undefined) removed = line
    else if (row.startsWith('+') && added === undefined) added = line++
    else if (row !== '\\ No newline at end of file') return undefined
  }
  return removed === added && line === hunk.newStart + hunk.newLines
    ? added
    : undefined
}
