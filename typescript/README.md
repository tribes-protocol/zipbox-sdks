# @zipbox/sdk

TypeScript client for [Zipbox](https://zipbox.ai): create a box, run commands, move
files, open a terminal, publish a port. Nothing on a box stops on a clock.

```sh
npm install @zipbox/sdk
export ZIPBOX_API_KEY=zb_…   # zipbox.ai → Settings → API keys
```

## Quickstart

```ts
import { Zipbox } from '@zipbox/sdk'

const zb = new Zipbox()
const box = await zb.sandboxes.getOrCreate('demo', { tier: 's' })
const { stdout, exitCode } = await box.exec('uname -a && node --version')
console.log(exitCode, stdout)
```

Node 20+ (`fetch`, and `WebSocket` on Node 22+; on Node 20 with `directConnect` off pass
`WebSocket` from the `ws` package for PTYs). On Node it depends on `undici`, loaded only there. API keys are for servers and CLIs: the control plane refuses a key
sent from a browser page.

## Client

```ts
new Zipbox({
  apiKey, // default: ZIPBOX_API_KEY
  baseUrl, // default: ZIPBOX_API_URL, else https://api.tribes.xyz
  maxRetries, // retries of one read or create (default 3); followed streams and PTYs never give up
  retryBaseDelayMs, // first retry delay (default 500); doubles up to retryMaxDelayMs (30000)
  pollIntervalMs, // first readiness check in create (default 1000); grows 1.25× per check to pollMaxIntervalMs (10000), with jitter
  ptyBaseDelayMs, // first PTY reconnect delay (default 500); doubles up to ptyMaxDelayMs (30000)
  directConnect, // dial a box at its host address, not by name (default true)
  fetch, // custom fetch (turns directConnect off)
  WebSocket // WebSocket constructor for PTYs (turns directConnect off)
})
```

`directConnect` connects to a box at the host address the API names (`directIpv4`), with
the TLS server name, the certificate check and `Host` still the box's host, so a new or
resumed box answers as soon as its host serves it, without waiting for its DNS record
([zipbox.ai/docs/http-api#connecting-without-dns](https://zipbox.ai/docs/http-api#connecting-without-dns)). It applies on Node only, with neither `fetch` nor `WebSocket` passed and no
`HTTPS_PROXY`/`ALL_PROXY` set; elsewhere boxes are reached by name. Set it `false` on a
network that cannot reach IPv4 addresses.

Bundling for Node (Lambda, tsup, ncc, webpack): a bundler does not follow the SDK's `undici`
import. Mark `undici` external and ship it in `node_modules` to keep direct dial; where it
cannot be loaded the SDK reaches boxes by name, as with `directConnect: false`. Passing
`WebSocket` (as Node 20 needs with `directConnect` off) turns direct dial off for HTTP too.

Every method takes an optional `{ signal }` (`AbortSignal`). No method sets a deadline
of its own.

## Boxes

```ts
const box = await zb.sandboxes.create({ name: 'ci-runner', tier: 's' }) // returns once ready
// the options apply only when the box is created; an existing box comes back as it is
const same = await zb.sandboxes.getOrCreate('ci-runner', { tier: 's' })
const ready = await zb.sandboxes.waitReady(id)
const rows = await zb.sandboxes.list()
const one = await zb.sandboxes.get(id)
const paused = await zb.sandboxes.pause(id) // returns the box paused; nothing billed while paused
const resumed = await zb.sandboxes.resume(id) // returns the box ready, files and software as they were
// stop(id) and start(id) are aliases of pause(id) and resume(id): the same request, the same result
await zb.sandboxes.restart(id) // files survive
await zb.sandboxes.cancelTransition(id) // 'cleared' | 'cancelling' | 'none'; conflict past the point of no return
await zb.sandboxes.delete(id) // permanent: nothing can be recovered. Returns once the box is gone ({ wait: false } to skip)
const handle = zb.sandbox(id) // no network call
```

`create`, `get`, `getOrCreate`, `waitReady`, `pause` and `resume` return a `Sandbox`: the
row (`box.info`, `box.status`, `box.name`, `box.baseUrl`, …) plus everything below. On a
`Sandbox`, `box.pause()` and `box.resume()` (aliases `box.stop()`, `box.start()`) return
the updated row. A status is `provisioning`, `running`, `stopping` (a Pause landing),
`paused`, `deleting` or `destroyed`.

`pause`, `resume` and `create` return as soon as the server answers with the final state,
which it does when the host acts within its response budget (a warm create, a pause, a
resume of a box still on its host). Otherwise the call waits on `GET /sandbox/:id/wait`,
which the server answers when the box gets there, with no deadline of its own; an older
API without `/wait` is polled with backoff instead. A pause that is cancelled before it
lands raises `conflict`.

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
See the [interactive examples](https://zipbox.ai/docs/examples#resize-a-box) and
[confirmation fields](https://zipbox.ai/docs/http-api#preview-and-confirm-a-resize).

## Delete deadline

```ts
// deleted by the server in an hour, even if this process is long gone
const job = await zb.sandboxes.create({ name: 'job-42', ttlSeconds: 3600 })
job.info?.deleteAt // '2026-12-04T13:00:00.000Z'
await job.setDeadline({ deleteAt: new Date(Date.now() + 2 * 3600_000) }) // move it
await zb.sandboxes.setDeadline(id, { ttlSeconds: 600 }) // → { deleteAt }
await job.clearDeadline() // → { deleteAt: null }
```

At the deadline the server deletes the box, whatever its state, within a minute, and
nothing is billed after it. That delete is the same as `delete`: permanent, with nothing
kept to recover. Give `deleteAt` (a `Date`, sent as its `toISOString()`, or an
ISO 8601 string, sent as it is) or `ttlSeconds` (from when the server accepts the request),
not both, 60 s to 365 days ahead. `getOrCreate` arms a deadline only on a box it creates.
Once the deadline has passed it can no longer be moved or removed (`conflict`). Every row
carries `deleteAt`, null without a deadline.

## Fork a box

```ts
// a new box with the source's files, software and settings, its own name and identity
const child = await zb.sandboxes.fork(id, {
  name: 'ci-runner-2',
  sourcePolicy: 'pause_and_resume', // a running source pauses for the capture, then resumes
  private: true, // optional: a fork starts public unless you ask for a private one
  tailscaleAuthKey // optional: sealed here to the new box once it runs, never in the fork request
})
const accepted = await box.fork({
  name: 'ci-runner-3',
  sourcePolicy: 'require_paused',
  wait: false
})
accepted.info?.fork // { operationId, phase: 'queued', … }: the new box is still provisioning
await zb.sandboxes.getFork(accepted.id) // or accepted.forkStatus(): phase, sourceRecovery, error
await zb.sandboxes.cancelTransition(accepted.id) // cancel the fork; the name stays yours
```

`fork` returns the new box's `Sandbox` once it is ready (`wait: false`: at once, still
`provisioning`). `require_paused` refuses a running source with `pause_required`. A
source holding machine-scoped keys raises `requires_interactive` for an API key: fork it
from the dashboard. The new box starts public, whatever the source's privacy, unless
`private: true`. A new box its fork removed (a cancel or a failure) raises its fork's
error code (`copy_failed`, `start_failed`, …), or `conflict` when the fork was cancelled. A `signal`
stops only the local wait; the fork keeps running. RAM and running processes are not
copied. See [zipbox.ai/docs/fork](https://zipbox.ai/docs/fork).

An account holds 250 machine names, and a deleted box keeps its name: reuse a fixed pool of
names with `getOrCreate` instead of a fresh name per job. A new name past the limit raises
`machine_limit_reached` ([zipbox.ai/docs/machine-limit](https://zipbox.ai/docs/machine-limit)).

## Commands

```ts
const r = await box.exec('npm test', { cwd: 'app', env: { CI: '1' } })
r.exitCode // a non-zero exit is a result, never an exception

for await (const event of box.execStream(['make', 'build'])) {
  if (event.type === 'stdout') process.stdout.write(event.data)
}

const server = await box.execBackground('npm run dev', { cwd: 'app' })
for await (const event of server.events()) {
  /* follows output, resumes after a drop */
}
await server.signal('TERM')

await box.runCode('python', 'print(2 + 2)', { cwd: 'app' })
```

`execStream` ends the command if you stop iterating; `execBackground` keeps running
with nobody attached and survives the box agent restarting. `box.commands.list()`,
`get(id)`, `events(id, { since })`, `stdin(id, data)`, `closeStdin(id)`, `signal(id, sig)`
work on any command by id, and `box.commands.handle(id)` returns its `Command`. `events`
follows the command to its exit and re-attaches after a drop.

## Files

Relative paths resolve against `/root/workspace`.

```ts
await box.files.write('notes/todo.md', '# todo\n')
const text = await box.files.readText('notes/todo.md')
const entries = await box.files.list('.')
await box.files.mkdir('out')
await box.files.move('notes/todo.md', 'out/todo.md')
await box.files.copy('out/todo.md', 'out/todo.bak')
await box.files.delete('out')
await box.files.upload('./local.tar.gz', '/tmp/local.tar.gz')
await box.files.download('/tmp/report.pdf', './report.pdf')
```

## Terminal

```ts
const pty = await box.pty.create({ cols: 120, rows: 32 })
pty.onData((data) => process.stdout.write(data))
pty.write('htop\n')
pty.resize(160, 40)
pty.takeover() // take the session from another client holding it
pty.detach() // leaves the shell running; come back with box.pty.attach(pty.sessionId)
await pty.close() // kills the shell
```

A dropped socket reconnects by itself (exponential backoff, capped at 30 s, no attempt
limit) and replays the screen.

## Previews, logs, SSH, screenshots

```ts
const { url } = await box.preview.create(3000) // https://p3000--<name>.zbox.sh; a private box: https://p3000.<name>.zbox.sh, tailnet-only
await box.preview.remove('p3000')
const logs = await box.logs({ since: '10 min ago', lines: 100, unit: 'caddy' })
const { command } = await box.sshInfo() // ssh root@<ipv6>
const png = await box.screenshot()
```

## Tailscale and private boxes

```ts
await box.tailscale.connect(authKey) // a one-off, pre-approved Tailscale auth key
await box.tailscale.status() // { state, tailnet, ipv4, ipv6, dnsName, keyExpiry, pending, peers } | null
await box.setPrivate(true) // only devices on your tailnet can reach it
await box.setPrivate(false)
await box.tailscale.disconnect()

const secret = await zb.sandboxes.create({ name: 'build', private: true }) // never public
await secret.tailscale.connect(authKey)
```

`connect` seals the key on this machine to the box's own key (P-256 ECDH, HKDF-SHA256,
AES-256-GCM). Zipbox relays it once and can never read it. It resolves once the sealed
key is accepted; `status().state` becomes `connected` when the box joins (`pending`
dropping without that means the key never arrived: connect again with a new key).

A private box answers only on your tailnet. `create({ private: true })` returns once the
box is running with its key, because it is not `ready` until it joins. From a device off
the tailnet, every box call (exec, files, PTY, previews) fails fast with
`box_private_unreachable`; lifecycle calls (start, stop, `setPrivate`, `tailscale.*`)
always work.

## Account

```ts
await zb.account.balance()
await zb.account.usage()
```

## Errors

Every failure is a `ZipboxError` with `code` (`invalid_request`, `unauthorized`,
`forbidden`, `not_found`, `insufficient_credits`, `conflict`, `rate_limited`,
`box_not_running`, `unavailable`, `machine_limit_reached`, `box_key_changed`, `tailnet_not_connected`,
`tailscale_unavailable_egress_lockdown`, `tailscale_requires_update`, `box_private_unreachable`,
`name_taken`, `source_unsupported`, `source_busy`, `pause_required`, `requires_interactive`,
`idempotency_mismatch`, `source_gone`, `identity_reused`, `copy_failed`, `start_failed`,
`pricing_revision_stale`, `machine_size_unplaceable`), `status`,
`requestId`, `retryable`, `retryAfterMs` and `docsUrl`.

Every wait (`create`, `getOrCreate`, `waitReady`, `resume`, `fork`) reads the box's `readiness`
from `GET /sandbox/:id/wait`: it asks again while the box is `settling`, with no deadline (a
retryable failed read waits on a backoff ladder), returns on `ready` or, for a private box,
`awaits_tailnet`, and raises on the rest, never retryable: paused `box_not_running`, a failed
start `start_failed`, deleting or gone `conflict`. Rows carry `phase` and `allowedActions`; a detail also carries `readiness`.
Reads, `create` and `fork` are retried when the error's `retryable` is true. Any other call raises the
error: wait, then call it again.

A created box's `baseUrl` changes once, to `box--<name>`, a few minutes after create, and
the SDK follows it. A box call that fails before anything was sent (connect, DNS, TLS
handshake) waits one step of a backoff ladder (`retryBaseDelayMs` doubling to
`retryMaxDelayMs`, jitter), re-reads the box with the same wait `create` uses and retries
on the address that returned, with no attempt ceiling; the ladder starts over only when
the box answers. A box that reads paused, failed or deleted ends the call with that wait's
error. A PTY whose dial fails does the same before it redials. A request that was sent is
never repeated this way.

```ts
try {
  await zb.sandboxes.resume(id)
} catch (error) {
  if (error instanceof ZipboxError && error.code === 'insufficient_credits') {
    console.error(error.message, error.docsUrl)
  }
}
```

Docs: [zipbox.ai/docs/sdk-ts](https://zipbox.ai/docs/sdk-ts) · For agents:
[zipbox.ai/llms.txt](https://zipbox.ai/llms.txt) · License: Apache-2.0
