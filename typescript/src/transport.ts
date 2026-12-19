import { sleep } from './backoff.js'
import type { DirectDialer } from './direct.js'
import { ZipboxError } from './errors.js'
import { isSandboxDetail, readJson } from './guards.js'
import { type HttpBody, type HttpClient, type HttpMethod, isUnsentFailure } from './http.js'
import { boxNotReadyError } from './readiness.js'
import type { SandboxDetail } from './types.js'

export interface ApiRequest {
  method: HttpMethod
  path: string
  headers?: Record<string, string>
  body?: HttpBody
  retry?: boolean
  unwrap?: (response: Response) => Promise<Response>
  signal?: AbortSignal | undefined
}

/** What a client that dials box addresses itself tells the control plane (rule 14). */
const DIRECT_HEADERS: Record<string, string> = { 'zipbox-connect': 'direct' }

/**
 * The control plane: `Authorization: Bearer <apiKey>` on every request, and
 * `Zipbox-Connect: direct` when this client dials box addresses itself, which it
 * knows only once its dialer has loaded.
 */
export class ControlPlane {
  // ES-private so `console.log`/`util.inspect` of a client never prints the key.
  readonly #apiKey: string

  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string,
    apiKey: string,
    private readonly direct: DirectDialer | null
  ) {
    this.#apiKey = apiKey
  }

  async request(request: ApiRequest): Promise<Response> {
    const direct = this.direct !== null && (await this.direct.ready())
    return this.http.send({
      method: request.method,
      url: `${this.baseUrl}${request.path}`,
      headers: {
        authorization: `Bearer ${this.#apiKey}`,
        ...(direct ? DIRECT_HEADERS : {}),
        ...request.headers
      },
      ...(request.body === undefined ? {} : { body: request.body }),
      ...(request.retry === undefined ? {} : { retry: request.retry }),
      ...(request.unwrap === undefined ? {} : { unwrap: request.unwrap }),
      signal: request.signal
    })
  }

  async getDetail(id: string, signal?: AbortSignal): Promise<SandboxDetail> {
    const response = await this.request({
      method: 'GET',
      path: `/sandbox/${encodeURIComponent(id)}`,
      signal
    })
    return readJson(response, isSandboxDetail, 'GET /sandbox/:id')
  }
}

/**
 * The readiness wait `create` uses: re-reads the box until it may be called, raising
 * the verdict of a box that will not come back by itself. Its reads seed the cache.
 */
export type ReadinessWait = (id: string, signal: AbortSignal | undefined) => Promise<SandboxDetail>

/** Where a box answers and the token it accepts. */
export interface ResolvedBox {
  baseUrl: string
  token: string
  /** The address to connect to instead of resolving `baseUrl`'s host (rule 14), or null. */
  directIpv4: string | null
  detail: SandboxDetail
}

// How long a private box's /challenge may take to answer before this device is
// taken to be off its tailnet (sdks/conformance/README.md rule 10).
const PRIVATE_PROBE_TIMEOUT_MS = 5_000

function privateUnreachable(id: string, detail: SandboxDetail): ZipboxError {
  return new ZipboxError({
    code: 'box_private_unreachable',
    message:
      `${detail.name ?? id} is private: it can only be reached from devices on your tailnet. ` +
      'Turn on Tailscale on this device (https://tailscale.com/download).'
  })
}

/**
 * A connection opened to a box's last known origin while a resume is in flight, so
 * the first call after it skips the TCP and TLS round trips. The box's host
 * terminates TLS and keeps serving while the box is paused.
 */
export interface BoxPreconnect {
  baseUrl: string
  controller: AbortController
}

// The box's health route: unauthenticated, cheap, and what its host itself probes.
const PRECONNECT_PATH = '/healthz'

function resolvedFromDetail(detail: SandboxDetail): ResolvedBox | null {
  if (!detail.ready || typeof detail.baseUrl !== 'string' || typeof detail.boxToken !== 'string') {
    return null
  }
  return {
    baseUrl: detail.baseUrl.replace(/\/+$/, ''),
    token: detail.boxToken,
    directIpv4: typeof detail.directIpv4 === 'string' ? detail.directIpv4 : null,
    detail
  }
}

/**
 * Requests to a box. The box token comes from `GET /sandbox/:id` on first use and
 * is cached for the life of the client. A 401 from the box re-reads the detail
 * once and retries once; a second 401 is the caller's `unauthorized`.
 *
 * A request nothing was sent for (connect, DNS, TLS handshake) means the cached
 * origin may be gone: a claimed box's baseUrl moves once, to its chosen name. It
 * sleeps one rung of the call's unsent ladder, re-reads the box with the readiness
 * wait and retries on what that returned, with no attempt ceiling: the wait's
 * verdict (paused, failed, deleted) or the caller's signal ends it. The ladder
 * resets only when the box answers.
 *
 * That second 401 is NOT a deleted key: a deleted key fails the re-read itself,
 * at the control plane. The control plane just vouched for the key, so the box has
 * not received its token yet — say so, and leave the retry to the caller.
 */
export class BoxTransport {
  // ES-private: these hold box tokens, which must never show up in a logged object.
  readonly #boxes = new Map<string, ResolvedBox>()
  readonly #inFlight = new Map<string, Promise<ResolvedBox>>()
  // Private boxes this client has already reached once.
  readonly #reachable = new Set<string>()
  // The last origin each box answered on, kept across invalidate: a paused box's
  // detail has none, and its resume pre-connects to the one it had.
  readonly #lastOrigins = new Map<string, ResolvedBox>()

  constructor(
    private readonly api: ControlPlane,
    private readonly http: HttpClient,
    private readonly waitReady: ReadinessWait
  ) {}

  /** Remember a detail the caller already fetched (create/get), so the box costs no extra GET. */
  seed(detail: SandboxDetail): void {
    const resolved = resolvedFromDetail(detail)
    if (resolved === null) {
      this.#boxes.delete(detail.id)
    } else {
      this.#boxes.set(detail.id, resolved)
      this.#lastOrigins.set(detail.id, resolved)
    }
  }

  /**
   * Open a connection to the box's last known origin, in parallel with its resume.
   * Null when this client never saw the box ready, or the box is private (off its
   * tailnet the connect would hang). Never awaited and never retried.
   *
   * Safe to dial early, unlike a create's placed origin: it is the origin a ready answer
   * already named for this box, an existing name whose DNS record is live and proven,
   * never a fresh name.
   */
  preconnect(id: string): BoxPreconnect | null {
    const last = this.#lastOrigins.get(id)
    if (last === undefined || last.detail.privateMode === true) return null
    return this.preconnectOrigin(last.baseUrl, last.directIpv4)
  }

  /**
   * Open a connection to `baseUrl`, at `address` when the box's detail named one.
   * Never awaited and never retried.
   */
  preconnectOrigin(baseUrl: string, address: string | null): BoxPreconnect {
    const origin = baseUrl.replace(/\/+$/, '')
    const controller = new AbortController()
    this.http.preconnect(`${origin}${PRECONNECT_PATH}`, address, controller.signal)
    return { baseUrl: origin, controller }
  }

  /**
   * Keep a pre-connect only while the resume answers on the same origin: a box that
   * moved (a name cutover, private mode) is reached the normal way, and the stale
   * connection is dropped. An answer that names no origin yet leaves it alone.
   */
  settlePreconnect(preconnect: BoxPreconnect | null, detail: SandboxDetail | null): void {
    if (preconnect === null || detail === null || typeof detail.baseUrl !== 'string') return
    if (detail.baseUrl.replace(/\/+$/, '') !== preconnect.baseUrl) preconnect.controller.abort()
  }

  invalidate(id: string): void {
    this.#boxes.delete(id)
    this.#reachable.delete(id)
  }

  /** The box's origin and token, fetching the detail when none is cached. */
  async resolve(id: string, signal?: AbortSignal): Promise<ResolvedBox> {
    const cached = this.#boxes.get(id)
    if (cached !== undefined) return cached
    // A shared read is bound to the signal of whoever started it: a caller with a
    // signal of its own reads alone, so another caller's abort never ends its call.
    if (signal !== undefined) return this.fetch(id, signal)
    const pending = this.#inFlight.get(id)
    if (pending !== undefined) return pending
    const promise = this.fetch(id, signal).finally(() => this.#inFlight.delete(id))
    this.#inFlight.set(id, promise)
    return promise
  }

  /** {@link resolve}, then make sure this device can reach the box (private boxes). */
  async reach(id: string, signal?: AbortSignal): Promise<ResolvedBox> {
    const box = await this.resolve(id, signal)
    await this.assertReachable(id, box, signal)
    return box
  }

  /**
   * Drop the cached target and run the readiness wait; its read cached the target it
   * returns. A box the wait returns but that cannot be called (a private box with no
   * tailnet yet) raises the same error a first read would. The reachability proof goes
   * with the target, as in the other SDKs: a private box this device lost its tailnet
   * path to is probed again and fails fast, instead of dialling it forever.
   */
  async reresolve(id: string, signal?: AbortSignal): Promise<ResolvedBox> {
    this.invalidate(id)
    const detail = await this.waitReady(id, signal)
    const box = this.#boxes.get(id)
    if (box === undefined) throw boxNotReadyError(id, detail)
    await this.assertReachable(id, box, signal)
    return box
  }

  async request(id: string, request: ApiRequest): Promise<Response> {
    // One ID through token refresh, re-resolution and transport retries.
    request = {
      ...request,
      headers: { 'zipbox-operation-id': crypto.randomUUID(), ...request.headers }
    }
    let box = await this.reach(id, request.signal)
    let unsentAttempt = 0
    let refreshed = false
    for (;;) {
      try {
        return await this.send(box, request)
      } catch (error) {
        if (!(error instanceof ZipboxError) && isUnsentFailure(error)) {
          await sleep(this.http.unsentDelay(unsentAttempt++), request.signal)
          box = await this.reresolve(id, request.signal)
          continue
        }
        if (!(error instanceof ZipboxError) || error.status !== 401) throw error
        if (refreshed) {
          throw new ZipboxError({
            code: 'unauthorized',
            message:
              `box ${id} has not received this API key's token yet: the control plane ` +
              'accepts the key, the box does not. A key created moments ago reaches its ' +
              'running boxes within seconds; retry then.',
            status: 401,
            retryable: true,
            requestId: error.requestId
          })
        }
        // The box answered: the unsent ladder starts over.
        unsentAttempt = 0
        refreshed = true
        this.invalidate(id)
        box = await this.resolve(id, request.signal)
      }
    }
  }

  /**
   * A private box answers only on its owner's tailnet. Off the tailnet its address
   * is not routed and a request would hang, so the first call probes /challenge
   * with a short deadline and fails fast with `box_private_unreachable`.
   */
  private async assertReachable(
    id: string,
    box: ResolvedBox,
    signal: AbortSignal | undefined
  ): Promise<void> {
    if (box.detail.privateMode !== true || this.#reachable.has(id)) return
    if (!(await this.http.answers(`${box.baseUrl}/challenge`, PRIVATE_PROBE_TIMEOUT_MS, signal))) {
      throw privateUnreachable(id, box.detail)
    }
    this.#reachable.add(id)
  }

  private send(box: ResolvedBox, request: ApiRequest): Promise<Response> {
    return this.http.send({
      method: request.method,
      url: `${box.baseUrl}${request.path}`,
      ...(box.directIpv4 === null ? {} : { address: box.directIpv4 }),
      headers: { authorization: `Bearer ${box.token}`, ...request.headers },
      ...(request.body === undefined ? {} : { body: request.body }),
      ...(request.retry === undefined ? {} : { retry: request.retry }),
      raiseUnsent: true,
      signal: request.signal
    })
  }

  private async fetch(id: string, signal?: AbortSignal): Promise<ResolvedBox> {
    const detail = await this.api.getDetail(id, signal)
    const resolved = resolvedFromDetail(detail)
    if (resolved === null) throw boxNotReadyError(id, detail)
    this.#boxes.set(id, resolved)
    this.#lastOrigins.set(id, resolved)
    return resolved
  }
}
