> Zipbox docs, markdown edition of https://zipbox.ai/docs/sdk-rust
> Every page and section: https://zipbox.ai/llms.txt · everything in one file: https://zipbox.ai/llms-full.txt
> API contract: https://zipbox.ai/openapi.json

# Rust SDK

The zipbox crate - async Tokio client, every method, Stream output, PTY and thiserror errors.

The `zipbox` crate is an async client over the [REST API](https://zipbox.ai/docs/http-api.md) and the [Box API](https://zipbox.ai/docs/box-api.md), built on Tokio, `reqwest` and `tokio-tungstenite`. Streams implement `futures::Stream`; every failure is one `thiserror` struct, `zipbox::Error`, carrying an `ErrorCode`.

## Install

```sh
cargo add zipbox
cargo add tokio --features full
```

## Quickstart

Create a box, run a command, write and read a file, open a preview, pause the box. (`box` is a Rust keyword, so the examples call the handle `sbx`.)

```rust
use zipbox::Zipbox;

#[tokio::main]
async fn main() -> Result<(), zipbox::Error> {
    let zb = Zipbox::from_env()?; // or Zipbox::new("zb_...")
    let opts = zipbox::CreateOptions {
        tier: Some("s".into()),
        ..Default::default()
    };
    let sbx = zb.sandboxes().get_or_create_with("rust-quickstart", opts).await?;

    let res = sbx.exec("uname -a").await?;
    println!("{:?} {}", res.exit_code, res.stdout); // exit_code: Option<i32>

    sbx.files().write("hello.txt", "hi from Rust\n").await?;
    println!("{}", sbx.files().read_text("hello.txt").await?);

    sbx.exec_background("python3 -m http.server 8000 --bind 127.0.0.1").await?;
    println!("{}", sbx.preview().create(8000, None).await?.url);

    zb.sandboxes().pause(sbx.id()).await?;
    Ok(())
}
```

## Client

`Zipbox::new(api_key)` or `Zipbox::from_env()` (reads `ZIPBOX_API_KEY` and, optionally, `ZIPBOX_API_URL`; default control plane `https://api.tribes.xyz`). `Zipbox::builder()` sets `api_key`, `base_url`, `max_retries` (default 3), `retry_base_delay` / `retry_max_delay` (500 ms / 30 s), `poll_interval` / `poll_max_interval` (the readiness checks in `create`; 1 s growing by 1.25× to 10 s, with jitter), `pty_base_delay` / `pty_max_delay` (PTY reconnects; 500 ms / 30 s), `direct_connect` (default `true`) and `http_client`, then `.build()?`. No request has a timeout unless you wrap it in one.

`direct_connect(true)` connects to a box at the host address the API names (`direct_ipv4`) instead of resolving its name, with the TLS server name, the certificate check and `Host` still the box's host, so a new or resumed box answers as soon as its host serves it, without waiting for its DNS record ([Connecting without DNS](https://zipbox.ai/docs/http-api.md#connecting-without-dns)). It applies to the client's own HTTP client (not one passed to `http_client`) while no `HTTPS_PROXY`/`ALL_PROXY` is set; otherwise boxes are reached by name, as with `false`. Pass `direct_connect(false)` on a network that cannot reach IPv4 addresses.

## Boxes

| Method                                                                                                                                   | Returns                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `zb.sandboxes().create(CreateOptions { name, tier, machine_size, ssh_public_key, mailbox, private, image_url, delete_at, ttl_seconds })` | `Sandbox`, ready (with `private`, running)                                                            |
| `zb.sandboxes().get_or_create(name)` / `get_or_create_with(name, CreateOptions)`                                                         | `Sandbox`                                                                                             |
| `zb.sandboxes().list()`                                                                                                                  | `Vec<SandboxInfo>`                                                                                    |
| `zb.sandboxes().get(id)`                                                                                                                 | `Sandbox`                                                                                             |
| `zb.sandboxes().pause(id)`                                                                                                               | `Sandbox`, paused                                                                                     |
| `zb.sandboxes().resume(id)`                                                                                                              | `Sandbox`, ready                                                                                      |
| `zb.sandboxes().stop(id)` / `start`                                                                                                      | aliases of `pause` / `resume`: the same request and result                                            |
| `zb.sandboxes().restart(id)`                                                                                                             | `()`                                                                                                  |
| `zb.sandboxes().cancel_transition(id)`                                                                                                   | `TransitionCancelOutcome` (`Cleared` / `Cancelling` / `None`; `Conflict` past the point of no return) |
| `zb.sandboxes().fork(id, ForkOptions::new(name, source_policy))` (`private`, `tailscale_auth_key`)                                       | `Sandbox`: the new box, ready (private: running; `wait: false`: as accepted)                          |
| `zb.sandboxes().get_fork(id)`                                                                                                            | `SandboxFork` of the new box `id`                                                                     |
| `zb.sandboxes().preview_resize(id, target)`                                                                                              | `ResizePreview`                                                                                       |
| `zb.sandboxes().resize(id, &confirmation)`                                                                                               | `ResizeResult`                                                                                        |
| `zb.sandboxes().delete(id)`, `delete_with(id, DeleteOptions)`                                                                            | `()`                                                                                                  |
| `zb.sandboxes().set_deadline(id, DeadlineOptions { delete_at, ttl_seconds })`                                                            | `SandboxDeadline { delete_at }`                                                                       |
| `zb.sandboxes().clear_deadline(id)`                                                                                                      | `SandboxDeadline`, both `None`                                                                        |
| `zb.sandboxes().wait_ready(id)`                                                                                                          | `Sandbox`, ready (private, not joined: running)                                                       |
| `zb.sandbox(id)`                                                                                                                         | `Sandbox` handle, no network call                                                                     |

Every wait (`create`, `get_or_create`, `wait_ready`, `resume`, `fork`) waits on `GET /sandbox/:id/wait?until=ready`, which the server answers as soon as the box's [`readiness`](https://zipbox.ai/docs/http-api.md#status-phase-and-readiness) is no longer `settling`, so it returns the moment the box is up; a held answer that is still `settling` is asked again at once, with no deadline, and a read that fails with a retryable error waits on the poll ladder. An API older than `/wait` is polled on `GET /sandbox/:id` instead. `pause` waits the same way with `until=paused`, and only when the server did not answer with the paused box already; a box that reads running again (its pause was cancelled) raises `conflict`. The wait returns on `ready`, or on `awaits_tailnet` for a private box, and raises on the rest, never retryable: paused `box_not_running`, a failed start `start_failed`, deleting or gone `conflict`. A box call on a private box that has not joined a tailnet raises `tailnet_not_connected`. Every row carries `phase` and `allowed_actions`; a detail also carries `readiness`. Against a control plane that does not send `readiness` yet, the SDK reads `ready` and `status` as before.

`zb.sandboxes().delete(id)` returns once the box is gone and its name is free for a new `create` ([Delete](https://zipbox.ai/docs/lifecycle.md#delete)): at once when the server answers that, else it waits on `GET /sandbox/:id/wait?until=gone` for the box's host to tear the box down, the way `pause` waits for `paused`, with no deadline. `delete_with(id, DeleteOptions { wait: false })` returns as soon as the delete is accepted: a box on a tailnet is signed out first, which takes minutes. A box that reads running or paused again in that wait (the delete did not take effect) raises `conflict`. A `create` of the name while a delete is still landing (one sent without the wait, or by another process) answers `conflict` with `retryable: true`, which `create` sends again after its `retryAfterMs`, with the same `Idempotency-Key`, as often as `max_retries` allows (default 3). A name another account holds, or a box of yours that is not being deleted, raises `conflict`, not retryable.

A created box's `base_url` changes once, to `box--<name>`, a few minutes after create, and the SDK follows it. A box call whose request never reached the box (a refused connect, DNS, a failed TLS handshake) waits one backoff rung, re-reads the box with this same wait, and retries on the address and token it returns, with no attempt ceiling; a paused, failed or deleted box ends the call with the wait's error. A `Pty` dial that is refused before the upgrade re-reads the box the same way.

`get_or_create_with` takes every `CreateOptions` field except `name` (leave it `None`) and applies them only when it creates the box. A box that already has the name is returned as it is, even when it differs (another tier, not private): that is not an error and nothing is resized.

```rust
let opts = zipbox::CreateOptions {
    tier: Some("l".into()),
    mailbox: Some(true),
    ..Default::default()
};
let sbx = zb.sandboxes().get_or_create_with("ci-runner", opts).await?;
```

A `Sandbox` has `id()`, `info()` (the last `SandboxDetail` read), `refresh()` and `wait_ready()`, plus `pause` and `resume` (each returns the new `&SandboxDetail`; `stop` and `start` are aliases), `restart`, `cancel_transition`, `preview_resize`, `resize`, `delete`, `set_deadline`, `clear_deadline`, `fork` and `fork_status` on itself.

### Fork

`fork` makes a new box from a consistent capture of the source's disk: its files, software and settings, with a new name and identity ([Fork a box](https://zipbox.ai/docs/fork.md)). `ForkOptions::new(name, source_policy)` takes both required fields: `ForkSourcePolicy::RequirePaused` refuses a running source with `PauseRequired`, `ForkSourcePolicy::PauseAndResume` pauses it for the capture and resumes it right after. One `Idempotency-Key` per call is reused on every retry. `tailscale_auth_key` stays on your machine: it is sealed to the new box once that box runs, never part of the fork request, needs `wait` (`true` from `new`), and is redacted from `Debug`. A new box its fork removed (a cancel or a failure) returns its fork's error code, or `Conflict` when the fork was cancelled. Dropping the future stops only the wait; `cancel_transition(child.id())` cancels the fork.

```rust
let options = zipbox::ForkOptions::new(
    "ci-runner-2",
    zipbox::ForkSourcePolicy::PauseAndResume,
);
let child = sbx.fork(options).await?;
```

### Delete deadline

At a box's deadline the server deletes it, within a minute and with no client connected, and nothing is billed after it ([Delete deadline](https://zipbox.ai/docs/lifecycle.md#delete-deadline)). Give `delete_at` (a `SystemTime`, sent as ISO 8601 in UTC with milliseconds) or `ttl_seconds` (from when the server accepts the request), not both, 60 seconds to 365 days ahead; the SDK sends what you give it and the server answers `InvalidRequest` for both. The delete is permanent: nothing is kept. `get_or_create_with` arms a deadline only on a box it creates. Once the deadline has passed, `set_deadline` and `clear_deadline` return `Conflict`, never retried. Every row carries `delete_at` (an ISO string), `None` without a deadline.

```rust
use std::time::{Duration, SystemTime};

let options = zipbox::CreateOptions {
    name: Some("job-42".into()),
    ttl_seconds: Some(3600),
    ..Default::default()
};
let job = zb.sandboxes().create(options).await?;
// move it, then remove it
let moved = zipbox::DeadlineOptions {
    delete_at: Some(SystemTime::now() + Duration::from_secs(2 * 3600)),
    ..Default::default()
};
job.set_deadline(moved).await?;
job.clear_deadline().await?;
```

## Choose a size and preview a resize

Use a preset or exact dimensions on creation. Choose 1–8 vCPUs, 2–32 GiB of RAM in 2 GiB steps and 20–300 GB of disk in 20 GB steps.
The helper takes RAM in GiB and converts it to MiB. For a preset with a specific disk, use `zipbox::MachineSize::preset("m", 80)` (returns an `Option`).
A preset alone starts with 20 GB and keeps the current disk on resize.

```rust
let opts = zipbox::CreateOptions {
    machine_size: Some(zipbox::MachineSize::new(3, 4, 80)),
    ..Default::default()
};
let sandbox = zb.sandboxes().create(opts).await?;
let target = zipbox::ResizeTarget::Tier("m".into());
let preview = sandbox.preview_resize(target).await?;
```

To preview explicit dimensions, pass `zipbox::ResizeTarget::MachineSize(size)` as the target.
CPU and RAM can move in either direction. Disk only grows. Show both sizes, rates
and the cost breakdown from the preview. Stop on a no-op. If `restarts`
is true, ask before restarting. Files stay and running programs stop. If `starts`
is true, the box is not running, so ask “Resize and start
this box at this rate? It is not running now and bills once it starts.” Ask separately
before permanently giving up grandfathered free disk. Even a CPU-only change can
end that benefit. Call `sandbox.resize(&confirmation).await` with a `ResizeConfirmation`
only after approval. Copy the resolved size, revision, price version and full
monthly cents. Set `confirm_restart` to `restarts`.
Keep one UUID per operation and reuse it for identical retries.
On `pricing_revision_stale`, show the fresh preview and ask again. For
`machine_size_unplaceable`, choose another size.
See the [interactive examples](https://zipbox.ai/docs/examples.md#resize-a-box) and
[confirmation fields](https://zipbox.ai/docs/http-api.md#preview-and-confirm-a-resize).

## Tailscale and private mode

| Method                              | Returns                   |
| ----------------------------------- | ------------------------- |
| `sbx.tailscale().status()`          | `Option<TailscaleStatus>` |
| `sbx.tailscale().connect(auth_key)` | `()`                      |
| `sbx.tailscale().disconnect()`      | `()`                      |
| `sbx.set_private(enabled)`          | `()`                      |

`connect` reads the box's `agent_public_key` fresh, seals the auth key on your machine (`p256`, `hkdf`, `aes-gcm`), and sends only the envelope; on `box_key_changed` it re-reads the key and re-seals once. `TailscaleStatus` has `state`, `tailnet`, `ipv4`, `ipv6`, `dns_name`, `key_expiry`, `pending` and `peers` (your other devices: `name`, `dns_name`, `os`, `online`, `ipv4`, `connection`). `SandboxInfo::tailscale_supported` is `Some(false)` when the box's ZipOS predates Tailscale; `connect` then returns `ErrorCode::TailscaleRequiresUpdate`. With `private: Some(true)`, `create` returns once the box is running with its key, because a private box is not ready until it joins your tailnet. On a private box, box calls from off your tailnet return `box_private_unreachable`. See [Tailscale and private boxes](https://zipbox.ai/docs/tailscale.md).

```rust
let sbx = zb.sandboxes().get(id).await?;
sbx.tailscale().connect(&std::env::var("TS_AUTHKEY")?).await?;
sbx.set_private(true).await?;
```

## Commands

| Method                                                                   | Returns                                                                       |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `sbx.exec(cmd)` / `exec_with(cmd, ExecOptions)`                          | `ExecResult { id, exit_code, stdout, stderr }`                                |
| `sbx.exec_stream(cmd)` / `exec_stream_with(…)`                           | `impl Stream<Item = Result<ExecEvent>>`                                       |
| `sbx.exec_background(cmd)` / `exec_background_with(…)`                   | `Command` (`id()`, `get`, `events`, `wait`, `stdin`, `close_stdin`, `signal`) |
| `sbx.run_code(Language::Python, code)` / `run_code_with(…, ExecOptions)` | `ExecResult`; also `Language::Node` (ES module), `Language::Bash`             |
| `sbx.commands().get(id)` / `list()`                                      | `ExecRecord` / `Vec<ExecRecord>`                                              |
| `sbx.commands().command(id)`                                             | `Command` handle, no network call                                             |
| `sbx.commands().events(id, since: Option<&str>)`                         | `Stream` of `ExecEvent` to the exit; re-attaches after a drop                 |
| `sbx.commands().stdin(id, data)` / `close_stdin(id)`                     | `()`                                                                          |
| `sbx.commands().signal(id, Signal::Term)`                                | `()`                                                                          |

`ExecOptions` has `argv`, `cwd`, `env`, `timeout_ms`, `user` and `stdin` and implements `Default`. A stream that drops after the command started re-attaches from its last cursor by itself, with capped backoff and no attempt limit; `command.wait()` collects everything to the exit into an `ExecResult`. `ExecEvent` is an enum: `Start`, `Output { stream, data, .. }`, `Gap`, `Exit { exit_code, .. }`; `event.cursor()` is its resume point. The streams are not `Unpin`, so pin them before polling:

```rust
use futures::StreamExt;

let mut stream = Box::pin(sbx.exec_stream("cargo test").await?);
while let Some(event) = stream.next().await {
    if let zipbox::ExecEvent::Output { data, .. } = event? {
        print!("{data}");
    }
}
```

Dropping a stream disconnects it, which stops a foreground command; `exec_background` survives.

## Files

| Method                                          | Returns          |
| ----------------------------------------------- | ---------------- |
| `sbx.files().read(path)`                        | `Vec<u8>`        |
| `sbx.files().read_text(path)`                   | `String`         |
| `sbx.files().write(path, data)`                 | `()`             |
| `sbx.files().list(path)`                        | `Vec<FileEntry>` |
| `sbx.files().stat(path)`                        | `FileEntry`      |
| `sbx.files().mkdir(path)`                       | `()`             |
| `sbx.files().move_to(from, to)`                 | `()`             |
| `sbx.files().copy(from, to)`                    | `()`             |
| `sbx.files().delete(path)`                      | `()`             |
| `sbx.files().upload(local_path, remote_path)`   | `()`             |
| `sbx.files().download(remote_path, local_path)` | `()`             |

## PTY

`sbx.pty().create(PtyOptions { cols, rows, client_label })` opens a session (no size = the box's default); `sbx.pty().attach(session_id, PtyOptions)` re-attaches it. A `Pty` has `session_id()`, `write(data)`, `resize(cols, rows)` and `takeover()` (all synchronous), `detach()` (leave the session running) and `close().await` (kill it), and it is a `Stream` of `PtyEvent` (`Output`, `ReplayComplete`, `Reconnecting`, `Taken`, `Exit`, `Closed`). It reconnects by itself with backoff and no attempt limit.

## Previews, logs, SSH, account

| Method                                            | Returns                           |
| ------------------------------------------------- | --------------------------------- |
| `sbx.preview().create(port, label: Option<&str>)` | `Preview { url, label }`          |
| `sbx.preview().remove(label)`                     | `()`; a label or the full host    |
| `sbx.logs(LogOptions { since, lines, unit })`     | `String`                          |
| `sbx.screenshot()`                                | `Vec<u8>` PNG of the desktop      |
| `sbx.ssh_info()`                                  | `SshInfo { host, user, command }` |
| `zb.account().balance()` / `usage()`              | `serde_json::Value`               |
| `zb.account().whoami()`                           | `serde_json::Value`               |

## Errors

Every failure is a `zipbox::Error` with `code` (`zipbox::ErrorCode`), `status`, `message`, `request_id`, `retryable`, `retry_after` (a `Duration`) and `docs_url`; a transport failure has code `Unavailable` and its cause in `source`. A box call does not return a failure to reach the box: it re-reads the box and retries (see the wait above) until the box answers or the wait ends it; drop the future to stop sooner. A non-zero exit code is a result.

```rust
if let Err(e) = zb.sandboxes().resume(&id).await {
    if e.code == zipbox::ErrorCode::InsufficientCredits {
        println!("top up: {}", e.docs_url);
    } else {
        return Err(e);
    }
}
```
