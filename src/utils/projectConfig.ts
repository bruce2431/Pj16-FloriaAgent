import { join } from 'path'
import { getProjectRoot } from '../bootstrap/state.js'

// All node-owned paths follow the stable session root, including after cd.
// Keep persistent state at the node root and machine-only data under runtime/.
export function getProjectRuntimeDir(
  subdir: string,
  projectRoot: string = getProjectRoot(),
): string {
  return join(projectRoot, '.claude', subdir)
}
