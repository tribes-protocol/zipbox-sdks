import { ZipboxError } from './errors.js'
import type {
  CommandRecord,
  FileEntry,
  JsonObject,
  MachineSize,
  MachineQuote,
  CurrentPrice,
  ResizePreview,
  ResizeResult,
  ResizeConfirmation,
  SandboxDeadline,
  SandboxDetail,
  SandboxFork,
  SandboxInfo,
  TransitionCancelOutcome
} from './types.js'

// Light runtime checks at the response boundary. They verify the fields the SDK
// relies on, so a proxy error page or a renamed field fails loudly here instead of
// as an `undefined` three calls later.

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isJsonObject(value: unknown): value is JsonObject {
  return isRecord(value)
}

export function isMachineSize(value: unknown): value is MachineSize {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value.vcpus) &&
    Number.isSafeInteger(value.memMib) &&
    Number.isSafeInteger(value.diskGb)
  )
}

export function isMachineQuote(value: unknown): value is MachineQuote {
  return (
    isRecord(value) &&
    isMachineSize(value.machineSize) &&
    typeof value.label === 'string' &&
    typeof value.isNoop === 'boolean' &&
    typeof value.endsAllowance === 'boolean' &&
    Number.isSafeInteger(value.includedVcpus) &&
    Number.isSafeInteger(value.extraVcpus) &&
    Number.isSafeInteger(value.ramCents) &&
    Number.isSafeInteger(value.extraCpuCents) &&
    Number.isSafeInteger(value.diskCents) &&
    Number.isSafeInteger(value.storedRateAdjustmentCents) &&
    Number.isSafeInteger(value.monthlyCents) &&
    typeof value.usdPerHour === 'string' &&
    /^\d+\.\d{6}$/.test(value.usdPerHour) &&
    Number.isSafeInteger(value.hoursPerDay) &&
    Number.isSafeInteger(value.estimatedMonthlyCents)
  )
}

export function isCurrentPrice(value: unknown): value is CurrentPrice {
  return (
    isRecord(value) &&
    isMachineSize(value.machineSize) &&
    (value.pricingTerms === 'standard' || value.pricingTerms === 'allowance') &&
    typeof value.usdPerHour === 'string' &&
    /^\d+\.\d{6}$/.test(value.usdPerHour) &&
    Number.isSafeInteger(value.monthlyCents)
  )
}

export function isResizePreview(value: unknown): value is ResizePreview {
  return (
    isRecord(value) &&
    typeof value.sandboxId === 'string' &&
    Number.isSafeInteger(value.pricingRevision) &&
    Number.isSafeInteger(value.priceVersion) &&
    isCurrentPrice(value.current) &&
    isMachineQuote(value.target) &&
    typeof value.starts === 'boolean' &&
    typeof value.restarts === 'boolean'
  )
}

export function isResizeConfirmation(value: unknown): value is ResizeConfirmation {
  return (
    isRecord(value) &&
    isMachineSize(value.machineSize) &&
    Number.isSafeInteger(value.expectedRevision) &&
    Number.isSafeInteger(value.priceVersion) &&
    Number.isSafeInteger(value.expectedMonthlyCents) &&
    typeof value.requestId === 'string' &&
    typeof value.confirmRestart === 'boolean' &&
    typeof value.acknowledgeAllowance === 'boolean'
  )
}

export function isResizeResult(value: unknown): value is ResizeResult {
  return (
    isRecord(value) &&
    typeof value.requestId === 'string' &&
    isMachineSize(value.machineSize) &&
    (value.status === 'pending' || value.status === 'committed' || value.status === 'noop')
  )
}

export function isSandboxInfo(value: unknown): value is SandboxInfo {
  return isRecord(value) && typeof value.id === 'string' && typeof value.status === 'string'
}

export function isSandboxDetail(value: unknown): value is SandboxDetail {
  return isSandboxInfo(value) && typeof Reflect.get(value, 'ready') === 'boolean'
}

export function isSandboxFork(value: unknown): value is SandboxFork {
  return (
    isRecord(value) &&
    typeof value.operationId === 'string' &&
    typeof value.childSandboxId === 'string' &&
    typeof value.phase === 'string'
  )
}

/** `202` from `POST /sandbox/:id/fork`. */
export interface ForkAccepted {
  operationId: string
  // Null once a cancelled or failed fork removed the box (a replay of the same
  // Idempotency-Key answers its tombstone).
  sandbox: SandboxInfo | null
  fork: SandboxFork
}

export function isForkAccepted(value: unknown): value is ForkAccepted {
  return (
    isRecord(value) &&
    typeof value.operationId === 'string' &&
    (value.sandbox === null || isSandboxInfo(value.sandbox)) &&
    isSandboxFork(value.fork)
  )
}

export interface TransitionCancelResult {
  outcome: TransitionCancelOutcome
}

export function isTransitionCancelResult(value: unknown): value is TransitionCancelResult {
  return (
    isRecord(value) &&
    (value.outcome === 'cleared' || value.outcome === 'cancelling' || value.outcome === 'none')
  )
}

/** `PUT` and `DELETE /sandbox/:id/deadline`. */
export function isSandboxDeadline(value: unknown): value is SandboxDeadline {
  return isRecord(value) && (value.deleteAt === null || typeof value.deleteAt === 'string')
}

export function isCommandRecord(value: unknown): value is CommandRecord {
  return isRecord(value) && typeof value.id === 'string' && typeof value.state === 'string'
}

function isFileEntry(value: unknown): value is FileEntry {
  return isRecord(value) && typeof value.name === 'string' && typeof value.kind === 'string'
}

export interface FileListing {
  path: string
  entries: FileEntry[]
  truncated: boolean
}

export function isFileListing(value: unknown): value is FileListing {
  return (
    isRecord(value) &&
    typeof value.path === 'string' &&
    Array.isArray(value.entries) &&
    value.entries.every(isFileEntry)
  )
}

/** Read a JSON body and check it, or throw an `unavailable` error naming what was expected. */
export async function readJson<T>(
  response: Response,
  guard: (value: unknown) => value is T,
  what: string
): Promise<T> {
  // A connection the server closed mid-body rejects the read (undici: "terminated"):
  // that is the usual retryable network error, never a raw TypeError.
  const text = await response.text().catch((caught: unknown) => {
    throw new ZipboxError({
      code: 'unavailable',
      message: caught instanceof Error ? caught.message : 'network error',
      status: response.status,
      retryable: true
    })
  })
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = undefined
  }
  if (!guard(parsed)) {
    throw new ZipboxError({
      code: 'unavailable',
      message: `unexpected response for ${what}`,
      status: response.status,
      retryable: false
    })
  }
  return parsed
}

export function isArrayOf<T>(guard: (value: unknown) => value is T) {
  return (value: unknown): value is T[] => Array.isArray(value) && value.every(guard)
}
