// rg --null -n separates paths from line numbers even on Windows or when a
// filename contains ':' or '-'. A single file target may have no path prefix.
export function formatNumberedMatches(
  lines: string[],
  relative: (path: string) => string,
): string {
  const result: string[] = []
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!
    const boundary = line.indexOf('\0')
    if (boundary <= 0) {
      result.push(line)
      i++
      continue
    }
    const prefix = line.slice(0, boundary + 1)
    const path = relative(line.slice(0, boundary))
    let end = i + 1
    while (end < lines.length && lines[end]!.startsWith(prefix)) end++
    if (end === i + 1) {
      const rest = line.slice(prefix.length)
      result.push(path + (/^\d+-/.test(rest) ? '-' : ':') + rest)
    } else {
      result.push(path + ':')
      for (let j = i; j < end; j++) result.push(lines[j]!.slice(prefix.length))
    }
    i = end
  }
  return result.join('\n')
}
