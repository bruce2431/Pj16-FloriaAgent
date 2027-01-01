import { join } from 'path'
import { getRuntimeLogsDir } from './envUtils.js'
import { getFsImplementation } from './fsOperations.js'
import { djb2Hash } from './hash.js'

// Preserve the existing per-cwd key so archived diagnostic logs stay attributable.
const MAX_SANITIZED_LENGTH = 200
function sanitizePath(name: string): string {
  const sanitized = name.replace(/[^a-zA-Z0-9]/g, '-')
  if (sanitized.length <= MAX_SANITIZED_LENGTH) {
    return sanitized
  }
  return `${sanitized.slice(0, MAX_SANITIZED_LENGTH)}-${Math.abs(djb2Hash(name)).toString(36)}`
}

function clientLogs(): string {
  return join(getRuntimeLogsDir(), 'clients', sanitizePath(getFsImplementation().cwd()))
}

export const CACHE_PATHS = {
  baseLogs: clientLogs,
  errors: () => join(clientLogs(), 'errors'),
  messages: () => join(clientLogs(), 'messages'),
  mcpLogs: (serverName: string) =>
    join(
      clientLogs(),
      // Sanitize server name for Windows compatibility (colons are reserved for drive letters)
      `mcp-logs-${sanitizePath(serverName)}`,
    ),
}
