import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'
import { startProjectProcess } from '../localProjectProcess'

const loopback = '127.0.0.1'

/** The confirmation covers one Vite invocation. Host and port belong to the workbench. */
export function isViteDevScript(value: unknown): boolean {
  return typeof value === 'string'
    && /^vite(?:[ \t]+(?:dev|serve))?(?:[ \t]+(?:--force|(?:--mode|-m|--config|-c|--configLoader)(?:=|[ \t]+)(?!-)[\p{L}\p{N}._/-]+))*$/u.test(value.trim())
}

function devArgs(port: number) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('本机预览端口无效')
  return ['run', 'dev', '--', '--host', loopback, '--port', String(port), '--strictPort']
}

/** Vite treats --port 0 as its default port. Ask the OS before showing the command. */
export async function prepareLocalDevCommand(): Promise<{ command: string; port: number }> {
  const server = createServer()
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', () => reject(new Error('未能分配本机预览端口')))
    server.listen(0, loopback, () => {
      const address = server.address()
      server.close(() => {
        if (!address || typeof address === 'string') reject(new Error('未能分配本机预览端口'))
        else resolve(address.port)
      })
    })
  })
  return { command: ['npm', ...devArgs(port)].join(' '), port }
}

/** Called only after Main confirms the project, script and exact port with the user. */
export async function startLocalDevProcess(root: string, signal: AbortSignal, port: number): Promise<{
  origin: string; basePath: string; stop(): Promise<void>; closed: Promise<void>
}> {
  signal.throwIfAborted()
  const { child, closed, stop } = startProjectProcess(root, 'npm', devArgs(port))
  let timer: NodeJS.Timeout | undefined
  let cleanupListeners: (() => void) | undefined
  try {
    const address = await new Promise<URL>((resolve, reject) => {
      const abort = () => {
        reject(signal.reason)
        void stop().catch(() => { /* The caller also awaits stop on cancellation. */ })
      }
      const onError = () => reject(new Error('无法启动 npm，请检查 Node.js 和项目目录'))
      const onClose = () => reject(new Error(hint || 'Vite 已退出，请检查本机 npm 和项目依赖'))
      signal.addEventListener('abort', abort, { once: true })
      timer = setTimeout(() => reject(new Error('Vite 启动超时，未收到本机预览地址')), 30_000)
      let hint = ''
      child.once('error', onError)
      child.once('close', onClose)
      const output = createInterface({ input: child.stdout })
      const stderr = createInterface({ input: child.stderr })
      cleanupListeners = () => {
        signal.removeEventListener('abort', abort)
        child.removeListener('error', onError)
        child.removeListener('close', onClose)
        output.close()
        stderr.close()
        // Closing readline pauses both piped streams; resume draining so the live
        // Vite child cannot block once its output exceeds OS pipe capacity.
        child.stdout?.resume()
        child.stderr?.resume()
      }
      output.on('line', (line: string) => {
        const address = /\bLocal:\s+(https?:\/\/\S+)/.exec(stripVTControlCharacters(line))?.[1]
        if (!address) return
        const url = URL.parse(address)
        if (!url || url.origin !== `http://${loopback}:${port}` || url.username || url.password) {
          reject(new Error('Vite 返回的地址与已确认的本机地址不一致'))
        } else resolve(url)
      })
      stderr.on('line', (line: string) => {
        const text = stripVTControlCharacters(line).trim()
        if (/EADDRINUSE|Port \d+ is already in use/i.test(text)) hint = '本机预览端口已被占用，请重新启动预览'
        else if (!hint && /^Error: /i.test(text)) hint = 'Vite 启动失败，' + text.slice(7, 180)
      })
    })
    signal.throwIfAborted()
    return { origin: address.origin, basePath: address.pathname.replace(/\/?$/, '/'), stop, closed }
  } catch (error) {
    await stop()
    throw error
  } finally {
    clearTimeout(timer)
    cleanupListeners?.()
  }
}
