import type { Server } from 'node:http'
import { WebSocketServer } from 'ws'
import { isGatewayTicket, touchGatewayTicket } from '../../utils/gatewayToken.js'
import { gwState, sockets } from '../core/state.js'
import { remoteIPv4 } from '../core/utils.js'
import { deviceHintOf, dropCardHolder, wsDevice } from '../domain/cards.js'
import { detachWebSessionClient } from '../domain/webSessions.js'
import { attachCliSocket } from './wsCli.js'
import { handleWsMessage } from './wsBrowser.js'
import { AUTH_COOKIE_NAME, parseCookieHeader, resolveAuth } from './httpAuth.js'
import { triggerIdleShutdownCheck } from './transport.js'
import { markAlive } from './wsHeartbeat.js'

export function attachWsServers(server: Server, root: string): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true })
  wss.on('connection', (ws, req) => {
    sockets.add(ws)
    wsDevice.set(ws, deviceHintOf(req))
    markAlive(ws)
    triggerIdleShutdownCheck()
    ws.on('message', (data) => {
      handleWsMessage(ws, data.toString())
    })
    const detach = () => {
      sockets.delete(ws)
      dropCardHolder(ws)
      detachWebSessionClient(ws)
      triggerIdleShutdownCheck()
    }
    ws.on('close', detach)
    ws.on('error', detach)
  })

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host || 'localhost'}`)
    const wsAuth = resolveAuth(req, url, { token: gwState.currentToken, isTicket: isGatewayTicket })
    if (!wsAuth) {
      socket.destroy()
      return
    }
    const wsCookieVal = parseCookieHeader(req.headers.cookie)[AUTH_COOKIE_NAME]
    if (wsAuth === 'ticket') {
      const hint = (url.searchParams.get('device') || '').trim()
      touchGatewayTicket(wsCookieVal, req.headers['user-agent'], remoteIPv4(req.socket.remoteAddress), hint || undefined)
    }
    if (url.pathname === '/ws') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req)
      })
      return
    }
    if (url.pathname === '/clients') {
      const sid = url.searchParams.get('session') || ''
      if (!sid) {
        socket.destroy()
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        attachCliSocket(ws, sid, root)
      })
      return
    }
    socket.destroy()
  })

  return wss
}
