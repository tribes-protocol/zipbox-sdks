// Direct dial (sdks/conformance/README.md rule 14): a box whose detail carries
// `directIpv4` is reached at that address, with the TLS server name, the certificate
// check and `Host` still its origin's host, so a fresh or moved box answers before
// any resolver knows its name.
import type { LookupAddress, LookupOptions } from 'node:dns'

import type * as Undici from 'undici'

import type { WebSocketLike } from './types.js'

type UndiciModule = typeof Undici

/** Where this process runs: only Node can dial an address with its own TLS server name. */
export type Runtime = 'node' | 'bun' | 'deno' | 'workerd' | 'other'

export function currentRuntime(): Runtime {
  if (typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers') {
    return 'workerd'
  }
  if (typeof process === 'undefined' || typeof process.versions !== 'object') return 'other'
  if (process.versions.bun !== undefined) return 'bun'
  if (process.versions.deno !== undefined) return 'deno'
  return 'node'
}

// A proxy resolves the box's name itself, so a client behind one keeps the gated path.
export const PROXY_VARIABLES = ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']

export interface DirectConnectInputs {
  /** The `directConnect` option. */
  option: boolean
  /** The caller passed its own `fetch`: the SDK does not own the HTTP transport. */
  fetchInjected: boolean
  /** The caller passed its own `WebSocket`: the SDK does not own the PTY transport. */
  webSocketInjected: boolean
  runtime: Runtime
  env: Record<string, string | undefined>
}

/** Whether this client dials box addresses itself, and so sends `Zipbox-Connect: direct`. */
export function dialsDirect(inputs: DirectConnectInputs): boolean {
  return (
    inputs.option &&
    !inputs.fetchInjected &&
    !inputs.webSocketInjected &&
    inputs.runtime === 'node' &&
    !PROXY_VARIABLES.some((name) => (inputs.env[name] ?? '') !== '')
  )
}

// A bundler follows only a literal import specifier: undici stays out of every
// Worker, browser and Deno bundle of this SDK, and is loaded only on Node. It stays
// out of a Node bundle too, so a bundled app without `node_modules` cannot load it:
// `DirectDialer.ready` is how the client learns that before it promises to dial.
const UNDICI_SPECIFIER = 'undici'

function isUndici(value: unknown): value is UndiciModule {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'Agent') === 'function' &&
    typeof Reflect.get(value, 'fetch') === 'function' &&
    typeof Reflect.get(value, 'WebSocket') === 'function'
  )
}

async function loadUndici(): Promise<UndiciModule> {
  const loaded: unknown = await import(UNDICI_SPECIFIER)
  if (!isUndici(loaded)) throw new Error('undici did not load: it is a dependency of @zipbox/sdk')
  return loaded
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number
) => void

/** A request to a box as {@link DirectDialer.fetch} sends it. */
export interface DirectRequest {
  method: string
  headers: Record<string, string>
  body: string | Uint8Array | undefined
  signal: AbortSignal | undefined
}

/**
 * Connects to box addresses through undici: one Agent per address, whose lookup
 * answers that address for any name, so the URL (and with it SNI, the certificate
 * check and `Host`) stays the box's origin. A box that moves gets a new address and
 * so a new pool: no connection to the host it left is reused.
 */
export class DirectDialer {
  readonly #agents = new Map<string, Undici.Agent>()
  #undici: Promise<UndiciModule> | null = null
  #ready: Promise<boolean> | null = null

  /** `ca`: trust this CA instead of the system roots. Tests only. */
  constructor(private readonly ca?: string) {}

  /**
   * Whether undici loaded, decided once. The client sends `Zipbox-Connect: direct` and
   * dials through this only when it did; when it did not (a bundle that left undici
   * out), it sends nothing and reaches boxes by name, as with `directConnect` off.
   */
  ready(): Promise<boolean> {
    this.#ready ??= this.load().then(
      () => true,
      () => false
    )
    return this.#ready
  }

  async fetch(address: string, url: string, request: DirectRequest): Promise<Response> {
    const undici = await this.load()
    const response = await undici.fetch(url, {
      method: request.method,
      headers: request.headers,
      ...(request.body === undefined ? {} : { body: request.body }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      dispatcher: this.agent(undici, address)
    })
    // The global Response the rest of the SDK reads, over undici's body stream: on Node
    // both are the one `stream/web` ReadableStream.
    const body: unknown = response.body
    return new Response(body instanceof ReadableStream ? body : null, {
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers]
    })
  }

  /** A socket at `address`, or by `url`'s host when the box's detail named none. */
  async webSocket(
    address: string | null,
    url: string,
    protocols: string[]
  ): Promise<WebSocketLike> {
    const undici = await this.load()
    return address === null
      ? new undici.WebSocket(url, { protocols })
      : new undici.WebSocket(url, { protocols, dispatcher: this.agent(undici, address) })
  }

  private load(): Promise<UndiciModule> {
    this.#undici ??= loadUndici()
    return this.#undici
  }

  private agent(undici: UndiciModule, address: string): Undici.Agent {
    let agent = this.#agents.get(address)
    if (agent === undefined) {
      const family = address.includes(':') ? 6 : 4
      const lookup = (
        _hostname: string,
        options: LookupOptions,
        callback: LookupCallback
      ): void => {
        if (options.all === true) {
          callback(null, [{ address, family }])
        } else {
          callback(null, address, family)
        }
      }
      agent = new undici.Agent({
        connect: { lookup, ...(this.ca === undefined ? {} : { ca: this.ca }) }
      })
      this.#agents.set(address, agent)
    }
    return agent
  }
}
