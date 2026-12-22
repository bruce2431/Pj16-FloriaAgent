import { sendError, sendJson } from '../../core/utils.js'
import { getUsageCalendar } from '../../domain/usageCalendar.js'
import type { RouteContext } from './types.js'

export async function handleUsageRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, url, root } = ctx
  if (req.method === 'GET' && url.pathname === '/gateway/usage-calendar') {
    try {
      sendJson(res, 200, await getUsageCalendar(root))
    } catch (e) {
      sendError(res, e)
    }
    return true
  }
  return false
}
