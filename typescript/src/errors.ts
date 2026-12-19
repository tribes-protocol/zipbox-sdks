import { isResizePreview } from './guards.js'
import type { ResizePreview } from './types.js'

/** Every public error code. The code is the contract; the message is for humans. */
export type ZipboxErrorCode =
  | 'invalid_request'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'insufficient_credits'
  | 'conflict'
  | 'rate_limited'
  | 'box_not_running'
  | 'unavailable'
  /**
   * The account holds 250 machine names (a deleted box keeps its name); reuse one
   * instead of creating a new one. See https://zipbox.ai/docs/machine-limit.
   */
  | 'machine_limit_reached'
  /** The box's key changed between reading it and sealing to it. */
  | 'box_key_changed'
  /** Private mode needs the box connected to a tailnet first. */
  | 'tailnet_not_connected'
  /** Company egress lockdown boxes cannot run Tailscale. */
  | 'tailscale_unavailable_egress_lockdown'
  /** The box's ZipOS predates Tailscale: accept the ZipOS update first. */
  | 'tailscale_requires_update'
  /** A private box, and this device is not on its tailnet. */
  | 'box_private_unreachable'
  /** Fork: the requested name is in use. */
  | 'name_taken'
  /** Fork: the source is not a box a fork supports (its class, or its disk layout). */
  | 'source_unsupported'
  /** Fork: the source is busy with another change; retry once it settles. */
  | 'source_busy'
  /** Fork: the source is running; fork with `sourcePolicy: 'pause_and_resume'`. */
  | 'pause_required'
  /** Fork: the source holds machine-scoped credentials; fork it from the dashboard. */
  | 'requires_interactive'
  /** The Idempotency-Key was already used for a different request. */
  | 'idempotency_mismatch'
  /** Fork: the source was deleted before it was captured. */
  | 'source_gone'
  /** Fork: the new box came up with its source's identity, so it was discarded. */
  | 'identity_reused'
  /** Fork: the copy could not produce a verified filesystem. */
  | 'copy_failed'
  /** Fork: the new box failed to boot. */
  | 'start_failed'
  /** Resize: no public host could hold this size even empty. A smaller size may fit. */
  | 'machine_size_unplaceable'
  /** Resize: the quote was built under another pricing revision; review the refreshed preview and ask again. */
  | 'pricing_revision_stale'

const ERROR_CODES: readonly ZipboxErrorCode[] = [
  'invalid_request',
  'unauthorized',
  'forbidden',
  'not_found',
  'insufficient_credits',
  'conflict',
  'rate_limited',
  'box_not_running',
  'unavailable',
  'machine_limit_reached',
  'box_key_changed',
  'tailnet_not_connected',
  'tailscale_unavailable_egress_lockdown',
  'tailscale_requires_update',
  'box_private_unreachable',
  'name_taken',
  'source_unsupported',
  'source_busy',
  'pause_required',
  'requires_interactive',
  'idempotency_mismatch',
  'source_gone',
  'identity_reused',
  'copy_failed',
  'start_failed',
  'machine_size_unplaceable',
  'pricing_revision_stale'
]

const DOCS_ERRORS_URL = 'https://zipbox.ai/docs/errors'

/** Constructor parameters of {@link ZipboxError}. */
export interface ZipboxErrorInit {
  code: ZipboxErrorCode
  preview?: ResizePreview
  message: string
  status?: number | null
  requestId?: string | null
  retryable?: boolean
  retryAfterMs?: number | null
}

/** The one error every SDK call raises. */
export class ZipboxError extends Error {
  /** Public error code; see https://zipbox.ai/docs/errors. */
  readonly code: ZipboxErrorCode
  /** Fresh server quote on pricing_revision_stale. Requires a new decision. */
  readonly preview?: ResizePreview
  /** HTTP status, when the failure was an HTTP response. */
  readonly status: number | null
  readonly requestId: string | null
  /** True when the same request may succeed later. */
  readonly retryable: boolean
  readonly retryAfterMs: number | null
  /** `https://zipbox.ai/docs/errors#<code>`. */
  readonly docsUrl: string

  constructor(init: ZipboxErrorInit) {
    super(init.message)
    this.name = 'ZipboxError'
    this.code = init.code
    this.preview = init.preview
    this.status = init.status ?? null
    this.requestId = init.requestId ?? null
    this.retryable = init.retryable ?? isRetryableCode(init.code)
    this.retryAfterMs = init.retryAfterMs ?? null
    this.docsUrl = `${DOCS_ERRORS_URL}#${init.code}`
  }

  /** A plain object view, for logging. */
  toJSON(): Record<string, string | number | boolean | null> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      status: this.status,
      requestId: this.requestId,
      retryable: this.retryable,
      retryAfterMs: this.retryAfterMs,
      docsUrl: this.docsUrl
    }
  }
}

function isRetryableCode(code: ZipboxErrorCode): boolean {
  switch (code) {
    case 'rate_limited':
    case 'unavailable':
    case 'box_not_running':
      return true
    case 'invalid_request':
    case 'unauthorized':
    case 'forbidden':
    case 'not_found':
    case 'insufficient_credits':
    case 'conflict':
    case 'machine_limit_reached':
    case 'box_key_changed':
    case 'tailnet_not_connected':
    case 'tailscale_unavailable_egress_lockdown':
    case 'tailscale_requires_update':
    case 'box_private_unreachable':
    case 'name_taken':
    case 'source_unsupported':
    case 'source_busy':
    case 'pause_required':
    case 'requires_interactive':
    case 'idempotency_mismatch':
    case 'source_gone':
    case 'identity_reused':
    case 'copy_failed':
    case 'start_failed':
    case 'machine_size_unplaceable':
    case 'pricing_revision_stale':
      return false
  }
}

/** The status → code mapping for a response that carried no error envelope. */
export function codeForStatus(status: number): ZipboxErrorCode {
  switch (status) {
    case 400:
    case 413:
    case 422:
      return 'invalid_request'
    case 401:
      return 'unauthorized'
    case 402:
      return 'insufficient_credits'
    case 403:
      return 'forbidden'
    case 404:
      return 'not_found'
    case 409:
      return 'conflict'
    case 429:
      return 'rate_limited'
    case 502:
      return 'box_not_running'
    default:
      return status >= 500 ? 'unavailable' : 'invalid_request'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isErrorCode(value: unknown): value is ZipboxErrorCode {
  return typeof value === 'string' && ERROR_CODES.some((code) => code === value)
}

/** `Retry-After` in seconds or an HTTP date, as milliseconds. */
export function parseRetryAfter(header: string | null, nowMs: number): number | null {
  if (header === null || header.trim() === '') return null
  const seconds = Number(header)
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000))
  const at = Date.parse(header)
  return Number.isNaN(at) ? null : Math.max(0, at - nowMs)
}

/** Build the error for a non-2xx response from its status, headers and parsed body. */
export function errorFromResponse(params: {
  status: number
  headers: Headers
  body: unknown
}): ZipboxError {
  const retryAfterHeader = parseRetryAfter(params.headers.get('retry-after'), Date.now())
  const headerRequestId = params.headers.get('x-request-id') ?? params.headers.get('cf-ray')
  const envelope = isRecord(params.body) ? params.body.error : undefined
  if (isRecord(envelope) && isErrorCode(envelope.code)) {
    const retryAfterMs =
      typeof envelope.retryAfterMs === 'number' ? envelope.retryAfterMs : retryAfterHeader
    return new ZipboxError({
      code: envelope.code,
      ...(isResizePreview(envelope.preview) ? { preview: envelope.preview } : {}),
      message: typeof envelope.message === 'string' ? envelope.message : envelope.code,
      status: params.status,
      requestId: typeof envelope.requestId === 'string' ? envelope.requestId : headerRequestId,
      ...(typeof envelope.retryable === 'boolean' ? { retryable: envelope.retryable } : {}),
      retryAfterMs: retryAfterHeader ?? retryAfterMs
    })
  }
  const code = codeForStatus(params.status)
  const message =
    typeof envelope === 'string' && envelope.length > 0 ? envelope : `HTTP ${params.status}`
  return new ZipboxError({
    code,
    message,
    status: params.status,
    requestId: headerRequestId,
    retryAfterMs: retryAfterHeader
  })
}
