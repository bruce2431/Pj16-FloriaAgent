// Only the model view is shortened. Keep stdout/stderr and saved logs intact.
export function foldRepeatedLines(text: string): string {
  if (text.length < 128 || !text.includes('\n')) return text
  const lines = text.split('\n')
  const result: string[] = []
  for (let start = 0; start < lines.length; ) {
    const line = lines[start]!
    let end = start + 1
    while (end < lines.length && lines[end] === line) end++
    const count = end - start
    result.push(line)
    if (count >= 4 && (count - 1) * line.length >= 96 && line.trim()) {
      result.push(`[identical consecutive lines: ${count} total, including above]`)
    } else {
      for (let j = start + 1; j < end; j++) result.push(line)
    }
    start = end
  }
  return result.join('\n')
}
