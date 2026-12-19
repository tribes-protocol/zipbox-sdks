# Zipbox SDKs

Drive [Zipbox](https://zipbox.ai) boxes from code: create a box, run commands, move
files, open a terminal, publish a port, pause it when you are done. Nothing on a box
stops on a clock.

| Language   | Package                                | Path            | Docs                                                           |
| ---------- | -------------------------------------- | --------------- | -------------------------------------------------------------- |
| TypeScript | `@zipbox/sdk` (npm)                    | `typescript/`   | [zipbox.ai/docs/sdk-ts](https://zipbox.ai/docs/sdk-ts)         |
| Python     | `zipbox` (PyPI)                        | `python/`       | [zipbox.ai/docs/sdk-python](https://zipbox.ai/docs/sdk-python) |
| Go         | `github.com/tribes-protocol/zipbox-go` | `go/`           | [zipbox.ai/docs/sdk-go](https://zipbox.ai/docs/sdk-go)         |
| Rust       | `zipbox` (crates.io)                   | `rust/`         | [zipbox.ai/docs/sdk-rust](https://zipbox.ai/docs/sdk-rust)     |
| CLI        | `zipbox` (Homebrew, curl, PowerShell)  | `go/cmd/zipbox` | [zipbox.ai/docs/cli](https://zipbox.ai/docs/cli)               |

Every SDK is a thin, hand-written client over one contract
(`packages/public-api-contract/openapi.json`, served at
[zipbox.ai/openapi.json](https://zipbox.ai/openapi.json)) and passes the same
[conformance suite](conformance/README.md).

## Authentication

Create an API key at zipbox.ai → Settings → API keys and export it:

```sh
export ZIPBOX_API_KEY=zb_…
```

The SDKs read `ZIPBOX_API_KEY` (and optionally `ZIPBOX_API_URL`) when no key is passed.
Box tokens — the per-box credential a box accepts — are fetched and cached by the
client; you never handle them. Nor do you handle a box's address: a created box answers
first on its machine's boot address and moves once, to `box--<name>`, a few minutes
later, and the client follows it.

## Size and resize

Create with a compute preset (`xs`, `s`, `m`, `l`) or explicit vCPUs, memory and disk.
Choose 1–8 vCPUs, 2–32 GiB of RAM in 2 GiB steps and 20–300 GB of disk in 20 GB steps.
A preset starts with 20 GB and keeps the disk on resize. CPU and RAM can go up or down.
Disk only grows. The [resize examples](https://zipbox.ai/docs/examples#resize-a-box)
show how to display the server preview, get consent to restart a running box, or to
start one that is not running and bills once it starts, and separately confirm
permanent loss of grandfathered free disk. Save the exact confirmation and its request
ID for retries. If the preview changes, ask again.

## Surface

The same operations with the same parameters, defaults and semantics in every language,
in that language's idiom (`.cursor/rules/sdk-feature-and-param-parity.mdc`). A change to
one SDK's surface lands in all four, the docs and the conformance fixtures together.

| Operation                   | TypeScript                                                                               | Python                                                                                   | Go                                                                                                              | Rust                                                                                                      |
| --------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Client                      | `new Zipbox({ apiKey, baseUrl, maxRetries, … })`                                         | `Zipbox(api_key=, base_url=, max_retries=, …)` / `AsyncZipbox`                           | `zipbox.New(apiKey, opts...)`                                                                                   | `Zipbox::builder()…build()`                                                                               |
| Create (waits until ready)  | `zb.sandboxes.create({ name })`                                                          | `zb.sandboxes.create(name=)`                                                             | `c.Sandboxes.Create(ctx, opts)`                                                                                 | `zb.sandboxes().create(opts)`                                                                             |
| Get or create by name       | `zb.sandboxes.getOrCreate(name, { tier })`                                               | `zb.sandboxes.get_or_create(name, tier=)`                                                | `c.Sandboxes.GetOrCreate(ctx, name, zipbox.CreateOptions{Tier})`                                                | `zb.sandboxes().get_or_create_with(name, opts)`                                                           |
| Wait until ready            | `zb.sandboxes.waitReady(id)`                                                             | `zb.sandboxes.wait_ready(id)`                                                            | `c.Sandboxes.WaitReady(ctx, id)`                                                                                | `zb.sandboxes().wait_ready(id)`                                                                           |
| List / get                  | `list()` / `get(id)`                                                                     | `list()` / `get(id)`                                                                     | `List(ctx)` / `Get(ctx, id)`                                                                                    | `list()` / `get(id)`                                                                                      |
| Pause / resume / restart    | `pause(id)` / `resume(id)` (aliases `stop` / `start`) …                                  | `pause(id)` / `resume(id)` (aliases `stop` / `start`) …                                  | `Pause(ctx, id)` / `Resume(ctx, id)` (aliases `Stop` / `Start`) …                                               | `pause(id)` / `resume(id)` (aliases `stop` / `start`) …                                                   |
| Cancel a change in flight   | `cancelTransition(id)`                                                                   | `cancel_transition(id)`                                                                  | `CancelTransition(ctx, id)`                                                                                     | `cancel_transition(id)`                                                                                   |
| Fork a box (new identity)   | `fork(id, { name, sourcePolicy, private, tailscaleAuthKey, wait })` / `getFork(id)`      | `fork(id, name=, source_policy=, private=, tailscale_auth_key=, wait=)` / `get_fork(id)` | `Fork(ctx, id, zipbox.ForkOptions{Name, SourcePolicy, Private, TailscaleAuthKey, NoWait})` / `GetFork(ctx, id)` | `fork(id, ForkOptions { private: Some(true), ..ForkOptions::new(name, source_policy) })` / `get_fork(id)` |
| Delete (permanent, at once) | `delete(id)`                                                                             | `delete(id)`                                                                             | `Delete(ctx, id)`                                                                                               | `delete(id)`                                                                                              |
| Preview a resize            | `previewResize(id, target)`                                                              | `preview_resize(id, tier=)` or `machine_size=`                                           | `PreviewResize(ctx, id, target)`                                                                                | `preview_resize(id, target)`                                                                              |
| Confirm a resize            | `resize(id, confirmation)`                                                               | `resize(id, confirmation)`                                                               | `Resize(ctx, id, confirmation)`                                                                                 | `resize(id, &confirmation)`                                                                               |
| Delete deadline             | `setDeadline(id, { deleteAt, ttlSeconds })` / `clearDeadline(id)`                        | `set_deadline(id, delete_at=, ttl_seconds=)` / `clear_deadline(id)`                      | `SetDeadline(ctx, id, zipbox.DeadlineOptions{DeleteAt, TTLSeconds})` / `ClearDeadline(ctx, id)`                 | `set_deadline(id, DeadlineOptions { delete_at, ttl_seconds })` / `clear_deadline(id)`                     |
| Run a command               | `box.exec(cmd)`                                                                          | `box.exec(cmd)`                                                                          | `box.Exec(ctx, cmd)`                                                                                            | `box.exec(cmd)`                                                                                           |
| Stream a command            | `box.execStream(cmd)` (AsyncIterable)                                                    | `box.exec_stream(cmd)` (iterator)                                                        | `box.ExecStream(ctx, cmd)`                                                                                      | `box.exec_stream(cmd)` (`Stream`)                                                                         |
| Background command          | `box.execBackground(cmd)`                                                                | `box.exec_background(cmd)`                                                               | `box.ExecBackground(ctx, cmd)`                                                                                  | `box.exec_background(cmd)`                                                                                |
| Run code                    | `box.runCode(lang, code, { cwd })`                                                       | `box.run_code(lang, code, cwd=)`                                                         | `box.RunCode(ctx, lang, code, opts...)`                                                                         | `box.run_code_with(lang, code, opts)`                                                                     |
| Command handle              | `box.commands.handle/get/events/stdin/closeStdin/signal`                                 | `box.commands.handle/get/events/stdin/close_stdin/signal`                                | `box.Command(id)`, `box.Commands.Get/Events/Stdin/CloseStdin/Signal`                                            | `box.commands().command/get/events/stdin/close_stdin/signal`                                              |
| Files                       | `box.files.read/write/list/stat/mkdir/move/copy/delete/upload/download`                  | same, snake_case                                                                         | `box.Files.Read/Write/…/Copy/…`                                                                                 | `box.files().read/write/…/copy/…`                                                                         |
| PTY                         | `box.pty.create({ cols, rows })` / `attach(id)` → `write`, `resize`, `takeover`, `close` | same                                                                                     | `box.Pty.Create(ctx, opts)` …                                                                                   | `box.pty().create(opts)` …                                                                                |
| Preview a port              | `box.preview.create(port)` / `remove(label)`                                             | same                                                                                     | `box.Preview.Create(ctx, port, label)`                                                                          | `box.preview().create(port, label)`                                                                       |
| Logs                        | `box.logs({ since, lines, unit })`                                                       | `box.logs(since=, lines=, unit=)`                                                        | `box.Logs(ctx, zipbox.LogOptions{Since, Lines, Unit})`                                                          | `box.logs(LogOptions { since, lines, unit })`                                                             |
| SSH line                    | `box.sshInfo()`                                                                          | `box.ssh_info()`                                                                         | `box.SSHInfo(ctx)`                                                                                              | `box.ssh_info()`                                                                                          |
| Account                     | `zb.account.balance()` / `usage()`                                                       | same                                                                                     | `c.Account.Balance(ctx)` …                                                                                      | `zb.account().balance()` …                                                                                |
| Tailscale                   | `box.tailscale.status()` / `connect(authKey)` / `disconnect()`                           | `box.tailscale.status()` / `connect(auth_key)` / `disconnect()`                          | `box.Tailscale.Status(ctx)` / `Connect(ctx, authKey)` / `Disconnect(ctx)`                                       | `box.tailscale().status()` / `connect(auth_key)` / `disconnect()`                                         |
| Private mode                | `box.setPrivate(enabled)`                                                                | `box.set_private(enabled)`                                                               | `box.SetPrivate(ctx, enabled)`                                                                                  | `box.set_private(enabled)`                                                                                |

`box` is the handle returned by `create`, `get`, `getOrCreate` or `zb.sandbox(id)`. `create`
also takes `private` (a box that is never public); it then returns once the box is running,
because a private box is not ready until it joins a tailnet. `getOrCreate` takes every
`create` option except the name and applies them only when it creates the box: a box that
already has the name is returned as it is (a different tier is not an error and is not
resized). An account holds 250 machine names and a deleted box keeps its name, so reuse a
fixed pool of names with get-or-create rather than a fresh name per job; a new name past the
limit raises `machine_limit_reached` ([zipbox.ai/docs/machine-limit](https://zipbox.ai/docs/machine-limit)).
`delete` returns once the box is gone and its name is free: a delete the server answers `202`
(its host is still tearing the box down) is followed with `GET /sandbox/:id/wait?until=gone`,
with no deadline. Opt out with `wait: false` (TypeScript), `wait=False` (Python),
`WithoutWait()` (Go) or `delete_with(id, DeleteOptions { wait: false })` (Rust): a box on a
tailnet is signed out first, which takes minutes. A `create` of a name whose delete is still
landing gets a `conflict` with `retryable: true`, which `create` sends again after its
`retryAfterMs`.

`create` (and `getOrCreate`, when it creates) also takes a delete deadline: `deleteAt` or
`ttlSeconds`, not both, at least 60 s and at most 365 days ahead. At that time the server
deletes the box, within a minute, with no client connected, and bills nothing after it. A
native date is sent as ISO 8601 in UTC with milliseconds, as JavaScript's `toISOString`
writes it; an ISO 8601 string (TypeScript, Python) is sent as it is; `ttlSeconds` counts from
when the server accepts the request, and no SDK does clock arithmetic of its own.
`setDeadline` sets or moves a deadline and `clearDeadline` removes it; both return
`{ deleteAt }`, and once the deadline has passed both raise `conflict`. Every box row carries
`deleteAt`, null without a deadline.

A delete, by `delete` or by a deadline, is permanent and immediate: the box and every stored
backup of it are gone, and nothing can be recovered. Every SDK dropped the 30-day copy's
options with it (2026-12-09): `delete` takes no archive choice, and `create`, `getOrCreate`
and `setDeadline` take no `archiveOnDelete`, which the server now answers with `400`.

`pause` returns the box once it reads `paused` and `resume` once it is ready: at once when the
server answers with that final state (`200`), else after a wait. Every wait (`create`,
`getOrCreate`, `waitReady`, `resume`, `fork`, and `pause` for `paused`) is
`GET /sandbox/:id/wait?until=ready|paused`, which the server answers when the box gets there; a
held answer that is still `settling` is asked again at once, with no deadline (a retryable
failed read waits on the poll backoff; an API older than `/wait` is polled on
`GET /sandbox/:id`). A wait for `ready` returns on `ready` or, for a private box, `awaits_tailnet`, and raises on
the rest, never retryable: paused `box_not_running`, a failed start `start_failed`, deleting
or gone `conflict`. Rows carry `phase` and `allowedActions`; a detail also carries `readiness`.
Reads, `create` and `fork` are retried when the error's `retryable` is true. Any other call raises
the error: wait, then send it again. The one exception is a box call that never reached the box (a
refused connection, DNS, a failed TLS handshake): every SDK waits one rung of its backoff (500 ms doubling to 30 s, with jitter), re-reads the box with the
same wait, and retries on the address that read returns, with no attempt limit; the wait's
verdict on a paused, failed or deleted box ends it. See [zipbox.ai/docs/http-api#status-phase-and-readiness](https://zipbox.ai/docs/http-api#status-phase-and-readiness).

Every SDK connects to a box at the host address the API names (`directIpv4`) instead of
resolving its name, with the TLS server name, the certificate check and `Host` still the box's
host (`directConnect`, Python and Rust `direct_connect`, Go `WithDirectConnect`; default on).
It sends `Zipbox-Connect: direct` to the control plane, which then answers `ready` as soon as
the box's host serves it, without waiting for its public DNS record. It applies only where the
SDK owns the connection and no proxy applies (not with a TypeScript `fetch` or `WebSocket`, a Go
transport that is not an `*http.Transport` or a Python or Rust `http_client` passed in, not in
Bun, Deno or a Worker, not in a Node bundle that left `undici` out); there boxes are reached by
name, as before. See
[zipbox.ai/docs/http-api#connecting-without-dns](https://zipbox.ai/docs/http-api#connecting-without-dns).

`tailscale.connect` seals the auth key on the caller's machine to the box's own
`agentPublicKey` (P-256 ECDH → HKDF-SHA256 → AES-256-GCM, the same envelope the dashboard
seals) and sends only the ciphertext, so Zipbox never holds the key. Every SDK reproduces the
fixed-key vector in `conformance/vectors/box_envelope.json` byte for byte.

## Errors

Every failure is one error type carrying `code` (`invalid_request`, `unauthorized`,
`forbidden`, `not_found`, `insufficient_credits`, `conflict`, `rate_limited`,
`box_not_running`, `unavailable`, `machine_limit_reached`, `box_key_changed`, `tailnet_not_connected`,
`tailscale_unavailable_egress_lockdown`, `tailscale_requires_update`, `box_private_unreachable`,
`name_taken`, `source_unsupported`, `source_busy`, `pause_required`, `requires_interactive`,
`idempotency_mismatch`, `pricing_revision_stale`, `machine_size_unplaceable`, and a failed
fork's `source_gone`, `identity_reused`, `copy_failed`, `start_failed`), `status`, `message`,
`requestId`, `retryable`, `retryAfterMs` and `docsUrl`
(`https://zipbox.ai/docs/errors#<code>`). A `pricing_revision_stale` also carries `preview`,
the fresh quote to show before asking again. A command that exits non-zero is a result, never
an error.

## Layout

- `conformance/` — fixtures every SDK runs against a mock server.
- `examples/` — runnable projects (framework integrations, CI, agents driving boxes).
- `claude-plugin/` — the Zipbox plugin for Claude Code: the hosted MCP server
  (`.mcp.json`), a mod with the `/zipbox` pane and commands (`hooks/`, tested by
  `claude plugin test`), and the `zipbox-sdk` skill. Install it with
  `claude plugin marketplace add tribes-protocol/zipbox-sdks`, then
  `claude plugin install zipbox@zipbox-sdks`; see
  [zipbox.ai/docs/integrations](https://zipbox.ai/docs/integrations).
- `.claude-plugin/marketplace.json` — the marketplace that lists that plugin. The mirror
  export copies `harnesses/setup/skills/zipbox-sdk/` (with its generated `references/`)
  to `skills/zipbox-sdk/` for `npx skills add`, and into `claude-plugin/skills/zipbox-sdk/`
  for the plugin.

This tree is the only place the SDKs are edited. Releases export it to the public
mirror `tribes-protocol/zipbox-sdks` (Apache-2.0), which the package registries and Go
module resolution point at.

## Release notes

### 0.7.1 (2026-12-18)

The CLI now accepts 1–8 vCPUs and 2–32 GiB of RAM in 2 GiB steps for
create and resize. Use `--vcpus 8 --mem 32 --disk 20` for the largest
compute size. The four public presets are unchanged. All four SDKs already
accept these dimensions. Their size guides and shared price tests now cover them.

### 0.7.0 (2026-12-18)

**Breaking.** A box has a size (vCPUs, memory and disk) instead of a tier, and a resize shows
its price before it changes anything. The server no longer has `POST /sandbox/:id/tier`, so
`setTier` and `zipbox sandbox tier` in 0.6.0 and older fail with `not_found`: upgrade to
resize a box.

Removed, and what to use instead:

- `setTier` (Python and Rust `set_tier`, Go `SetTier`), on the client and on a box. Call
  `previewResize` (`preview_resize`, `PreviewResize`), show the owner the price, then call
  `resize` (`Resize`) with a `ResizeConfirmation` copied from that preview and a new UUID as
  the request ID. `resize` is never retried for you once it is sent. Keep the confirmation:
  sending the same one again returns the same result.
- `pendingTier` on a box row (Python and Rust `pending_tier`, Go `PendingTier`). Read
  `pendingResize` (`pending_resize`, `PendingResize`).
- `xxl` and `enterprise` from the types a `tier` to create with can have (TypeScript
  `MachinePreset`, Python `Tier`). Neither could be created with a key.
- CLI `sandbox tier`: use `zipbox sandbox resize <box> --size m`. CLI `sandbox create --tier`:
  use `--size`, or `--vcpus`, `--mem` and `--disk` together.

Changed:

- A preset now starts with a 20 GB disk. `s`, `m` and `l` used to come with 80, 160 and
  320 GB. Ask for more, up to 300 GB, with an exact size: `machineSize` (Python and Rust `machine_size`, Go
  `MachineSize`) on `create` and `getOrCreate`. Helpers build one from GiB: `machineSize` and
  `presetSize` (TypeScript), `machine_size` and `preset_size` (Python), `NewMachineSize` and
  `PresetSize` (Go), `MachineSize::new` and `MachineSize::preset` (Rust).
- A resize can raise or lower CPU and memory. Disk can only grow. It restarts a running box.
  On a box that is not running (paused, still starting or stopping), `starts` is true: the
  resize starts the box and it bills at the new rate. Ask the owner before either one. Giving
  up grandfathered free disk needs a separate yes (`acknowledgeAllowance`).
- `resume` during a resize raises a retryable `conflict` at once instead of waiting.
- Rust: `SandboxInfo.machine_size` is an `Option<MachineSize>` (was a JSON value), `ErrorCode`
  has two new variants, and `CreateOptions`, `SandboxInfo` and `Error` have new fields. Update
  an exhaustive `match` and any struct literal without `..Default::default()`.
- CLI `sandbox get` prints `preset` where it printed `tier`, plus the size, rate and pricing
  terms. With `--json` the field is still `tier`.

New:

- Box rows carry `pricingRevision`, `pricingTerms` and `usdPerHour`, and in Python
  `machine_size`, which the other SDKs already had.
- Error codes `pricing_revision_stale` (the box or its price changed since the preview: show
  the fresh quote in the error's `preview` and ask again) and `machine_size_unplaceable`
  (choose a smaller size). Neither is retried.
- A resize example for each language in `examples/` (Rust: `rust/examples/resize.rs`). The
  Claude Code plugin (0.2.4) carries the updated SDK skill.

### 0.6.0 (2026-12-14)

A preview on a public box is a platform name, `https://<label>--<name>.zbox.sh` (was
`https://<label>.<name>.zbox.sh`), and is ready in seconds: its host already holds the
certificate for the whole domain, so none is ordered. `preview.create` runs
`tribes-caddy add … --no-wait --preview` and returns the URL the box answers with.

- A private box is unchanged: `https://<label>.<name>.zbox.sh` with its own certificate, on
  your tailnet only.
- A box running an older ZipOS keeps the old form until it restarts; the SDKs return
  whichever URL the box serves.
- `preview.remove` takes a label or a full host (any name with a dot), so a URL host from
  `create` works on both forms. No method signatures change.
- The Claude Code plugin's `/zipbox preview` (plugin 0.2.3) prints the same URL.

### 0.5.0 (2026-12-11)

`delete` returns once the box is gone and its name is free. The API now answers a delete on
its host's teardown: `200` with `readiness: gone`, or `202` with `readiness: deleting` when
that takes more than about 2 s. Every SDK follows a `202` with
`GET /sandbox/:id/wait?until=gone`, the way `pause` waits for `paused` (no deadline; a
retryable read waits on the poll backoff; a `404` from the wait means gone), so a `create` of
the same name right after `delete` goes through. A box that reads running or paused again in
that wait raises `conflict`.

- New option to return as soon as the delete is accepted: `wait: false` (TypeScript),
  `wait=False` (Python), `WithoutWait()` (Go), `delete_with(id, DeleteOptions { wait: false })`
  (Rust). Use it for a box on a tailnet, which is signed out first and takes minutes.
- A `create` of a name that a box of yours still holds while it is being deleted answers
  `conflict` with `retryable: true` and `retryAfterMs`, which `create` retries like any
  retryable error.
- Go: `Sandboxes.Delete` and `Box.Delete` take trailing `...DeleteOption`; existing calls
  compile unchanged. Rust: `delete_with` is new; `delete` keeps its signature.

### 0.4.1 (2026-12-10)

The CLI no longer has `zipbox mcp init cursor`: Cursor became Grok Build, and its MCP setup is
not a target any more. `zipbox mcp init` keeps every other client; an MCP client registered
earlier through Cursor's `cursor://` sign-in stays connected. No SDK API changes.

### 0.4.0 (2026-12-10)

A new or resumed box answers as soon as its host serves it. Every SDK connects to a box at the
host address the API names (`directIpv4`), with the TLS server name, the certificate check and
`Host` still the box's own host, and sends `Zipbox-Connect: direct`, so the API answers `ready`
without waiting for the box's public DNS record, which used to hold a create or a resume onto
another host for seconds to minutes:

- New option `directConnect` (TypeScript), `direct_connect` (Python, Rust builder),
  `WithDirectConnect` (Go), on by default. It applies only where the SDK owns the connection
  and no `HTTPS_PROXY`/`ALL_PROXY` is set: TypeScript on Node with no `fetch` or `WebSocket`
  passed, Go with a nil or `*http.Transport` transport, Python and Rust without `http_client`.
  Python also counts a macOS or Windows system proxy. Otherwise boxes are reached by name, as
  in 0.3.0. Turn it off on a network that cannot reach IPv4 addresses.
- A detail carries `directIpv4` (Python and Rust `direct_ipv4`, Go `DirectIPv4`).
- The TypeScript SDK depends on `undici` 6.29.2, loaded on Node only; with `directConnect`
  on, a PTY on Node 20 needs no `WebSocket` passed. A bundler does not follow that import: mark
  `undici` external and ship it in `node_modules` to keep direct dial in a bundled app. Where
  it cannot be loaded the SDK sends no header and reaches boxes by name, as 0.3.0 did.
- TypeScript `pty.onEnd` also tells a listener added after the PTY ended, and a PTY whose
  socket cannot be made ends with `error` instead of retrying.
- An older API ignores the header and names no address: the SDK then resolves the name.

### 0.3.0 (2026-12-09)

Breaking. A delete, by `delete` or by a deadline, is now permanent and immediate: the box
and every stored backup of it are gone, and nothing can be recovered. The 30-day
recoverable copy and every option that chose it are removed:

- `delete` takes no archive choice. Removed: TypeScript `DeleteSandboxOptions.archive`
  (`delete` takes `CallOptions`), Python `delete(archive=)`, Go `DeleteOptions` (`Delete(ctx, id)`),
  Rust `DeleteOptions` and `delete_with`. The SDKs no longer send `archiveBeforeDestroy`.
- `create`, `getOrCreate` and `setDeadline` take no `archiveOnDelete` (Python and Rust
  `archive_on_delete`, Go `ArchiveOnDelete`); the server answers it with `400`.
- Box rows and `SandboxDeadline` no longer carry `archiveOnDelete`.
