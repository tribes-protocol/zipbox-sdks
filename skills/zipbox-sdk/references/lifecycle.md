> Zipbox docs, markdown edition of https://zipbox.ai/docs/lifecycle
> Every page and section: https://zipbox.ai/llms.txt · everything in one file: https://zipbox.ai/llms-full.txt
> API contract: https://zipbox.ai/openapi.json

# Boxes

Create and resize boxes up to 8 vCPUs and 32 GiB of RAM in 2 GiB steps. Learn what each size costs and how to pause, resume, restart, fork or delete a box.

A box is a long-lived machine, not a disposable sandbox. It runs until you pause it. Nothing pauses or stops a box on a clock, and nothing deletes one unless you give it a [delete deadline](#delete-deadline).

| Verb               | Route                                 | What happens                                                                                            |
| ------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `create`           | `POST /sandbox/identity/claim`        | A new box with that name, returned once it is ready                                                     |
| `getOrCreate`      | `GET /sandbox`, then claim            | The box with that name (resumed if paused), created the first time                                      |
| `list` / `get`     | `GET /sandbox`, `GET /sandbox/:id`    | Your boxes, with status and the latest CPU / memory / disk sample                                       |
| `pause`            | `POST /sandbox/:id/pause`             | The box is paused and bills nothing; returned once it reads `paused`                                    |
| `resume`           | `POST /sandbox/:id/resume`            | The paused box runs again with its files and installed software; returned once it is ready              |
| `waitReady`        | `GET /sandbox/:id/wait?until=ready`   | Returns once the box is ready; the server answers when it is                                            |
| `restart`          | `POST /sandbox/:id/reset`             | Hard reboot of a running box; files survive, running processes do not                                   |
| `cancelTransition` | `POST /sandbox/:id/transition/cancel` | Cancel the pause, resume, restart, resize or fork in flight; the box goes back where it was             |
| `fork`             | `POST /sandbox/:id/fork`              | A new box with this box's files and settings, its own name and a fresh identity ([Fork](https://zipbox.ai/docs/fork.md))    |
| `previewResize`    | `POST /sandbox/:id/resize/preview`    | Check the resolved size, running rate and restart behavior                                              |
| `resize`           | `POST /sandbox/:id/resize`            | Confirm the preview and start the change                                                                |
| `delete`           | `DELETE /sandbox/:id`                 | The box is deleted, permanently and at once: no copy is kept                                            |
| `setDeadline`      | `PUT /sandbox/:id/deadline`           | The server deletes the box at that time, with no client connected ([Delete deadline](#delete-deadline)) |
| `clearDeadline`    | `DELETE /sandbox/:id/deadline`        | The box no longer has a delete deadline                                                                 |
| `setPrivate`       | `PUT /sandbox/:id/private`            | Only your tailnet can reach the box ([Tailscale](https://zipbox.ai/docs/tailscale.md))                                      |

`stop` and `start` are aliases of `pause` and `resume` in every SDK, the CLI and the MCP server: the same request and the same result. `POST /sandbox/:id/restore` is the same route as `/resume`.

## Create a box

`create` takes a `name` (the box's permanent subdomain, `<name>.zbox.sh`), an optional `tier` preset or `machineSize`, and an optional `sshPublicKey`. It sends an `Idempotency-Key`, so a retried create never makes two boxes. When the server binds an already-booted machine inside the request, its answer says `ready: true` with the box's `baseUrl`, and `create` returns at once. Otherwise it waits on `GET /sandbox/:id/wait?until=ready`, which the server answers as soon as the box's [`readiness`](https://zipbox.ai/docs/http-api.md#status-phase-and-readiness) is no longer `settling` ([Waiting](https://zipbox.ai/docs/http-api.md#waiting-for-a-box)). That wait is the SDK's, never the box's: the box boots as fast as it can. Where the SDK connects to the box's host address itself (the default: [Connecting without DNS](https://zipbox.ai/docs/http-api.md#connecting-without-dns)), `ready` comes as soon as the host serves the box, without waiting for its DNS record. It has no deadline, and a box that will not come up by itself ends it with an error, not retryable: paused `box_not_running`, a failed start `start_failed`, deleting or gone `conflict`. `getOrCreate`, `waitReady` and `fork` wait the same way. The SDKs ask for the create's answer streamed but never resolve or connect to the address its first line names: that name's DNS record may not exist yet, and an early lookup caches a wrong or negative answer. The box's address is the `baseUrl` in the final answer. A created box answers first on its machine's boot address and its `baseUrl` moves once, to `box--<name>`, a few minutes later; a box call that fails before anything was sent runs this same wait again and retries on the new address, so a client created once keeps working.

#### TypeScript

```ts
const box = await zb.sandboxes.create({ name: 'ci-runner', tier: 'm' })
// mailbox: true  — create the mailbox now
```

#### Python

```python
box = zb.sandboxes.create(name="ci-runner", tier="m")
# mailbox=True  — create the mailbox now
```

#### Go

```go
box, err := c.Sandboxes.Create(ctx, zipbox.CreateOptions{
	Name: "ci-runner",
	Tier: "m",
	// Mailbox: true — create the mailbox now
})
```

#### Rust

```rust
let options = zipbox::CreateOptions {
    name: Some("ci-runner".into()),
    tier: Some("m".into()),
    // mailbox: Some(true) — create the mailbox now
    ..Default::default()
};
let sbx = zb.sandboxes().create(options).await?;
```

#### CLI

```sh
zipbox sandbox create --name ci-runner --size m
# --mailbox  — create the mailbox now
```

#### curl

```sh
curl -X POST https://api.tribes.xyz/sandbox/identity/claim \
  -H "Authorization: Bearer $ZIPBOX_API_KEY" \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"name":"ci-runner","tier":"m"}'
# add "mailbox":true to create the mailbox now
```

The public presets are `xs` (1 vCPU, 2 GiB RAM), `s` (2, 4), `m` (4, 8) and `l` (6, 16). Each starts with 20 GB of disk. For a custom size, send `machineSize` alone, for example `{"vcpus":8,"memMib":32768,"diskGb":20}`. Choose 1–8 vCPUs, 2–32 GiB of RAM in steps of 2 and 20–300 GB of disk in steps of 20. One disk GB represents one GiB.

At 8 vCPUs and 32 GiB of RAM, 730 running hours cost $80 with a 20 GB disk or $85 with a 120 GB disk. This is a custom size. See [pricing](/pricing). Without credit, create, resume and resize return `402 insufficient_credits`.

If no host has room for your custom size, the API returns [503 unavailable](https://zipbox.ai/docs/errors.md#unavailable) with `Retry-After`. Try another size or wait before retrying. On the dashboard, a paused box shows “Waiting for room” during resume. It retries automatically until there is room or you choose Cancel.

A box is created without a mailbox. Its address `<name>@zbox.sh` is reserved with the name; the mailbox is created the first time the box or its owner uses mail (`tribes-email` inside the box, opening the box in the dashboard, or a `/sandbox/:id/email` request). Pass `mailbox: true` to create it at claim time instead, for a box that must receive mail before anything on it has asked. That runs in the background: the create answers without waiting for it.

`imageUrl` (`image_url` in Python and Rust, `ImageURL` in Go, `--image-url` in the CLI) sets the box's card image on the dashboard: a dashboard icon path (`/profile-icon/profile-icon-001.svg` to `-100.svg`) or the URL of an image you uploaded on the dashboard (`https://imagedelivery.net/…`). Any other URL answers `400`. Without it the box has no image and the dashboard shows its harness logo.

A box is also created without wallets, and nothing about a create waits on them. Its EVM and Solana wallet pair is created once, the first time it is used: `tribes-wallet` inside the box, or the dashboard attaching the box's signer. The ZipOS Wallet app is currently disabled; agent/CLI wallets remain available. From then on the box can receive funds. Spending needs the box's signer, which the owner's browser attaches while the dashboard is open and the box is running; until then `tribes-wallet` refuses to sign and says so. A box driven only through the API can therefore hold and receive funds but cannot spend them until its owner opens the dashboard once.

## Reuse a box by name

`getOrCreate(name, options)` is the "keep my environment" pattern: there are no templates or snapshots, because a box _is_ its environment. Install your toolchain once and every later run picks up where the last one left off.

It takes every `create` option except the name (`tier` or `machineSize`, `sshPublicKey`, `mailbox`, `private`, `imageUrl` and the [delete deadline](#delete-deadline)). Options apply only on creation. If the box already exists, check `machineSize` and [preview a resize](#resize) to change it. Use `setDeadline` to change `deleteAt`.

Reusing a name also reuses its mailbox and wallets. A recurring job should claim one name and keep it, not create a box per run: every fresh name reserves an address, and every mailbox and wallet you then use is kept for you. An account holds 250 names; see [Machine limit](https://zipbox.ai/docs/machine-limit.md).

#### TypeScript

```ts
// the options apply only the first time, when the box is created
const box = await zb.sandboxes.getOrCreate('ci-runner', { tier: 'l' })
```

#### Python

```python
# the options apply only the first time, when the box is created
box = zb.sandboxes.get_or_create("ci-runner", tier="l")
```

#### Go

```go
// the options apply only the first time, when the box is created
opts := zipbox.CreateOptions{Tier: "l"}
box, err := c.Sandboxes.GetOrCreate(ctx, "ci-runner", opts)
```

#### Rust

```rust
// the options apply only the first time, when the box is created
let opts = zipbox::CreateOptions {
    tier: Some("l".into()),
    ..Default::default()
};
let sbx = zb.sandboxes().get_or_create_with("ci-runner", opts).await?;
```

#### CLI

```sh
# look the box up by name
zipbox sandbox get ci-runner
# no box yet: create it
zipbox sandbox create --name ci-runner --size l
```

#### curl

```sh
curl -s https://api.tribes.xyz/sandbox \
  -H "Authorization: Bearer $ZIPBOX_API_KEY" \
  | jq '.[] | select(.name == "ci-runner")'
```

If the box with that name is paused, `getOrCreate` resumes it first; either way it returns once the box is ready. A box whose `pause` has not landed yet is resumed as soon as it has, so `getOrCreate` never hands back a box that is on its way down and never creates a second one with the same name. The CLI and curl forms above do not: a paused box stays paused until you `resume` it, and calling it before then raises `box_not_running`.

### Keep a pool for recurring jobs

For work that runs again and again, keep a small pool of named boxes (`worker-1` … `worker-n`, one per run that can happen at the same time). Each run calls `getOrCreate` with a name from the pool and `pause`s the box when it ends, instead of deleting it.

- **Setup runs once.** Packages, browsers, caches and cloned repositories are still on the disk, so the next run starts at the work, not the install.
- **A paused box bills nothing**, and keeps its name, mailbox and wallets.

The first run creates `worker-1`; every later run resumes that same box with everything it installed. In the samples, `setup.sh` is your install script: have it exit at once when `~/.setup-done` exists and create that file when it finishes, so it installs only once.

#### TypeScript

```ts
// first run: creates worker-1; later runs: resume the paused worker-1
const box = await zb.sandboxes.getOrCreate('worker-1', { tier: 'm' })
// installs on the first run, exits at once after that
await box.exec('./setup.sh')
await box.exec('./job.sh')
// pause, not delete: the disk is kept
await zb.sandboxes.pause(box.id)
```

#### Python

```python
# first run: creates worker-1; later runs: resume the paused worker-1
box = zb.sandboxes.get_or_create("worker-1", tier="m")
# installs on the first run, exits at once after that
box.exec("./setup.sh")
box.exec("./job.sh")
# pause, not delete: the disk is kept
zb.sandboxes.pause(box.id)
```

#### Go

```go
// first run: creates worker-1; later runs: resume the paused worker-1
opts := zipbox.CreateOptions{Tier: "m"}
box, err := c.Sandboxes.GetOrCreate(ctx, "worker-1", opts)
if err != nil {
	return err
}
// installs on the first run, exits at once after that
if _, err := box.Exec(ctx, "./setup.sh"); err != nil {
	return err
}
if _, err := box.Exec(ctx, "./job.sh"); err != nil {
	return err
}
// pause, not delete: the disk is kept
_, err = c.Sandboxes.Pause(ctx, box.ID)
return err
```

#### Rust

```rust
// first run: creates worker-1; later runs: resume the paused worker-1
let opts = zipbox::CreateOptions {
    tier: Some("m".into()),
    ..Default::default()
};
let sbx = zb.sandboxes().get_or_create_with("worker-1", opts).await?;
// installs on the first run, exits at once after that
sbx.exec("./setup.sh").await?;
sbx.exec("./job.sh").await?;
// pause, not delete: the disk is kept
zb.sandboxes().pause(sbx.id()).await?;
```

#### CLI

```sh
# first run only: create the box (waits until it is ready)
zipbox sandbox create --name worker-1 --size m
# later runs: resume the paused box (waits for a pause still landing,
# then until the box is ready)
zipbox sandbox resume worker-1
# every run: set up (exits at once after the first) and work
zipbox exec worker-1 -- ./setup.sh
zipbox exec worker-1 -- ./job.sh
# pause, not delete: the disk is kept
zipbox sandbox pause worker-1
```

#### curl

```sh
AUTH="Authorization: Bearer $ZIPBOX_API_KEY"
# first run only: create the box
ID=$(curl -s -X POST https://api.tribes.xyz/sandbox/identity/claim \
  -H "$AUTH" -H "Idempotency-Key: $(uuidgen)" \
  --json '{"name":"worker-1","tier":"m"}' | jq -r .sandboxId)
# later runs: find the paused box by name and resume it
ID=$(curl -s https://api.tribes.xyz/sandbox -H "$AUTH" \
  | jq -r '.[] | select(.name == "worker-1") | .id')
# a box whose last pause is still landing reads "stopping":
# wait until it reads "paused", then resume it
curl -s "https://api.tribes.xyz/sandbox/$ID/wait?until=paused" \
  -H "$AUTH" | jq -r .status
curl -s -X POST https://api.tribes.xyz/sandbox/$ID/resume -H "$AUTH"
# unless that answered "ready": true, wait until it does (repeat
# while "ready" is false); then run setup.sh and job.sh with its
# baseUrl and boxToken (see Run commands)
curl -s "https://api.tribes.xyz/sandbox/$ID/wait?until=ready" \
  -H "$AUTH" | jq .ready
# pause, not delete: the disk is kept
curl -s -X POST https://api.tribes.xyz/sandbox/$ID/pause -H "$AUTH"
```

`pause` returns the box once it reads `status: paused` (`ready: false`). A box whose pause is still landing reads `status: stopping`: the SDKs' `resume` and `getOrCreate` and the CLI's `resume` wait for it and then resume the box, so the next run on that name can begin as soon as the last one has called `pause`. Over plain HTTP, `resume` on a `stopping` box answers `409 conflict`: wait with `GET /sandbox/:id/wait?until=paused`, then resume it. Runs that overlap take different names from the pool.

`resume` also answers `409 conflict` for a box that is running, for example one whose last run ended before its `pause`; go straight to the job.

How fast `resume` is depends on where the box is. A paused box stays on its host for as long as the host has room, and comes back in well under a second, its processes where they were. If the host needed the room, the box was moved to cold storage and `resume` boots it from there: under a minute for a Tiny box, minutes for larger disks. If no host has room, `resume` answers `503 unavailable` with `Retry-After`; send it again after that many seconds. If the room comes from another paused box whose backup is still uploading, the resume is accepted, waits for that backup and starts by itself; you can cancel it. While `resume` is on its way, the SDKs open the connection to the box's address, so the first call after it does not wait for a TCP and TLS handshake. A `create` is a fresh machine in seconds either way, so a pool pays off when your setup takes longer than that.

## Pause, resume, restart

#### TypeScript

```ts
// each returns the box: paused, then ready
await zb.sandboxes.pause(box.id)
await zb.sandboxes.resume(box.id)
await zb.sandboxes.restart(box.id)
```

#### Python

```python
# each returns the box: paused, then ready
zb.sandboxes.pause(box.id)
zb.sandboxes.resume(box.id)
zb.sandboxes.restart(box.id)
```

#### Go

```go
// each returns the box: paused, then ready
_, _ = c.Sandboxes.Pause(ctx, box.ID)
_, _ = c.Sandboxes.Resume(ctx, box.ID)
_ = c.Sandboxes.Restart(ctx, box.ID)
```

#### Rust

```rust
// each returns the box: paused, then ready
zb.sandboxes().pause(sbx.id()).await?;
zb.sandboxes().resume(sbx.id()).await?;
zb.sandboxes().restart(sbx.id()).await?;
```

#### CLI

```sh
# pause the box
zipbox sandbox pause ci-runner
# resume it
zipbox sandbox resume ci-runner
# or restart it in one step
zipbox sandbox restart ci-runner
```

#### curl

```sh
# pause the box
curl -X POST https://api.tribes.xyz/sandbox/$ID/pause \
  -H "Authorization: Bearer $ZIPBOX_API_KEY"
# resume it
curl -X POST https://api.tribes.xyz/sandbox/$ID/resume \
  -H "Authorization: Bearer $ZIPBOX_API_KEY"
# or restart it in one step
curl -X POST https://api.tribes.xyz/sandbox/$ID/reset \
  -H "Authorization: Bearer $ZIPBOX_API_KEY"
```

Over HTTP, `pause` and `resume` answer `200` with the box's final state when its host answered within the request, and `202` with the box in transition otherwise (a cold resume is a boot, so it answers `202`); both carry the same body as `GET /sandbox/:id`. The SDKs return at once on a final answer and otherwise wait on `GET /sandbox/:id/wait` ([Waiting](https://zipbox.ai/docs/http-api.md#waiting-for-a-box)), with no deadline. `restart` returns once it is accepted; on a paused box it raises `conflict` (409): resume it first. A box's `status` is one of `provisioning`, `running`, `stopping`, `paused`, `deleting` and `destroyed`. A paused box reads `status: paused`, `phase: paused`, and bills nothing. Behind the pause its disk is backed up to cold storage; the box keeps reading `paused` throughout, and a `resume` never waits for that backup. A box whose pause is still landing reads `stopping`; `resume` waits that out in the SDKs and the CLI.

## Cancel a change in flight

A pause, resume, restart, resize or fork that has not finished can be cancelled, and the box goes back where it was: a cancelled pause leaves it running (an SDK `pause` waiting on it raises `conflict`), a cancelled resume leaves it paused. Cancel a fork on the new box: before it boots it is discarded and its name stays yours, and a source the fork paused is resumed. The answer says what happened:

| Outcome      | Meaning                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------- |
| `cleared`    | Nothing was running on a machine yet; the change was dropped and the box is already back |
| `cancelling` | A machine is executing it; its abort is on the way and the box comes back on its own     |
| `none`       | The box had no change in flight                                                          |

A change past its point of no return (an upload that has finished, a restart already rebooting) is refused with `409 conflict` and the reason in the error message; the change then completes normally. Cancel is not retried by the SDKs.

#### TypeScript

```ts
// 'cleared' | 'cancelling' | 'none'
const outcome = await zb.sandboxes.cancelTransition(box.id)
```

#### Python

```python
# "cleared" | "cancelling" | "none"
outcome = zb.sandboxes.cancel_transition(box.id)
```

#### Go

```go
// zipbox.TransitionCleared, TransitionCancelling or TransitionNone
outcome, err := c.Sandboxes.CancelTransition(ctx, box.ID)
```

#### Rust

```rust
// TransitionCancelOutcome::Cleared, ::Cancelling or ::None
let outcome = zb.sandboxes().cancel_transition(sbx.id()).await?;
```

#### CLI

```sh
zipbox sandbox cancel ci-runner
```

#### curl

```sh
curl -X POST https://api.tribes.xyz/sandbox/$ID/transition/cancel \
  -H "Authorization: Bearer $ZIPBOX_API_KEY"
# {"outcome":"cleared","reason":null}
```

## Fork a box

A fork is a new box made from a consistent capture of this one's disk: the same files, installed software, repositories and settings, with its own name, keys, mailbox and wallets. RAM and running processes are not copied. A running source pauses for the capture only with `pause_and_resume` and resumes right after; with `require_paused` it answers `409 pause_required`. What is copied, the private-box flow and the errors: [Fork a box](https://zipbox.ai/docs/fork.md).

#### TypeScript

```ts
const child = await zb.sandboxes.fork(box.id, {
  name: 'ci-runner-2',
  sourcePolicy: 'pause_and_resume'
})
```

#### Python

```python
child = zb.sandboxes.fork(
    box.id, name="ci-runner-2", source_policy="pause_and_resume"
)
```

#### Go

```go
child, err := c.Sandboxes.Fork(ctx, box.ID, zipbox.ForkOptions{
	Name:         "ci-runner-2",
	SourcePolicy: zipbox.ForkPauseAndResume,
})
```

#### Rust

```rust
let options = zipbox::ForkOptions::new(
    "ci-runner-2",
    zipbox::ForkSourcePolicy::PauseAndResume,
);
let child = zb.sandboxes().fork(sbx.id(), options).await?;
```

#### CLI

```sh
zipbox fork ci-runner --name ci-runner-2 --pause
```

#### curl

```sh
curl -X POST https://api.tribes.xyz/sandbox/$ID/fork \
  -H "Authorization: Bearer $ZIPBOX_API_KEY" \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"name":"ci-runner-2","sourcePolicy":"pause_and_resume"}'
```

## Resize

CPU and RAM can move in either direction. Disk only grows. Choose a preset to keep your disk, or send all three dimensions to specify the total disk. You can keep a disk above 300 GB and change compute. The first resize of a legacy 30 GB disk grows it to 40 GB. Always show the resolved size.

1. Preview as the owner. Show both sizes, hourly rates and monthly equivalents at 730 running hours, included CPU, extra CPU and disk charges. A no-op keeps the current rate and terms.
2. Stop on a no-op. If `restarts` is true, ask before restarting from disk. Save work first. Running programs stop and files survive. If `starts` is true, ask “Resize and start this box at this rate? It is not running now and bills once it starts.” If `target.endsAllowance` is true, label the current benefit **Grandfathered disk** and ask separately to give it up permanently. Even a CPU-only change can add a charge for retained disk above 20 GB. Offer to keep the current size.
3. Echo the approved [confirmation fields](https://zipbox.ai/docs/http-api.md#preview-and-confirm-a-resize). Keep one UUID per operation. On `pricing_revision_stale`, show the new preview and ask again. Never approve a changed price automatically.

The snippets use your application's `approve` function to show the preview and collect both decisions. It returns a confirmation only after approval. See [runnable examples](https://zipbox.ai/docs/examples.md#resize-a-box) for the prompts and field mapping.

#### TypeScript

```ts
const preview = await box.previewResize({ tier: 'm' })
const confirmation = await approve(preview)
if (confirmation) await box.resize(confirmation)
```

#### Python

```python
preview = box.preview_resize(tier="m")
confirmation = approve(preview)
if confirmation:
    box.resize(confirmation)
```

#### Go

```go
preview, err := box.PreviewResize(ctx, zipbox.ResizeTarget{Tier: "m"})
if err != nil { return err }
if confirmation, ok := approve(preview); ok {
    _, err = box.Resize(ctx, confirmation)
}
return err
```

#### Rust

```rust
let preview = sbx.preview_resize(zipbox::ResizeTarget::Tier("m".into())).await?;
if let Some(confirmation) = approve(&preview) {
    sbx.resize(&confirmation).await?;
}
```

#### CLI

```sh
zipbox sandbox resize ci-runner --size m --preview
zipbox sandbox resize ci-runner --size m
```

#### curl

```sh
curl -X POST https://api.tribes.xyz/sandbox/$ID/resize/preview \
  -H "Authorization: Bearer $ZIPBOX_API_KEY" \
  -H 'Content-Type: application/json' -d '{"tier":"m"}'

# Only after approval, with the fields from this preview
curl -X POST https://api.tribes.xyz/sandbox/$ID/resize \
  -H "Authorization: Bearer $ZIPBOX_API_KEY" \
  -H 'Content-Type: application/json' -d @confirmation.json
```

A `pending` result means the change is in progress. The new rate and terms apply only once the requested size is serving. Resize downtime and paused time are free. A failed resize keeps the old rate and allowance.

While a resize is pending, pause, stop, restart and resume return `409 conflict` with `retryable: true`. Wait for the resize to finish, then retry the same request. Delete interrupts the resize without charging for an unapplied size.

## Delete

#### TypeScript

```ts
await zb.sandboxes.delete(box.id)
```

#### Python

```python
zb.sandboxes.delete(box.id)
```

#### Go

```go
err = c.Sandboxes.Delete(ctx, box.ID)
```

#### Rust

```rust
zb.sandboxes().delete(sbx.id()).await?;
```

#### CLI

```sh
zipbox sandbox delete ci-runner
```

#### curl

```sh
curl -X DELETE https://api.tribes.xyz/sandbox/$ID \
  -H "Authorization: Bearer $ZIPBOX_API_KEY"
```

A delete is permanent and immediate. The box is torn down at once, no backup is taken first, and every stored backup of it is erased. Nothing can be recovered afterwards, by you or by support.

`DELETE` answers `200` with `readiness: gone` once the box's host has torn the box down, or `202` with `readiness: deleting` after about 2 seconds while it still does. The SDKs' `delete` follows a `202` with `GET /sandbox/:id/wait?until=gone` ([Waiting for a box](https://zipbox.ai/docs/http-api.md#waiting-for-a-box)) and returns once the box is gone and its name is free, with no deadline of its own. To return on the `202` instead, pass `wait: false` (TypeScript), `wait=False` (Python), `zipbox.WithoutWait()` (Go) or `delete_with(id, DeleteOptions { wait: false })` (Rust). The box holds its name until it is gone, which takes seconds more on a host finishing a backup of it. A create of the same name in that window answers `conflict` with `retryable: true`, which the SDKs retry after its `retryAfterMs` like any retryable error.

**A box on your tailnet is signed out first**, so it leaves your Tailscale admin with it. A running box signs out, retried until it succeeds, and is then deleted. A paused box that joined a tailnet is booted in a minimal mode that runs none of your services, signs out, and is then deleted; meanwhile its `status` is `deleting`, that boot is never billed, and the dashboard shows its stages (Restoring with a percentage, Starting, Signing out of Tailscale, Deleting). That takes minutes, and `delete` waits for it: pass `wait: false` to return once the delete is accepted. A box that never joined deletes as before ([Tailscale](https://zipbox.ai/docs/tailscale.md#deleting-a-box-signs-it-out)).

## Delete deadline

A box can carry a time at which the server deletes it. No client has to be running: a job runner that sets one at create can crash, and the box is still gone at that time. Give `ttlSeconds` (seconds from when the server accepts the request) or `deleteAt` (an ISO 8601 time with an offset), not both. Either is 60 seconds to 365 days ahead. The delete is permanent, as on `delete`: nothing is kept.

#### TypeScript

```ts
// deleted by the server in an hour, permanently
const job = await zb.sandboxes.create({ name: 'job-42', ttlSeconds: 3600 })
// move it: two hours from now
await job.setDeadline({ deleteAt: new Date(Date.now() + 2 * 3_600_000) })
// remove it
await job.clearDeadline()
```

#### Python

```python
from datetime import datetime, timedelta, timezone

# deleted by the server in an hour, permanently
job = zb.sandboxes.create(name="job-42", ttl_seconds=3600)
# move it: two hours from now
job.set_deadline(delete_at=datetime.now(timezone.utc) + timedelta(hours=2))
# remove it
job.clear_deadline()
```

#### Go

```go
// deleted by the server in an hour, permanently
job, err := c.Sandboxes.Create(ctx, zipbox.CreateOptions{
	Name:       "job-42",
	TTLSeconds: 3600,
})
if err != nil {
	return err
}
// move it: two hours from now
moved := zipbox.DeadlineOptions{DeleteAt: time.Now().Add(2 * time.Hour)}
if _, err := job.SetDeadline(ctx, moved); err != nil {
	return err
}
// remove it
_, err = job.ClearDeadline(ctx)
return err
```

#### Rust

```rust
use std::time::{Duration, SystemTime};

// deleted by the server in an hour, permanently
let options = zipbox::CreateOptions {
    name: Some("job-42".into()),
    ttl_seconds: Some(3600),
    ..Default::default()
};
let job = zb.sandboxes().create(options).await?;
// move it: two hours from now
let later = SystemTime::now() + Duration::from_secs(2 * 3600);
let moved = zipbox::DeadlineOptions {
    delete_at: Some(later),
    ..Default::default()
};
job.set_deadline(moved).await?;
// remove it
job.clear_deadline().await?;
```

#### CLI

```sh
# the CLI shows the deadline; set, move and remove it
# with an SDK or the HTTP API
zipbox sandbox get job-42 --json | jq .deleteAt
```

#### curl

```sh
# deleted by the server in an hour, permanently
curl -X POST https://api.tribes.xyz/sandbox/identity/claim \
  -H "Authorization: Bearer $ZIPBOX_API_KEY" \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"name":"job-42","ttlSeconds":3600}'
# move it: two hours from now
curl -X PUT https://api.tribes.xyz/sandbox/$ID/deadline \
  -H "Authorization: Bearer $ZIPBOX_API_KEY" \
  -H 'Content-Type: application/json' -d '{"ttlSeconds":7200}'
# {"deleteAt":"2026-12-04T14:00:00.000Z"}
# remove it
curl -X DELETE https://api.tribes.xyz/sandbox/$ID/deadline \
  -H "Authorization: Bearer $ZIPBOX_API_KEY"
# {"deleteAt":null}
```

Every box answer carries the deadline as `deleteAt`, null without one, and `create` answers the time a `ttlSeconds` became. `setDeadline` and `clearDeadline` answer the deadline the box now has. The dashboard shows it on the box's card ("Deletes in 2h 59m").

At the deadline the server deletes the box within a minute, whatever its state: running, paused or in the middle of a change. It is the same permanent delete as `DELETE /sandbox/:id`: nothing is kept. A box on your tailnet signs out first. A delete that cannot land at once (a busy host, a full fleet) is asked again until the box is gone. Machine time is never billed after `deleteAt`, however late the delete lands.

Once `deleteAt` has passed, the deadline is final: `setDeadline` and `clearDeadline` answer `409 conflict`, because the box is being deleted. A box that is already deleting answers `409` too, and so does a dedicated (enterprise) machine, which cannot carry a deadline.

The deadline applies only to a box that the create makes. `getOrCreate`, and a create that returns a box you already have (`created: false`), leave that box's deadline as it is. A fork does not inherit its source's deadline: call `setDeadline` on the new box. A retried create with the same `Idempotency-Key` returns the first box with the deadline the first attempt set.

A deleted box keeps its name, by deadline as by hand, and an account holds 250 names. For many short-lived boxes, reuse a few names instead of one per job ([Machine limit](https://zipbox.ai/docs/machine-limit.md)).

## Credits and cost

A running box bills at its stored hourly rate. Paused time and time after the delete deadline are free. Pricing is identical to the dashboard - code is just another way to press the same buttons. Read your balance with `zb.account.balance()` (`GET /billing/summary`).
