import { isIP } from 'node:net'
import type { Session } from 'electron'
import { Agent, buildConnector, getGlobalDispatcher, setGlobalDispatcher } from 'undici'
import { openProxyTunnel, parseProxyList, setSystemProxyResolver, systemProxyRoute, type ProxyRouteResolver } from './systemProxy'

/**
 * The dispatcher for fetch (model, image, OAuth, search and MCP-over-HTTP requests): every new
 * connection asks the system proxy for its origin and is made directly or through the proxy.
 */
export function createSystemProxyAgent(route: ProxyRouteResolver = systemProxyRoute, streaming = false): Agent {
  const direct = buildConnector({})
  // TCP keepalive ends at the proxy. A negotiated HTTP/2 PING traverses
  // the TLS tunnel during silent generation and never repeats the POST.
  const tunneled = streaming ? buildConnector({ allowH2: true }) : direct
  return new Agent({ ...(streaming && { pingInterval: 15_000 }), connect: (options, callback) => {
    const host = options.hostname.replace(/^\[|\]$/g, '')
    const port = Number(options.port) || (options.protocol === 'https:' ? 443 : 80)
    route(`${options.protocol}//${isIP(host) === 6 ? `[${host}]` : host}:${port}/`).then(async proxy => {
      if (proxy.kind === 'direct') { direct(options, callback); return }
      const tunnel = await openProxyTunnel(proxy, { host, port }, { timeoutMs: 30_000 })
      if (options.protocol === 'https:') tunneled({ ...options, httpSocket: tunnel }, callback)
      else callback(null, tunnel)
    }).catch(error => callback(error instanceof Error ? error : new Error(String(error)), null))
  } })
}

let installed: Agent | undefined, streams: Agent | undefined, idle: NodeJS.Timeout | undefined

/** Responses releases its controller after consuming or cancelling the body.
 * Undici 7's HTTP/2 transport keeps pinging even when it has no streams.
 * Retire that pool after the normal HTTP/1 idle window. close() drains any
 * other authors already in flight, without destroying their connections. */
export function responseStreamDispatcher(signal: AbortSignal) {
  const current = getGlobalDispatcher()
  if (!installed || installed !== current || signal.aborted) return current
  clearTimeout(idle)
  const agent = streams ??= createSystemProxyAgent(systemProxyRoute, true)
  signal.addEventListener('abort', () => {
    if (agent !== streams) return
    clearTimeout(idle)
    idle = setTimeout(() => {
      streams = undefined
      void agent.close().catch(() => undefined)
    }, 4_000).unref()
  }, { once: true })
  return agent
}

/** Main, once the app is ready: the session's system or PAC proxy decision drives every outbound HTTP(S) request. */
export function installSystemProxy(session: Pick<Session, 'resolveProxy'>): void {
  setSystemProxyResolver(async url => parseProxyList(await session.resolveProxy(url)))
  installed = createSystemProxyAgent()
  setGlobalDispatcher(installed)
}
