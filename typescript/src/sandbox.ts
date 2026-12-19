import { sleep } from './backoff.js'
import {
  cancelTransition,
  clearDeadline,
  type ClientContext,
  deleteBox,
  getDetail,
  lifecycle,
  pauseBox,
  resumeBox,
  retryDelay,
  setDeadline,
  setPrivate,
  previewResize,
  resizeBox,
  waitUntilReady
} from './context.js'
import { ZipboxError } from './errors.js'
import { type Cmd, execBody, toExecEvent } from './exec.js'
import { forkBox, getFork } from './fork.js'
import { isCommandRecord, isFileListing, isRecord, readJson } from './guards.js'
import { resolveBoxPath, shellQuote, splitBoxPath } from './paths.js'
import { PtyApi } from './pty.js'
import { parseSse } from './sse.js'
import { Tailscale } from './tailscale.js'
import type {
  CallOptions,
  DeleteSandboxOptions,
  CommandEventsOptions,
  CommandRecord,
  ExecBackgroundOptions,
  ExecEvent,
  ExecOptions,
  ExecResult,
  ExecSignal,
  FileEntry,
  ForkSandboxOptions,
  LogsOptions,
  PreviewLink,
  PreviewOptions,
  RunCodeLanguage,
  SandboxDeadline,
  SandboxDetail,
  SandboxFork,
  SandboxStatus,
  SandboxTier,
  ResizeConfirmation,
  ResizePreview,
  ResizeTarget,
  ResizeResult,
  SetDeadlineOptions,
  SshInfo,
  TransitionCancelOutcome
} from './types.js'

const decoder = new TextDecoder()
const previewOperation = Symbol('previewOperation')

function eventsQuery(since: string | undefined): string {
  return since === undefined ? '' : `?since=${encodeURIComponent(since)}`
}

async function* readEvents(
  response: Response,
  signal: AbortSignal | undefined
): AsyncGenerator<ExecEvent> {
  if (response.body === null) {
    throw new ZipboxError({ code: 'unavailable', message: 'exec response had no body' })
  }
  try {
    for await (const raw of parseSse(response.body)) {
      const event = toExecEvent(raw)
      if (event !== null) yield event
    }
  } catch (error) {
    // A connection that drops mid-stream is a transient `unavailable`, never a raw
    // fetch error; an abort the caller asked for stays an abort.
    if (signal?.aborted === true || error instanceof ZipboxError) throw error
    throw new ZipboxError({
      code: 'unavailable',
      message: `exec stream dropped: ${error instanceof Error ? error.message : String(error)}`,
      retryable: true
    })
  }
}

async function collect(events: AsyncIterable<ExecEvent>): Promise<ExecResult> {
  let id = ''
  let stdout = ''
  let stderr = ''
  for await (const event of events) {
    switch (event.type) {
      case 'start':
        id = event.id
        break
      case 'stdout':
        stdout += event.data
        break
      case 'stderr':
        stderr += event.data
        break
      case 'gap':
        break
      case 'exit':
        return { id, exitCode: event.exitCode, stdout, stderr }
    }
  }
  throw new ZipboxError({ code: 'unavailable', message: `command ${id} ended without an exit` })
}

/** Commands on one box: `GET/POST /exec/*`. */
export class Commands {
  constructor(
    private readonly ctx: ClientContext,
    private readonly sandboxId: string
  ) {}

  /** Running and recently finished commands. */
  async list(options: CallOptions = {}): Promise<CommandRecord[]> {
    const response = await this.ctx.boxes.request(this.sandboxId, {
      method: 'GET',
      path: '/exec',
      signal: options.signal
    })
    const body = await readJson(
      response,
      (value: unknown): value is { commands: CommandRecord[] } =>
        isRecord(value) && Array.isArray(value.commands) && value.commands.every(isCommandRecord),
      'GET /exec'
    )
    return body.commands
  }

  /** One command's record. */
  async get(commandId: string, options: CallOptions = {}): Promise<CommandRecord> {
    const response = await this.ctx.boxes.request(this.sandboxId, {
      method: 'GET',
      path: `/exec/${encodeURIComponent(commandId)}`,
      signal: options.signal
    })
    return readJson(response, isCommandRecord, 'GET /exec/:id')
  }

  /** A handle on a command by id, without a network call. */
  handle(commandId: string): Command {
    return new Command(this, commandId, null)
  }

  /** One SSE connection to a command's output: replays from a cursor, ends on exit or a drop. */
  private async *stream(
    commandId: string,
    options: CommandEventsOptions
  ): AsyncGenerator<ExecEvent> {
    const response = await this.ctx.boxes.request(this.sandboxId, {
      method: 'GET',
      path: `/exec/${encodeURIComponent(commandId)}/events${eventsQuery(options.since)}`,
      headers: { accept: 'text/event-stream' },
      signal: options.signal
    })
    yield* readEvents(response, options.signal)
  }

  /**
   * Replay a command's output from a cursor (default: the start) and follow it to
   * its exit, re-attaching from the last cursor whenever the stream drops. A
   * followed command is a live surface: there is no attempt ceiling and no idle
   * timeout. Reconnects back off exponentially (capped, with jitter) and the
   * ladder resets only when an event arrives. It ends after `exit`, on a
   * non-retryable error (e.g. `not_found`), or when the signal aborts.
   */
  async *events(commandId: string, options: CommandEventsOptions = {}): AsyncGenerator<ExecEvent> {
    let cursor = options.since
    let failures = 0
    for (;;) {
      let retryAfterMs = 0
      try {
        for await (const event of this.stream(commandId, {
          ...(cursor === undefined ? {} : { since: cursor }),
          ...(options.signal === undefined ? {} : { signal: options.signal })
        })) {
          failures = 0
          cursor = event.cursor
          yield event
          if (event.type === 'exit') return
        }
      } catch (error) {
        if (!(error instanceof ZipboxError) || !error.retryable) throw error
        retryAfterMs = error.retryAfterMs ?? 0
      }
      await sleep(Math.max(retryAfterMs, retryDelay(this.ctx, failures)), options.signal)
      failures++
    }
  }

  /** Append bytes to the command's stdin (started with `stdin: true`). */
  async stdin(
    commandId: string,
    data: string | Uint8Array,
    options: CallOptions = {}
  ): Promise<void> {
    await this.ctx.boxes.request(this.sandboxId, {
      method: 'POST',
      path: `/exec/${encodeURIComponent(commandId)}/stdin`,
      body: { raw: data },
      signal: options.signal
    })
  }

  /** Close the command's stdin. */
  async closeStdin(commandId: string, options: CallOptions = {}): Promise<void> {
    await this.ctx.boxes.request(this.sandboxId, {
      method: 'POST',
      path: `/exec/${encodeURIComponent(commandId)}/stdin?close=1`,
      body: { raw: '' },
      signal: options.signal
    })
  }

  /** Send a signal to the command's process group. */
  async signal(commandId: string, signal: ExecSignal, options: CallOptions = {}): Promise<void> {
    await this.ctx.boxes.request(this.sandboxId, {
      method: 'POST',
      path: `/exec/${encodeURIComponent(commandId)}/signal`,
      body: { json: { signal } },
      signal: options.signal
    })
  }
}

/** A command started with {@link Sandbox.execBackground}, or a handle from {@link Commands.handle}. */
export class Command {
  constructor(
    private readonly commands: Commands,
    /** The command id. */
    readonly id: string,
    /** The record as of the last read; null for a handle that has not read it. */
    public record: CommandRecord | null
  ) {}

  /** Re-read the record. */
  async get(options: CallOptions = {}): Promise<CommandRecord> {
    this.record = await this.commands.get(this.id, options)
    return this.record
  }

  /** Output from a cursor (default: the start), following until exit. */
  events(options: CommandEventsOptions = {}): AsyncGenerator<ExecEvent> {
    return this.commands.events(this.id, options)
  }

  /** Wait for the command to exit and collect its whole output. */
  wait(options: CallOptions = {}): Promise<ExecResult> {
    return collect(this.commands.events(this.id, options))
  }

  /** Append bytes to stdin. */
  stdin(data: string | Uint8Array, options: CallOptions = {}): Promise<void> {
    return this.commands.stdin(this.id, data, options)
  }

  /** Close stdin. */
  closeStdin(options: CallOptions = {}): Promise<void> {
    return this.commands.closeStdin(this.id, options)
  }

  /** Signal the command. */
  signal(signal: ExecSignal, options: CallOptions = {}): Promise<void> {
    return this.commands.signal(this.id, signal, options)
  }

  toJSON(): CommandRecord | { id: string } {
    return this.record ?? { id: this.id }
  }
}

/** Files on one box. Relative paths resolve against /root/workspace. */
export class Files {
  constructor(
    private readonly ctx: ClientContext,
    private readonly sandboxId: string
  ) {}

  /** Read a file (up to 250 MiB). */
  async read(path: string, options: CallOptions = {}): Promise<Uint8Array> {
    const response = await this.ctx.boxes.request(this.sandboxId, {
      method: 'GET',
      path: `/files/download?path=${encodeURIComponent(resolveBoxPath(path))}`,
      signal: options.signal
    })
    return new Uint8Array(await response.arrayBuffer())
  }

  /** Read a file as UTF-8 text. */
  async readText(path: string, options: CallOptions = {}): Promise<string> {
    return decoder.decode(await this.read(path, options))
  }

  /** Write a file atomically (up to 250 MiB). The directory must exist. */
  async write(
    path: string,
    content: string | Uint8Array,
    options: CallOptions = {}
  ): Promise<void> {
    const { dir, name } = splitBoxPath(path)
    await this.ctx.boxes.request(this.sandboxId, {
      method: 'POST',
      path: `/files/write?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(name)}`,
      body: { raw: content },
      signal: options.signal
    })
  }

  /** List a directory. */
  async list(path = '/root/workspace', options: CallOptions = {}): Promise<FileEntry[]> {
    const response = await this.ctx.boxes.request(this.sandboxId, {
      method: 'GET',
      path: `/files?path=${encodeURIComponent(resolveBoxPath(path))}`,
      signal: options.signal
    })
    const listing = await readJson(response, isFileListing, 'GET /files')
    return listing.entries
  }

  /** One entry's metadata, read from its parent directory. */
  async stat(path: string, options: CallOptions = {}): Promise<FileEntry> {
    const { dir, name } = splitBoxPath(path)
    const entry = (await this.list(dir, options)).find((candidate) => candidate.name === name)
    if (entry === undefined) {
      throw new ZipboxError({ code: 'not_found', message: `no such file: ${resolveBoxPath(path)}` })
    }
    return entry
  }

  /** Create a directory. */
  mkdir(path: string, options: CallOptions = {}): Promise<void> {
    return this.mutate({ action: 'mkdir', path: resolveBoxPath(path) }, options)
  }

  /** Move or rename. */
  move(from: string, to: string, options: CallOptions = {}): Promise<void> {
    return this.mutate(
      { action: 'move', path: resolveBoxPath(from), destination: resolveBoxPath(to) },
      options
    )
  }

  /** Copy a file or directory. */
  copy(from: string, to: string, options: CallOptions = {}): Promise<void> {
    return this.mutate(
      { action: 'copy', path: resolveBoxPath(from), destination: resolveBoxPath(to) },
      options
    )
  }

  /** Delete a file or directory. */
  delete(path: string, options: CallOptions = {}): Promise<void> {
    return this.mutate({ action: 'delete', path: resolveBoxPath(path) }, options)
  }

  /** Copy a local file to the box (Node). */
  async upload(localPath: string, remotePath: string, options: CallOptions = {}): Promise<void> {
    const { readFile } = await import('node:fs/promises')
    await this.write(remotePath, new Uint8Array(await readFile(localPath)), options)
  }

  /** Copy a file from the box to a local path (Node). */
  async download(remotePath: string, localPath: string, options: CallOptions = {}): Promise<void> {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(localPath, await this.read(remotePath, options))
  }

  private async mutate(
    body: { action: 'mkdir' | 'move' | 'copy' | 'delete'; path: string; destination?: string },
    options: CallOptions
  ): Promise<void> {
    await this.ctx.boxes.request(this.sandboxId, {
      method: 'POST',
      path: '/files/mutate',
      body: { json: body },
      signal: options.signal
    })
  }
}

/** Public HTTPS URLs for ports on one box, served by the box's own Caddy. */
export class Preview {
  constructor(
    private readonly box: Sandbox,
    private readonly ctx: ClientContext
  ) {}

  /**
   * Publish `127.0.0.1:<port>`: at `https://<label>--<name>.zbox.sh` on a public box,
   * `https://<label>.<name>.zbox.sh` on a private one. Public: anyone with the URL
   * reaches it.
   */
  async create(port: number, options: PreviewOptions = {}): Promise<PreviewLink> {
    const label = options.label ?? `p${port}`
    const host = `${label}.${await this.box.host(options)}`
    const attemptOptions = { ...options, [previewOperation]: crypto.randomUUID() }
    let attempt = 0
    for (;;) {
      let retryAfterMs = 0
      try {
        const result = await this.box.exec(
          ['tribes-caddy', 'add', host, `127.0.0.1:${port}`, '--no-wait', '--preview'],
          attemptOptions
        )
        // The box names the URL it serves the preview at; a box that names none
        // (an older guest, or a private box) serves it at the host it was given.
        if (result.exitCode === 0) {
          return { url: readyPreviewUrl(result.stdout) ?? `https://${host}`, label }
        }
        if (result.exitCode !== 75)
          throw new ZipboxError({
            code: 'conflict',
            message: `preview failed: ${result.stderr.trim() || result.stdout.trim()}`
          })
        let pending: unknown
        try {
          pending = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '')
        } catch {
          throw new ZipboxError({
            code: 'conflict',
            message: 'preview returned invalid pending status'
          })
        }
        if (
          !isRecord(pending) ||
          pending.status !== 'pending' ||
          typeof pending.retryAfterMs !== 'number' ||
          !Number.isFinite(pending.retryAfterMs) ||
          pending.retryAfterMs < 0
        ) {
          throw new ZipboxError({
            code: 'conflict',
            message: 'preview returned invalid pending status'
          })
        }
        retryAfterMs = pending.retryAfterMs
      } catch (error) {
        if (!(error instanceof ZipboxError) || !error.retryable) throw error
        retryAfterMs = error.retryAfterMs ?? 0
      }
      // This operation is idempotent by hostname. A lost response can be retried;
      // only a preview the box serves exits 0. Pending never resets the ladder.
      await sleep(Math.max(retryAfterMs, retryDelay(this.ctx, attempt++)), options.signal)
    }
  }

  /** Remove a preview by its label (or full host). */
  async remove(label: string, options: CallOptions = {}): Promise<void> {
    const host = label.includes('.') ? label : `${label}.${await this.box.host(options)}`
    await this.box.run(['tribes-caddy', 'rm', host, '--preview'], 'preview removal', options)
  }
}

// The URL a box reports for a ready preview: its last stdout line,
// `{"status":"ready","url":"https://…"}`. Null when it reports none.
function readyPreviewUrl(stdout: string): string | null {
  const last = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .at(-1)
  if (last === undefined) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(last)
  } catch {
    return null
  }
  return isRecord(parsed) &&
    parsed.status === 'ready' &&
    typeof parsed.url === 'string' &&
    parsed.url.startsWith('https://')
    ? parsed.url
    : null
}

const RUN_CODE_INTERPRETERS: Record<RunCodeLanguage, { bin: string; ext: string }> = {
  python: { bin: 'python3', ext: 'py' },
  node: { bin: 'node', ext: 'mjs' },
  bash: { bin: 'bash', ext: 'sh' }
}

// Finds the box's desktop display rather than assuming :1.
// ffmpeg's x11grab, which the platform image ships (it has no ImageMagick). Under
// pipefail a capture that fails is a non-zero exit, not an empty PNG.
const SCREENSHOT_COMMAND =
  "set -o pipefail; d=$(ls /tmp/.X11-unix 2>/dev/null | sed -n 's/^X//p' | sort -n | tail -n1); " +
  'ffmpeg -loglevel error -f x11grab -i ":${d:-1}" -frames:v 1 -f image2pipe -vcodec png - | base64 -w0'

/**
 * One box. Holds the row it was read with (`info`), and every operation on the
 * box itself. Get one from `zb.sandboxes.create/get/getOrCreate` or, without a
 * network call, `zb.sandbox(id)`.
 */
export class Sandbox {
  /** Commands on this box. */
  readonly commands: Commands
  /** Files on this box. */
  readonly files: Files
  /** Terminals on this box. */
  readonly pty: PtyApi
  /** Published ports on this box. */
  readonly preview: Preview
  /** The box on your tailnet. */
  readonly tailscale: Tailscale
  private detail: SandboxDetail | null

  constructor(
    private readonly ctx: ClientContext,
    /** The box id. */
    readonly id: string,
    detail: SandboxDetail | null
  ) {
    this.detail = detail
    this.commands = new Commands(ctx, id)
    this.files = new Files(ctx, id)
    this.pty = new PtyApi(ctx, id)
    this.preview = new Preview(this, this.ctx)
    this.tailscale = new Tailscale(ctx, id)
  }

  /** The row as last read, or null for a handle made by `zb.sandbox(id)`. */
  get info(): SandboxDetail | null {
    return this.detail
  }

  get name(): string | null {
    return this.detail?.name ?? null
  }

  get status(): SandboxStatus | null {
    return this.detail?.status ?? null
  }

  get tier(): SandboxTier | null {
    return this.detail?.tier ?? null
  }

  get ready(): boolean {
    return this.detail?.ready ?? false
  }

  get baseUrl(): string | null {
    return this.detail?.baseUrl ?? null
  }

  get ipv6(): string | null {
    return this.detail?.ipv6 ?? null
  }

  /** Private mode, as of the last read. */
  get privateMode(): boolean {
    return this.detail?.privateMode === true
  }

  /** Re-read the row. */
  async refresh(options: CallOptions = {}): Promise<SandboxDetail> {
    this.detail = await getDetail(this.ctx, this.id, options.signal)
    return this.detail
  }

  /**
   * Wait until the box is ready (no deadline; abort with the signal). A private box
   * that has not joined a tailnet yet: until it is running with its key.
   */
  async waitReady(options: CallOptions = {}): Promise<SandboxDetail> {
    this.detail = await waitUntilReady(this.ctx, this.id, options.signal)
    return this.detail
  }

  /** Run a command and collect its output. A non-zero exit is a result. */
  exec(cmd: Cmd, options: ExecOptions = {}): Promise<ExecResult> {
    return collect(this.execStream(cmd, options))
  }

  /**
   * Run a command and stream its events. Breaking out of the loop (or aborting)
   * disconnects, which ends the command; use {@link execBackground} for work that
   * must outlive the caller.
   */
  async *execStream(cmd: Cmd, options: ExecOptions = {}): AsyncGenerator<ExecEvent> {
    const response = await this.ctx.boxes.request(this.id, {
      method: 'POST',
      path: '/exec',
      headers: {
        accept: 'text/event-stream',
        ...(previewOperation in options && typeof options[previewOperation] === 'string'
          ? { 'zipbox-operation-id': options[previewOperation] }
          : {})
      },
      body: { json: execBody(cmd, options, false) },
      signal: options.signal
    })
    let commandId: string | null = null
    let cursor = '0-0'
    try {
      for await (const event of readEvents(response, options.signal)) {
        cursor = event.cursor
        if (event.type === 'start') commandId = event.id
        yield event
        if (event.type === 'exit') return
      }
    } catch (error) {
      // A drop after `start` falls through to the replay below.
      if (commandId === null || !(error instanceof ZipboxError) || !error.retryable) throw error
    }
    if (commandId === null) {
      throw new ZipboxError({ code: 'unavailable', message: 'exec stream ended before start' })
    }
    yield* this.commands.events(commandId, {
      since: cursor,
      ...(options.signal === undefined ? {} : { signal: options.signal })
    })
  }

  /** Start a command that keeps running with nobody attached. */
  async execBackground(cmd: Cmd, options: ExecBackgroundOptions = {}): Promise<Command> {
    const response = await this.ctx.boxes.request(this.id, {
      method: 'POST',
      path: '/exec',
      body: { json: execBody(cmd, options, true) },
      signal: options.signal
    })
    const record = await readJson(response, isCommandRecord, 'POST /exec')
    return new Command(this.commands, record.id, record)
  }

  /**
   * Run a snippet with python3, node (as an ES module) or bash: written to a temp
   * file, run through the login shell with `options`, then removed.
   */
  async runCode(
    language: RunCodeLanguage,
    code: string,
    options: ExecOptions = {}
  ): Promise<ExecResult> {
    const { bin, ext } = RUN_CODE_INTERPRETERS[language]
    const path = `/tmp/zipbox-run-${crypto.randomUUID()}.${ext}`
    await this.files.write(path, code, options)
    const quoted = shellQuote(path)
    return this.exec(`${bin} ${quoted}; status=$?; rm -f ${quoted}; exit $status`, options)
  }

  /** The box's system journal (journalctl). A failed journalctl is an error. */
  async logs(options: LogsOptions = {}): Promise<string> {
    const argv = ['journalctl', '-o', 'short-iso', '--no-pager']
    if (options.since !== undefined) argv.push('--since', options.since)
    if (options.lines !== undefined) argv.push('-n', String(options.lines))
    if (options.unit !== undefined) argv.push('-u', options.unit)
    return (await this.run(argv, 'logs', options)).stdout
  }

  /** How to SSH into the box (IPv6, key auth). */
  async sshInfo(options: CallOptions = {}): Promise<SshInfo> {
    const ipv6 = this.detail?.ipv6 ?? (await this.refresh(options)).ipv6
    if (typeof ipv6 !== 'string' || ipv6 === '') {
      throw new ZipboxError({ code: 'box_not_running', message: `box ${this.id} has no address` })
    }
    return { host: ipv6, user: 'root', command: `ssh root@${ipv6}` }
  }

  /** A PNG of the box's desktop. */
  async screenshot(options: CallOptions = {}): Promise<Uint8Array> {
    const { stdout } = await this.run(SCREENSHOT_COMMAND, 'screenshot', options)
    const binary = atob(stdout.trim())
    return Uint8Array.from(binary, (char) => char.charCodeAt(0))
  }

  /**
   * Pause the box (nothing billed while paused) and return its row, paused. See
   * {@link Sandboxes.pause}.
   */
  async pause(options: CallOptions = {}): Promise<SandboxDetail> {
    this.detail = await pauseBox(this.ctx, this.id, options.signal)
    return this.detail
  }

  /**
   * Resume the paused box and return its row, ready. A box still `stopping` is
   * resumed once its Pause lands. See {@link Sandboxes.resume}.
   */
  async resume(options: CallOptions = {}): Promise<SandboxDetail> {
    this.detail = await resumeBox(this.ctx, this.id, options.signal)
    return this.detail
  }

  /** Alias of {@link pause}: the same request and the same result. */
  stop(options: CallOptions = {}): Promise<SandboxDetail> {
    return this.pause(options)
  }

  /** Alias of {@link resume}: the same request and the same result. */
  start(options: CallOptions = {}): Promise<SandboxDetail> {
    return this.resume(options)
  }

  /** Hard-restart the box; files survive. */
  async restart(options: CallOptions = {}): Promise<void> {
    await lifecycle(this.ctx, this.id, 'reset', options.signal)
  }

  /**
   * Cancel the box's state change in flight and return it to where it was:
   * `cleared`, `cancelling` or `none`. Past the point of no return: `conflict`.
   */
  cancelTransition(options: CallOptions = {}): Promise<TransitionCancelOutcome> {
    return cancelTransition(this.ctx, this.id, options.signal)
  }

  /**
   * Fork this box into a new box with its files and a fresh identity, and return
   * the new box. See {@link Sandboxes.fork}.
   */
  async fork(options: ForkSandboxOptions): Promise<Sandbox> {
    const child = await forkBox(this.ctx, this.id, options)
    return new Sandbox(this.ctx, child.id, child)
  }

  /** The fork that is making this box, when it was made by one. */
  forkStatus(options: CallOptions = {}): Promise<SandboxFork> {
    return getFork(this.ctx, this.id, options.signal)
  }

  /** Read the price and consequences before asking the owner. */
  previewResize(target: ResizeTarget, options: CallOptions = {}): Promise<ResizePreview> {
    return previewResize(this.ctx, this.id, target, options.signal)
  }

  /** Submit an explicit confirmation once. Retry only the identical body with the same ID. */
  resize(confirmation: ResizeConfirmation, options: CallOptions = {}): Promise<ResizeResult> {
    return resizeBox(this.ctx, this.id, confirmation, options.signal)
  }

  /**
   * Make the box private (reachable only from devices on your tailnet) or public
   * again. Turning it on needs the box connected to a tailnet
   * (`tailnet_not_connected` otherwise). Every public way in closes: previews,
   * custom names, terminal, IDE, desktop and SSH. Box calls from this SDK then work
   * only from a device on that tailnet.
   */
  setPrivate(enabled: boolean, options: CallOptions = {}): Promise<void> {
    return setPrivate(this.ctx, this.id, enabled, options.signal)
  }

  /** Set or move the box's delete deadline (see {@link Sandboxes.setDeadline}). */
  setDeadline(options: SetDeadlineOptions): Promise<SandboxDeadline> {
    return setDeadline(this.ctx, this.id, options)
  }

  /** Remove the box's delete deadline (see {@link Sandboxes.clearDeadline}). */
  clearDeadline(options: CallOptions = {}): Promise<SandboxDeadline> {
    return clearDeadline(this.ctx, this.id, options.signal)
  }

  /** Delete the box, permanently and at once (see {@link Sandboxes.delete}). */
  delete(options: DeleteSandboxOptions = {}): Promise<void> {
    return deleteBox(this.ctx, this.id, options)
  }

  /**
   * @internal The custom preview apex, without the transport prefix: `box--` on a
   * public box (`box--demo.zbox.sh`), `box.` on a private one (`box.demo.zbox.sh`).
   */
  async host(options: CallOptions = {}): Promise<string> {
    const box = await this.ctx.boxes.resolve(this.id, options.signal)
    return new URL(box.baseUrl).hostname.replace(/^box(?:--|\.)/, '')
  }

  /** @internal Run a command the SDK itself issues; a non-zero exit is an error. */
  async run(cmd: Cmd, what: string, options: CallOptions): Promise<ExecResult> {
    const result = await this.exec(
      cmd,
      options.signal === undefined ? {} : { signal: options.signal }
    )
    if (result.exitCode !== 0) {
      throw new ZipboxError({
        code: 'conflict',
        message: `${what} failed (exit ${result.exitCode ?? 'unknown'}): ${result.stderr.trim() || result.stdout.trim()}`
      })
    }
    return result
  }

  toJSON(): SandboxDetail | { id: string } {
    return this.detail ?? { id: this.id }
  }
}
