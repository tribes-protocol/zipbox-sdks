> Zipbox docs, markdown edition of https://zipbox.ai/docs/sdk-ts
> Every page and section: https://zipbox.ai/llms.txt · everything in one file: https://zipbox.ai/llms-full.txt
> API contract: https://zipbox.ai/openapi.json

# TypeScript SDK

The @zipbox/sdk package - install, quickstart, every method, streaming with AsyncIterable, PTY reconnect and AbortSignal.

`@zipbox/sdk` is a thin client over the [REST API](https://zipbox.ai/docs/http-api.md) and the [Box API](https://zipbox.ai/docs/box-api.md). It uses `fetch` and `WebSocket` (and on Node, `undici`, to connect to a box's host address: `directConnect` below), runs on Node 20+, Bun and Deno, and ships its own `.d.ts` types and JSDoc on every method. API keys are for servers: never ship one to a browser page (the control plane refuses requests that carry an `Origin` header). On Node 20 with `directConnect` off, pass a `WebSocket` constructor (e.g. from the `ws` package) to use PTYs; Node 22+ has one built in, and with `directConnect` on the SDK opens them itself.

## Install

```sh
npm install @zipbox/sdk
```

## Quickstart

Create a box, run a command, write and read a file, open a preview, pause the box.

```ts
import { Zipbox } from '@zipbox/sdk'

const zb = new Zipbox() // or new Zipbox({ apiKey: 'zb_...' })
const box = await zb.sandboxes.getOrCreate('ts-quickstart', { tier: 's' })

const { exitCode, stdout } = await box.exec('node --version')
console.log(exitCode, stdout)

await box.files.write('hello.txt', 'hi from TypeScript\n')
console.log(await box.files.readText('hello.txt'))

await box.execBackground('python3 -m http.server 8000 --bind 127.0.0.1')
const { url } = await box.preview.create(8000)
console.log(url)

await zb.sandboxes.pause(box.id)
```

## Client

```ts
const zb = new Zipbox({
  apiKey: process.env.ZIPBOX_API_KEY, // default: ZIPBOX_API_KEY
  baseUrl: 'https://api.tribes.xyz', // default: ZIPBOX_API_URL, then this
  maxRetries: 3, // retries of rate_limited / unavailable on safe requests
  retryBaseDelayMs: 500, // doubles per attempt, with jitter
  retryMaxDelayMs: 30_000, // cap on that retry delay
  pollIntervalMs: 1000, // first readiness check; grows 1.25x, with jitter
  pollMaxIntervalMs: 10_000, // cap on the readiness checks
  ptyBaseDelayMs: 500, // first PTY reconnect delay
  ptyMaxDelayMs: 30_000, // cap on the PTY reconnect delay
  directConnect: true // dial a box at its host address (Node, no proxy)
  // also: fetch, WebSocket (either turns directConnect off)
})
```

`directConnect` (default `true`) connects to a box at the host address the API names (`directIpv4`) instead of resolving its name, with the TLS server name, the certificate check and `Host` still the box's host, so a new or resumed box answers as soon as its host serves it, without waiting for its DNS record ([Connecting without DNS](https://zipbox.ai/docs/http-api.md#connecting-without-dns)). It applies on Node only, when you pass neither `fetch` nor `WebSocket` and no `HTTPS_PROXY`/`ALL_PROXY` is set; elsewhere (Bun, Deno, a Worker, behind a proxy) the SDK reaches boxes by name, as with `false`. It brings in `undici`, loaded on Node only. A bundler does not follow that import: to keep direct dial in a bundled Node app (Lambda, tsup, ncc), mark `undici` external and ship it in `node_modules`; where it cannot be loaded the SDK reaches boxes by name. Set `false` on a network that cannot reach IPv4 addresses.

No request has a timeout unless you pass an `AbortSignal`.

## Boxes

| Method                                                                                                                          | Returns                                                                        | Route                                                  |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `zb.sandboxes.create({ name?, tier?, machineSize?, sshPublicKey?, mailbox?, private?, imageUrl?, deleteAt?, ttlSeconds? })`     | `Sandbox` (ready; with `private`, running)                                     | claim, then `GET /sandbox/:id/wait` unless ready       |
| `zb.sandboxes.getOrCreate(name, { tier?, machineSize?, sshPublicKey?, mailbox?, private?, imageUrl?, deleteAt?, ttlSeconds? })` | `Sandbox`                                                                      | `GET /sandbox`, then create                            |
| `zb.sandboxes.waitReady(id)`                                                                                                    | `Sandbox` (ready; private and not joined: running)                             | `GET /sandbox/:id/wait?until=ready`                    |
| `zb.sandboxes.list()`                                                                                                           | `SandboxInfo[]`                                                                | `GET /sandbox`                                         |
| `zb.sandboxes.get(id)`                                                                                                          | `Sandbox`                                                                      | `GET /sandbox/:id`                                     |
| `zb.sandboxes.pause(id)`                                                                                                        | `Sandbox`, paused                                                              | `POST /sandbox/:id/pause`, then `/wait` unless paused  |
| `zb.sandboxes.resume(id)`                                                                                                       | `Sandbox`, ready                                                               | `POST /sandbox/:id/resume`, then `/wait` unless ready  |
| `zb.sandboxes.stop(id)` / `start(id)`                                                                                           | aliases of `pause` / `resume`: the same request and result                     |                                                        |
| `zb.sandboxes.restart(id)`                                                                                                      | `void`                                                                         | `POST /sandbox/:id/reset`                              |
| `zb.sandboxes.cancelTransition(id)`                                                                                             | `'cleared' \| 'cancelling' \| 'none'` (`conflict` past the point of no return) | `POST /sandbox/:id/transition/cancel`                  |
| `zb.sandboxes.fork(id, { name, sourcePolicy, private?, tailscaleAuthKey?, wait? })`                                             | `Sandbox`: the new box (ready; private: running; `wait: false`: as accepted)   | `POST /sandbox/:id/fork`, then the new box until ready |
| `zb.sandboxes.getFork(id)`                                                                                                      | `SandboxFork` of the new box `id`                                              | `GET /sandbox/:id/fork`                                |
| `zb.sandboxes.previewResize(id, target)`                                                                                        | `ResizePreview`                                                                | `POST /sandbox/:id/resize/preview`                     |
| `zb.sandboxes.resize(id, confirmation)`                                                                                         | `ResizeResult`                                                                 | `POST /sandbox/:id/resize`                             |
| `zb.sandboxes.delete(id, { wait? })`                                                                                            | `void`                                                                         | `DELETE /sandbox/:id`                                  |
| `zb.sandboxes.setDeadline(id, { deleteAt? \| ttlSeconds? })`                                                                    | `SandboxDeadline`: `{ deleteAt }`                                              | `PUT /sandbox/:id/deadline`                            |
| `zb.sandboxes.clearDeadline(id)`                                                                                                | `SandboxDeadline`, both `null`                                                 | `DELETE /sandbox/:id/deadline`                         |
| `zb.sandbox(id)`                                                                                                                | `Sandbox` handle, no network call                                              |                                                        |

Every wait (`create`, `getOrCreate`, `waitReady`, `resume`, `fork`) waits on `GET /sandbox/:id/wait?until=ready`, which the server answers as soon as the box's [`readiness`](https://zipbox.ai/docs/http-api.md#status-phase-and-readiness) is no longer `settling`, so it returns the moment the box is up; a held answer that is still `settling` is asked again at once, with no deadline, and a read that fails with a retryable error waits on the poll ladder. An API older than `/wait` is polled on `GET /sandbox/:id` instead. `pause` waits the same way with `until=paused`, and only when the server did not answer with the paused box already; a box that reads running again (its pause was cancelled) raises `conflict`. The wait returns on `ready`, or on `awaits_tailnet` for a private box, and raises on the rest, never retryable: paused `box_not_running`, a failed start `start_failed`, deleting or gone `conflict`. A box call on a private box that has not joined a tailnet raises `tailnet_not_connected`. Every row carries `phase` and `allowedActions`; a detail also carries `readiness`. Against a control plane that does not send `readiness` yet, the SDK reads `ready` and `status` as before.

`zb.sandboxes.delete(id)` returns once the box is gone and its name is free for a new `create` ([Delete](https://zipbox.ai/docs/lifecycle.md#delete)): at once when the server answers that, else it waits on `GET /sandbox/:id/wait?until=gone` for the box's host to tear the box down, the way `pause` waits for `paused`, with no deadline. `delete(id, { wait: false })` returns as soon as the delete is accepted: a box on a tailnet is signed out first, which takes minutes. A box that reads running or paused again in that wait (the delete did not take effect) raises `conflict`. A `create` of the name while a delete is still landing (one sent without the wait, or by another process) answers `conflict` with `retryable: true`, which `create` sends again after its `retryAfterMs`, with the same `Idempotency-Key`, as often as `maxRetries` allows (default 3). A name another account holds, or a box of yours that is not being deleted, raises `conflict`, not retryable.

A created box's `baseUrl` changes once, to `box--<name>`, a few minutes after create, and the SDK follows it. A box call that fails before anything was sent (connect, DNS, TLS handshake) waits one step of its backoff ladder (500 ms doubling to 30 s, jitter), re-reads the box with the same wait `create` uses, and retries on the address that read returned, with no attempt ceiling; the ladder starts over only when the box answers. A box that reads paused, failed or deleted ends the call with that wait's error (`box_not_running`, `start_failed`, `conflict`). A PTY whose dial fails re-reads the box the same way before it redials. A request that was sent is never repeated this way.

`getOrCreate` takes every `create` option except `name` and applies them only when it creates the box. A box that already has the name is returned as it is, even when it differs (another tier, not private): that is not an error and nothing is resized.

```ts
const box = await zb.sandboxes.getOrCreate('ci-runner', {
  tier: 'l',
  mailbox: true
})
```

A `Sandbox` has `id`, the getters `name`, `status`, `tier`, `ready`, `baseUrl` and `ipv6`, `info` (the last `SandboxDetail` read, with every documented row field such as `cpuPct`), `refresh()`, `waitReady()`, `pause()` / `resume()` (each returns the new `SandboxDetail`; `stop()` / `start()` are aliases) / `restart()` / `cancelTransition()` / `previewResize(target)` / `resize(confirmation)` / `delete()`, `setDeadline({ … })` / `clearDeadline()`, `fork({ name, sourcePolicy, … })` / `forkStatus()`, and the methods below. Its box token and address are fetched on first use, cached for the life of the client, re-fetched once on a `401`, and re-read on a box call nothing was sent for (above).

### Fork

`fork` makes a new box from a consistent capture of the source's disk: its files, software and settings, with a new name and identity ([Fork a box](https://zipbox.ai/docs/fork.md)). `sourcePolicy` is required: `'require_paused'` refuses a running source with `pause_required`, `'pause_and_resume'` pauses it for the capture and resumes it right after. One `Idempotency-Key` per call is reused on every retry. `tailscaleAuthKey` stays on your machine: it is sealed to the new box once that box runs, never part of the fork request, and needs `wait` (default `true`). A new box its fork removed (a cancel or a failure) raises its fork's error code, or `conflict` when the fork was cancelled. A `signal` stops only the wait; cancel the fork with `cancelTransition(child.id)`.

```ts
const child = await box.fork({
  name: 'ci-runner-2',
  sourcePolicy: 'pause_and_resume'
})
```

### Delete deadline

At a box's deadline the server deletes it, within a minute and with no client connected, and nothing is billed after it ([Delete deadline](https://zipbox.ai/docs/lifecycle.md#delete-deadline)). Give `deleteAt` (a `Date`, sent as its `toISOString()`, or an ISO 8601 string, sent as it is) or `ttlSeconds` (from when the server accepts the request), not both, 60 seconds to 365 days ahead; the SDK sends what you give it and the server answers `invalid_request` for both. The delete is permanent: nothing is kept. `getOrCreate` arms a deadline only on a box it creates. Once the deadline has passed, `setDeadline` and `clearDeadline` throw `conflict`, never retried. Every row carries `deleteAt` (an ISO string), `null` without a deadline.

```ts
const job = await zb.sandboxes.create({ name: 'job-42', ttlSeconds: 3600 })
// '2026-12-04T13:00:00.000Z'
console.log(job.info?.deleteAt)
// move it, then remove it
await job.setDeadline({ deleteAt: new Date(Date.now() + 2 * 3_600_000) })
await job.clearDeadline()
```

## Choose a size and preview a resize

Use a preset or exact dimensions on creation. Choose 1–8 vCPUs, 2–32 GiB of RAM in 2 GiB steps and 20–300 GB of disk in 20 GB steps.
The helper takes RAM in GiB and converts it to MiB. For a preset with a specific disk, use `presetSize('m', 80)`.
A preset alone starts with 20 GB and keeps the current disk on resize.

```ts
import { machineSize } from '@zipbox/sdk'

const size = machineSize({ vcpus: 3, memGiB: 4, diskGiB: 80 })
const box = await zb.sandboxes.create({ machineSize: size })
const preview = await box.previewResize({ tier: 'm' })
```

To preview explicit dimensions, pass `{ machineSize: size }` as the target.
CPU and RAM can move in either direction. Disk only grows. Show both sizes, rates
and the cost breakdown from the preview. Stop on a no-op. If `restarts`
is true, ask before restarting. Files stay and running programs stop. If `starts`
is true, the box is not running, so ask “Resize and start
this box at this rate? It is not running now and bills once it starts.” Ask separately
before permanently giving up grandfathered free disk. Even a CPU-only change can
end that benefit. Call `box.resize(confirmation)` with a `ResizeConfirmation`
only after approval. Copy the resolved size, revision, price version and full
monthly cents. Set `confirmRestart` to `restarts`.
Keep one UUID per operation and reuse it for identical retries.
On `pricing_revision_stale`, show the fresh preview and ask again. For
`machine_size_unplaceable`, choose another size.
See the [interactive examples](https://zipbox.ai/docs/examples.md#resize-a-box) and
[confirmation fields](https://zipbox.ai/docs/http-api.md#preview-and-confirm-a-resize).

## Tailscale and private mode

| Method                           | Returns                   | Route                                                  |
| -------------------------------- | ------------------------- | ------------------------------------------------------ |
| `box.tailscale.status()`         | `TailscaleStatus \| null` | `GET /sandbox/:id/tailscale`                           |
| `box.tailscale.connect(authKey)` | `void`                    | `GET /sandbox/:id`, seal, `PUT /sandbox/:id/tailscale` |
| `box.tailscale.disconnect()`     | `void`                    | `DELETE /sandbox/:id/tailscale`                        |
| `box.setPrivate(enabled)`        | `void`                    | `PUT /sandbox/:id/private`                             |

`connect` reads the box's `agentPublicKey` fresh, seals the auth key with WebCrypto on your machine, and sends only the envelope; on `box_key_changed` it re-reads the key and re-seals once. `TailscaleStatus` is `{ state, tailnet, ipv4, ipv6, dnsName, keyExpiry, pending, peers }`, where `peers` is your other devices (`{ name, dnsName, os, online, ipv4, connection }`). `info.tailscaleSupported` is `false` when the box's ZipOS predates Tailscale; `connect` then throws `tailscale_requires_update`. With `private: true`, `create` returns once the box is running with its key, because a private box is not `ready` until it joins your tailnet. On a private box, box calls from off your tailnet throw `box_private_unreachable`. See [Tailscale and private boxes](https://zipbox.ai/docs/tailscale.md).

```ts
const box = await zb.sandboxes.create({ name: 'build', private: true })
await box.tailscale.connect(process.env.TS_AUTHKEY!)
// 'joining', then 'connected'
console.log((await box.tailscale.status())?.state)
```

## Commands

| Method                                                                  | Returns                                                                                |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `box.exec(cmd, { cwd?, env?, user?, timeoutMs?, signal? })`             | `{ id, exitCode, stdout, stderr }`                                                     |
| `box.execStream(cmd, opts?)`                                            | `AsyncIterable<ExecEvent>`                                                             |
| `box.execBackground(cmd, { stdin?, ... })`                              | `Command` (`id`, `get()`, `events()`, `wait()`, `stdin()`, `closeStdin()`, `signal()`) |
| `box.runCode(language, code, { cwd?, env?, user?, timeoutMs? })`        | same as `exec`; `language` is `python`, `node` (ES module) or `bash`                   |
| `box.commands.handle(id)`                                               | `Command` handle, no network call                                                      |
| `box.commands.get(id)`                                                  | `CommandRecord`                                                                        |
| `box.commands.list()`                                                   | `CommandRecord[]`                                                                      |
| `box.commands.events(id, { since? })`                                   | `AsyncIterable<ExecEvent>` to the exit; re-attaches after a drop                       |
| `box.commands.stdin(id, data)` / `box.commands.closeStdin(id)`          | `void`                                                                                 |
| `box.commands.signal(id, 'TERM' \| 'KILL' \| 'INT' \| 'HUP' \| 'QUIT')` | `void`                                                                                 |

`cmd` is a string (run with `bash -lc`) or an argv array (no shell). A stream that drops after the command started re-attaches from its last cursor by itself, with capped backoff and no attempt limit. An `ExecEvent` is `{ type: 'start' | 'stdout' | 'stderr' | 'gap' | 'exit', cursor, ... }`.

```ts
for await (const event of box.execStream('npm run build')) {
  if (event.type === 'stdout') process.stdout.write(event.data)
  if (event.type === 'exit') console.log('exit', event.exitCode)
}
```

Re-attach later from the last cursor you saw:

```ts
for await (const event of box.commands.events(cmdId, { since: lastCursor })) {
  lastCursor = event.cursor
}
```

## Files

| Method                                              | Returns       |
| --------------------------------------------------- | ------------- |
| `box.files.read(path)`                              | `Uint8Array`  |
| `box.files.readText(path)`                          | `string`      |
| `box.files.write(path, data: string \| Uint8Array)` | `void`        |
| `box.files.list(path)`                              | `FileEntry[]` |
| `box.files.stat(path)`                              | `FileEntry`   |
| `box.files.mkdir(path)`                             | `void`        |
| `box.files.move(from, to)`                          | `void`        |
| `box.files.copy(from, to)`                          | `void`        |
| `box.files.delete(path)`                            | `void`        |
| `box.files.upload(localPath, remotePath)`           | `void` (Node) |
| `box.files.download(remotePath, localPath)`         | `void` (Node) |

Relative paths resolve under `/root/workspace`.

## PTY

```ts
const pty = await box.pty.create({ cols: 120, rows: 40 })
pty.onData((data) => process.stdout.write(data))
pty.write('ls -la\r')
pty.resize(160, 48)
// later, from anywhere:
const again = await box.pty.attach(pty.sessionId)
await again.close()
```

| Method                                                      | Does                                                  |
| ----------------------------------------------------------- | ----------------------------------------------------- |
| `box.pty.create({ cols?, rows?, clientLabel? })`            | Open a new shell session; no size = the box's default |
| `box.pty.attach(sessionId, { cols?, rows?, clientLabel? })` | Re-attach a session; the screen replays               |
| `pty.takeover()`                                            | Take the session over from another client             |
| `pty.write(data)`                                           | Send input                                            |
| `pty.resize(cols, rows)`                                    | Resize                                                |
| `pty.onData(fn)` / `pty.onExit(fn)`                         | Output and exit                                       |
| `pty.onEnd(fn)`                                             | The PTY stopped for good, with a reason               |
| `pty.detach()`                                              | Disconnect; the session keeps running                 |
| `pty.close()`                                               | Kill the session                                      |

A dropped socket reconnects by itself with exponential backoff (`ptyBaseDelayMs`, capped at `ptyMaxDelayMs`, jitter) and no attempt limit; the backoff resets when a frame arrives.

## Previews, logs, SSH, account

| Method                                 | Returns                                  |
| -------------------------------------- | ---------------------------------------- |
| `box.preview.create(port, { label? })` | `{ url, label }`                         |
| `box.preview.remove(label)`            | `void`; a label or the full host         |
| `box.logs({ since?, lines?, unit? })`  | `string` (journal entries)               |
| `box.sshInfo()`                        | `{ host, user, command }`                |
| `box.screenshot()`                     | `Uint8Array` PNG of the desktop          |
| `zb.account.balance()`                 | `/billing/summary` as an object          |
| `zb.account.usage()`                   | `/billing/usage` as an object            |
| `zb.account.whoami()`                  | `{ userId, username, imageUrl, apiKey }` |

## Errors

Every failure throws a `ZipboxError` with `code`, `status`, `message`, `requestId`, `retryable`, `retryAfterMs` and `docsUrl`. A non-zero exit code is a result, not an error.

```ts
import { ZipboxError } from '@zipbox/sdk'

try {
  await zb.sandboxes.resume(id)
} catch (error) {
  if (error instanceof ZipboxError && error.code === 'insufficient_credits') {
    console.log('Top up first:', error.docsUrl)
  } else throw error
}
```

Codes are listed on [Errors and limits](https://zipbox.ai/docs/errors.md).

## Cancellation

Every method takes an optional `{ signal }` (`AbortSignal`). Aborting `exec` disconnects the stream, which stops a foreground command; use `execBackground` for work that must outlive your process.

```ts
const controller = new AbortController()
setTimeout(() => controller.abort(), 60_000)
await box.exec('npm test', { signal: controller.signal })
```
