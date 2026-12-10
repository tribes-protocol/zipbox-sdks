// @peculiar/x509 (the throwaway CA below) needs the Reflect metadata polyfill.
import 'reflect-metadata'

import { createHash } from 'node:crypto'
import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import type { Duplex } from 'node:stream'

import * as x509 from '@peculiar/x509'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DirectDialer, type DirectConnectInputs, dialsDirect } from '../src/direct.js'
import { Zipbox } from '../src/index.js'
import type { FetchLike, ZipboxOptions } from '../src/types.js'

// Direct dial (sdks/conformance/README.md rule 14).

const API_KEY = `zb_${'T'.repeat(43)}`
const BOX_HOST = 'box--direct.test'

const NODE_DEFAULTS: DirectConnectInputs = {
  option: true,
  fetchInjected: false,
  webSocketInjected: false,
  runtime: 'node',
  env: {}
}

describe('dialsDirect', () => {
  it('dials directly on Node when the SDK owns the transport and no proxy applies', () => {
    expect(dialsDirect(NODE_DEFAULTS)).toBe(true)
  })

  it.each([
    { case: 'the option off', inputs: { option: false } },
    { case: 'an injected fetch', inputs: { fetchInjected: true } },
    { case: 'an injected WebSocket', inputs: { webSocketInjected: true } },
    { case: 'HTTPS_PROXY', inputs: { env: { HTTPS_PROXY: 'http://proxy:3128' } } },
    { case: 'https_proxy', inputs: { env: { https_proxy: 'http://proxy:3128' } } },
    { case: 'ALL_PROXY', inputs: { env: { ALL_PROXY: 'socks5://proxy:1080' } } },
    { case: 'all_proxy', inputs: { env: { all_proxy: 'socks5://proxy:1080' } } },
    { case: 'Bun', inputs: { runtime: 'bun' } },
    { case: 'Deno', inputs: { runtime: 'deno' } },
    { case: 'a Cloudflare Worker', inputs: { runtime: 'workerd' } },
    { case: 'a browser', inputs: { runtime: 'other' } }
  ] as const)('does not with $case', ({ inputs }) => {
    expect(dialsDirect({ ...NODE_DEFAULTS, ...inputs })).toBe(false)
  })

  it('ignores an empty proxy variable', () => {
    expect(dialsDirect({ ...NODE_DEFAULTS, env: { HTTPS_PROXY: '' } })).toBe(true)
  })
})

interface ControlPlaneServer {
  base: string
  seen: IncomingMessage['headers'][]
  server: Server
}

// A control plane that records the headers of every request.
async function controlPlane(): Promise<ControlPlaneServer> {
  const seen: IncomingMessage['headers'][] = []
  const server = createHttpServer((req, res) => {
    seen.push(req.headers)
    res.writeHead(200, { 'content-type': 'application/json' }).end('[]')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no address')
  return { base: `http://127.0.0.1:${address.port}`, seen, server }
}

describe('Zipbox-Connect header', () => {
  const servers: Server[] = []
  afterEach(async () => {
    vi.unstubAllEnvs()
    await Promise.all(
      servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve)))
    )
  })

  async function headerSent(
    options: Pick<ZipboxOptions, 'directConnect' | 'fetch' | 'WebSocket'>
  ): Promise<string | undefined> {
    const cp = await controlPlane()
    servers.push(cp.server)
    const zb = new Zipbox({ apiKey: API_KEY, baseUrl: cp.base, ...options })
    await zb.sandboxes.list()
    const header = cp.seen[0]?.['zipbox-connect']
    return Array.isArray(header) ? header.join(',') : header
  }

  it('is sent by default', async () => {
    expect(await headerSent({})).toBe('direct')
  })

  it('is not sent with directConnect off', async () => {
    expect(await headerSent({ directConnect: false })).toBeUndefined()
  })

  it('is not sent with a proxy set', async () => {
    vi.stubEnv('HTTPS_PROXY', 'http://proxy.invalid:3128')
    expect(await headerSent({})).toBeUndefined()
  })

  it('is not sent through an injected fetch', async () => {
    const fetch: FetchLike = (input, init) => globalThis.fetch(input, init)
    expect(await headerSent({ fetch })).toBeUndefined()
  })

  it('is not sent with an injected WebSocket', async () => {
    expect(await headerSent({ WebSocket: globalThis.WebSocket })).toBeUndefined()
  })
})

// The PTY of a box whose detail names its address: the socket goes to that address with
// the box's host in `Host`, through the client itself (no WebSocket passed).
describe('PTY on a direct box', () => {
  let server: Server | null = null
  const upgraded = new Set<Duplex>()
  afterEach(async () => {
    for (const socket of upgraded) socket.destroy()
    upgraded.clear()
    await new Promise((resolve) => server?.close(resolve))
    server = null
  })

  it('dials the detail address with the box host in Host', async () => {
    const seen: { host: string | undefined; protocol: string | undefined }[] = []
    server = createHttpServer((req, res) => {
      const address = server?.address()
      const port = address === null || typeof address === 'string' ? 0 : (address?.port ?? 0)
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          id: 'sbx_1',
          status: 'running',
          createdAt: '2026-12-10T00:00:00.000Z',
          updatedAt: '2026-12-10T00:00:00.000Z',
          ready: true,
          readiness: 'ready',
          baseUrl: `http://box--direct.invalid:${port}`,
          boxToken: 'bt_pty',
          directIpv4: '127.0.0.1'
        })
      )
    })
    server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
      upgraded.add(socket)
      const protocol = req.headers['sec-websocket-protocol']
      seen.push({ host: req.headers.host, protocol })
      const accept = createHash('sha1')
        .update(`${String(req.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64')
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: tribes.session\r\n\r\n`
      )
      const frame = Buffer.from('{"t":"o","d":"hi"}')
      socket.write(Buffer.concat([Buffer.from([0x81, frame.length]), frame]))
    })
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('no address')
    const zb = new Zipbox({ apiKey: API_KEY, baseUrl: `http://127.0.0.1:${address.port}` })

    const pty = await zb.sandbox('sbx_1').pty.create()
    const data = await new Promise<string>((resolve) => {
      pty.onData(resolve)
    })
    pty.detach()

    expect(data).toBe('hi')
    expect(seen).toEqual([
      { host: `box--direct.invalid:${address.port}`, protocol: 'tribes.session, bt_pty' }
    ])
  })
})

// A bundled Node app (Lambda, tsup, ncc) ships without `node_modules`, and no bundler
// follows the SDK's undici import: the client must learn that before it promises the
// control plane a direct dial, and reach boxes by name as 0.3.0 did.
describe('undici that cannot be loaded', () => {
  let server: Server | null = null
  const upgraded = new Set<Duplex>()
  afterEach(async () => {
    vi.doUnmock('undici')
    vi.resetModules()
    for (const socket of upgraded) socket.destroy()
    upgraded.clear()
    await new Promise((resolve) => server?.close(resolve))
    server = null
  })

  it('sends no header and reaches the box by name, for HTTP and the PTY', async () => {
    vi.resetModules()
    vi.doMock('undici', () => {
      throw new Error("Cannot find package 'undici' imported from /var/task/index.mjs")
    })
    const { Zipbox: Bundled } = await import('../src/index.js')

    const connect: (string | string[] | undefined)[] = []
    const boxHosts: (string | undefined)[] = []
    server = createHttpServer((req, res) => {
      const address = server?.address()
      const port = address === null || typeof address === 'string' ? 0 : (address?.port ?? 0)
      if (req.url === '/exec') {
        boxHosts.push(req.headers.host)
        res
          .writeHead(200, { 'content-type': 'text/event-stream' })
          .end(
            'event: start\ndata: {"id":"cmd_1"}\n\n' +
              'event: exit\ndata: {"state":"exited","exitCode":0,"signal":null,"timedOut":false}\n\n'
          )
        return
      }
      connect.push(req.headers['zipbox-connect'])
      // The API names an address only to a caller that said it dials one; this one
      // would black-hole, so a client that used it never reaches the box.
      const direct = req.headers['zipbox-connect'] === 'direct'
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          id: 'sbx_1',
          status: 'running',
          createdAt: '2026-12-10T00:00:00.000Z',
          updatedAt: '2026-12-10T00:00:00.000Z',
          ready: true,
          readiness: 'ready',
          baseUrl: `http://localhost:${port}`,
          boxToken: 'bt_named',
          ...(direct ? { directIpv4: '192.0.2.1' } : {})
        })
      )
    })
    server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
      upgraded.add(socket)
      boxHosts.push(req.headers.host)
      const accept = createHash('sha1')
        .update(`${String(req.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64')
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: tribes.session\r\n\r\n`
      )
      const frame = Buffer.from('{"t":"o","d":"hi"}')
      socket.write(Buffer.concat([Buffer.from([0x81, frame.length]), frame]))
    })
    // Both loopback families: `localhost` may resolve to either.
    await new Promise<void>((resolve) => server?.listen(0, resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('no address')
    const zb = new Bundled({ apiKey: API_KEY, baseUrl: `http://localhost:${address.port}` })

    const result = await zb.sandbox('sbx_1').exec('true')
    const pty = await zb.sandbox('sbx_1').pty.create()
    const data = await new Promise<string>((resolve) => {
      pty.onData(resolve)
    })
    pty.detach()

    expect(result.exitCode).toBe(0)
    expect(data).toBe('hi')
    expect(connect.length).toBeGreaterThan(0)
    expect(connect.every((header) => header === undefined)).toBe(true)
    const host = `localhost:${address.port}`
    expect(boxHosts).toEqual([host, host])
  })
})

// A throwaway CA and certificates it signs, minted per run.
interface Issued {
  ca: string
  cert: (name: string) => Promise<{ cert: string; key: string }>
}

const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' }

async function throwawayCa(): Promise<Issued> {
  x509.cryptoProvider.set(crypto)
  const caKeys = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const notBefore = new Date(Date.now() - 60_000)
  const notAfter = new Date(Date.now() + 3_600_000)
  const ca = await x509.X509CertificateGenerator.createSelfSigned({
    name: 'CN=zipbox direct-dial test CA',
    keys: caKeys,
    notBefore,
    notAfter,
    signingAlgorithm: ALGORITHM,
    extensions: [new x509.BasicConstraintsExtension(true, undefined, true)]
  })
  return {
    ca: x509.PemConverter.encode(ca.rawData, 'CERTIFICATE'),
    cert: async (name) => {
      const keys = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
      const leaf = await x509.X509CertificateGenerator.create({
        subject: `CN=${name}`,
        issuer: ca.subject,
        publicKey: keys.publicKey,
        signingKey: caKeys.privateKey,
        notBefore,
        notAfter,
        signingAlgorithm: ALGORITHM,
        extensions: [new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: name }])]
      })
      const pkcs8 = await crypto.subtle.exportKey('pkcs8', keys.privateKey)
      return {
        cert: x509.PemConverter.encode(leaf.rawData, 'CERTIFICATE'),
        key: x509.PemConverter.encode(pkcs8, 'PRIVATE KEY')
      }
    }
  }
}

interface Seen {
  servername: unknown
  host: string | undefined
}

// The server name the client sent in its TLS handshake.
function servernameOf(req: IncomingMessage): unknown {
  return Reflect.get(req.socket, 'servername')
}

interface TlsBox {
  port: number
  seen: Seen[]
  // Closes the server and every socket it upgraded, which server.close() leaves open.
  close: () => Promise<void>
}

// The box's host: TLS with `cert`, `/healthz` over HTTP and a websocket on `/`.
async function tlsBox(cert: { cert: string; key: string }): Promise<TlsBox> {
  const seen: Seen[] = []
  const upgraded = new Set<Duplex>()
  const server = createHttpsServer(cert, (req, res) => {
    seen.push({ servername: servernameOf(req), host: req.headers.host })
    res.writeHead(200).end('ok')
  })
  server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
    seen.push({ servername: servernameOf(req), host: req.headers.host })
    upgraded.add(socket)
    const accept = createHash('sha1')
      .update(`${String(req.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: tribes.session\r\n\r\n`
    )
    // One unmasked text frame: "hi".
    socket.write(Buffer.from([0x81, 0x02, 0x68, 0x69]))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no address')
  return {
    port: address.port,
    seen,
    close: async () => {
      for (const socket of upgraded) socket.destroy()
      await new Promise((resolve) => server.close(resolve))
    }
  }
}

function errorCode(error: unknown): string | undefined {
  let current: unknown = error
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    const code: unknown = Reflect.get(current, 'code')
    if (typeof code === 'string') return code
    current = current.cause
  }
  return undefined
}

const REQUEST = { method: 'GET', headers: {}, body: undefined, signal: undefined }

describe('DirectDialer over TLS', () => {
  const boxes: TlsBox[] = []
  afterEach(async () => {
    await Promise.all(boxes.splice(0).map((box) => box.close()))
  })

  it("connects to the address with the box's host as server name, verified and in Host", async () => {
    const issued = await throwawayCa()
    const box = await tlsBox(await issued.cert(BOX_HOST))
    boxes.push(box)

    const response = await new DirectDialer(issued.ca).fetch(
      '127.0.0.1',
      `https://${BOX_HOST}:${box.port}/healthz`,
      REQUEST
    )

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('ok')
    expect(box.seen).toEqual([{ servername: BOX_HOST, host: `${BOX_HOST}:${box.port}` }])
  })

  it('fails the handshake on a certificate for another name', async () => {
    const issued = await throwawayCa()
    const box = await tlsBox(await issued.cert('other.test'))
    boxes.push(box)

    const failed = await new DirectDialer(issued.ca)
      .fetch('127.0.0.1', `https://${BOX_HOST}:${box.port}/healthz`, REQUEST)
      .catch((error: unknown) => error)

    expect(errorCode(failed)).toBe('ERR_TLS_CERT_ALTNAME_INVALID')
    expect(box.seen).toEqual([])
  })

  it('fails the handshake on a chain it cannot verify', async () => {
    const issued = await throwawayCa()
    const box = await tlsBox(await issued.cert(BOX_HOST))
    boxes.push(box)

    // The system roots: the throwaway CA is not one of them.
    const failed = await new DirectDialer()
      .fetch('127.0.0.1', `https://${BOX_HOST}:${box.port}/healthz`, REQUEST)
      .catch((error: unknown) => error)

    expect(errorCode(failed)).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE')
    expect(box.seen).toEqual([])
  })

  it('opens the PTY socket the same way', async () => {
    const issued = await throwawayCa()
    const box = await tlsBox(await issued.cert(BOX_HOST))
    boxes.push(box)

    const ws = await new DirectDialer(issued.ca).webSocket(
      '127.0.0.1',
      `wss://${BOX_HOST}:${box.port}/?session=s1`,
      ['tribes.session', 'bt_test']
    )
    const message = await new Promise<unknown>((resolve) => {
      ws.onmessage = (event) => {
        resolve(event.data)
      }
    })
    ws.close()

    expect(message).toBe('hi')
    expect(box.seen).toEqual([{ servername: BOX_HOST, host: `${BOX_HOST}:${box.port}` }])
  })

  it('refuses the PTY socket on a certificate for another name', async () => {
    const issued = await throwawayCa()
    const box = await tlsBox(await issued.cert('other.test'))
    boxes.push(box)

    const ws = await new DirectDialer(issued.ca).webSocket(
      '127.0.0.1',
      `wss://${BOX_HOST}:${box.port}/`,
      ['tribes.session', 'bt_test']
    )
    const outcome = await new Promise<string>((resolve) => {
      ws.onopen = () => {
        resolve('open')
      }
      ws.onclose = () => {
        resolve('closed')
      }
    })

    expect(outcome).toBe('closed')
    expect(box.seen).toEqual([])
  })
})
