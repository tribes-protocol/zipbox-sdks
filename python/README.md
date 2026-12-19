# zipbox

Drive [Zipbox](https://zipbox.ai) boxes from Python: create a box, run commands, move
files, open a terminal, publish a port. Boxes are long-lived machines — nothing on a box
stops on a clock, and no SDK call has a default timeout.

```sh
pip install zipbox
export ZIPBOX_API_KEY=zb_…   # zipbox.ai → Settings → API keys
```

## Quickstart

```python
from zipbox import Zipbox

zb = Zipbox()
# the options apply only when the box is created; an existing box comes back as it is
box = zb.sandboxes.get_or_create("demo", tier="s")
result = box.exec("echo hello from $(hostname)")
print(result.exit_code, result.stdout)
box.files.write("notes/hello.txt", "hi")
print(box.preview.create(3000).url)
```

Async is the same surface with `await`:

```python
from zipbox import AsyncZipbox

async with AsyncZipbox() as zb:
    box = await zb.sandboxes.get_or_create("demo", tier="s")
    print((await box.exec("uname -a")).stdout)
```

## What is in it

| Area      | Calls                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lifecycle | `zb.sandboxes.create(name=, tier=, machine_size=, ssh_public_key=, mailbox=, private=, image_url=, delete_at=, ttl_seconds=)`, `get_or_create(name, tier=, machine_size=, …)`, `list`, `get`, `wait_ready`, `pause`, `resume` (`stop`, `start` are aliases), `restart`, `cancel_transition`, `delete(id, wait=True)` (permanent and immediate; returns once the box is gone), `preview_resize`, `resize`, `set_deadline(id, delete_at=, ttl_seconds=)`, `clear_deadline(id)`; `zb.sandbox(id)` |
| Fork      | `zb.sandboxes.fork(source_id, name=, source_policy=, private=, tailscale_auth_key=, wait=True)` → the new box; `get_fork(child_id)` → `SandboxFork`; `box.fork(name=, source_policy=, …)`, `box.fork_status()`                                                                                                                                                                                                                                                                                 |
| Exec      | `box.exec(cmd)` → `ExecResult(id, exit_code, stdout, stderr)`; `exec_stream(cmd)`; `exec_background(cmd)` → `Command`; `run_code("python", code, cwd=)`                                                                                                                                                                                                                                                                                                                                        |
| Commands  | `Command.get()`, `events(since=)`, `wait()`, `stdin(data)`, `close_stdin()`, `signal("TERM")`; `box.commands.list/get/handle/events/stdin/close_stdin/signal`                                                                                                                                                                                                                                                                                                                                  |
| Files     | `box.files.read`, `read_text`, `write`, `list`, `stat`, `mkdir`, `move`, `copy`, `delete`, `upload`, `download`                                                                                                                                                                                                                                                                                                                                                                                |
| PTY       | `box.pty.create(cols=, rows=, client_label=)` / `attach(session_id, …)` → `write`, `resize`, `takeover`, `on_data`, iterate, `detach`, `close`, `wait`                                                                                                                                                                                                                                                                                                                                         |
| Previews  | `box.preview.create(port, label=)` → `Preview(url, label)`; `remove(label)`                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Other     | `box.logs(since=, lines=, unit=)`, `box.ssh_info()`, `box.screenshot()`, `zb.account.balance()`, `usage()`, `whoami()`                                                                                                                                                                                                                                                                                                                                                                         |
| Tailscale | `box.tailscale.status()` → `TailscaleStatus` or `None`; `connect(auth_key)`; `disconnect()`; `box.set_private(enabled)`; `create(private=True)`                                                                                                                                                                                                                                                                                                                                                |

A string command runs under `bash -lc` (your PATH, nvm, pyenv); a list is spawned as argv.
A command that exits non-zero is a result: check `exit_code`. Relative paths resolve
against `/root/workspace`.

`exec` and `exec_stream` kill the command if you leave before it exits; a stream that
merely drops after the command started re-attaches from its last cursor by itself. A command
started with `exec_background` keeps running with nobody attached — re-attach any time
with `box.commands.handle(id).events(since=cursor)`.

## Choose a size and preview a resize

Use a preset or exact dimensions on creation. Choose 1–8 vCPUs, 2–32 GiB of RAM in 2 GiB steps and 20–300 GB of disk in 20 GB steps.
The helper takes RAM in GiB and converts it to MiB. For a preset with a specific disk, use `preset_size("m", 80)`.
A preset alone starts with 20 GB and keeps the current disk on resize.

```python
from zipbox import machine_size

size = machine_size(3, 4, 80)
box = zb.sandboxes.create(machine_size=size)
preview = box.preview_resize(tier="m")
```

To preview explicit dimensions, pass `machine_size=size` as the target.
CPU and RAM can move in either direction. Disk only grows. Show both sizes, rates
and the cost breakdown from the preview. Stop on a no-op. If `restarts`
is true, ask before restarting. Files stay and running programs stop. If `starts`
is true, the box is not running, so ask “Resize and start
this box at this rate? It is not running now and bills once it starts.” Ask separately
before permanently giving up grandfathered free disk. Even a CPU-only change can
end that benefit. Call `box.resize(confirmation)` with a `ResizeConfirmation`
only after approval. Copy the resolved size, revision, price version and full
monthly cents. Set `confirm_restart` to `restarts`.
Keep one UUID per operation and reuse it for identical retries.
On `pricing_revision_stale`, show the fresh preview and ask again. For
`machine_size_unplaceable`, choose another size.
See the [interactive examples](https://zipbox.ai/docs/examples#resize-a-box) and
[confirmation fields](https://zipbox.ai/docs/http-api#preview-and-confirm-a-resize).

## Pause and resume

```python
box = zb.sandboxes.pause(box.id)  # returns the box paused; nothing is billed while paused
box = zb.sandboxes.resume(box.id)  # returns the box ready, files and software as they were
```

`pause` and `resume` return once the box is there: at once when the server answers with the
final state, else after waiting for it on `GET /sandbox/:id/wait`, with no deadline. A box
whose Pause was cancelled raises `conflict`. `resume` on a box still `stopping` (a Pause still
landing) waits that out, then resumes it. `stop` and `start` are aliases that send the same
requests. On a box object, `box.pause()` / `box.resume()` return the updated detail.

## Delete deadline

```python
from datetime import datetime, timedelta, timezone

# deleted by the server in an hour, even if this process is long gone
job = zb.sandboxes.create(name="job-42", ttl_seconds=3600)
print(job.info.delete_at)  # '2026-12-04T13:00:00.000Z'
job.set_deadline(delete_at=datetime.now(timezone.utc) + timedelta(hours=2))  # move it
deadline = zb.sandboxes.set_deadline(job.id, ttl_seconds=600)  # → SandboxDeadline
job.clear_deadline()  # → SandboxDeadline(None)
```

At the deadline the server deletes the box, whatever its state, within a minute, and
nothing is billed after it. That delete is the same as `delete`: permanent, with nothing
kept to recover. Give `delete_at` (a `datetime`, sent as ISO 8601 in UTC with
milliseconds, a naive one read as local time; or an ISO 8601 string, sent as it is) or
`ttl_seconds` (from when the server accepts the request), not both, 60 s to 365 days ahead.
`get_or_create` arms a deadline only on a box it creates. Once the deadline has passed it can
no longer be moved or removed (`conflict`). Every row carries `delete_at`, None without a
deadline.

## Tailscale and private boxes

```python
import os

box = zb.sandboxes.create(name="build", private=True)  # never public
box.tailscale.connect(os.environ["TS_AUTHKEY"])  # a one-off key from your Tailscale admin
print(box.tailscale.status())  # TailscaleStatus(state='joining', ...)
```

`connect` seals the auth key on this machine to the box's own key (P-256 ECDH →
HKDF-SHA256 → AES-256-GCM) and sends only the ciphertext; Zipbox relays it and never sees
the key. Read the key from a file or the environment, never from argv. A private box is
reachable only from devices on your tailnet: off it, box calls (`exec`, `files`, `pty`,
previews) raise `box_private_unreachable` within 5 s instead of hanging. Lifecycle calls,
`set_private` and `tailscale.*` go through the control plane and always work. A private
box that has not joined your tailnet yet cannot be ready, so `create(private=True)` and
`get_or_create` return it once it is running with its key; one that has joined waits for
ready as usual.

## Fork a box

```python
import os

child = zb.sandboxes.fork(
    source.id,
    name="demo-2",
    source_policy="pause_and_resume",  # "require_paused" refuses a running source
    private=True,  # optional; a fork starts public unless you ask for a private one
    tailscale_auth_key=os.environ.get("TS_AUTHKEY"),  # optional; sealed here, never POSTed
)
print(child.info.status, child.info.private_mode)
```

A fork is a new box with the source's files, packages and settings, and a new identity
(name, keys, mailbox, wallet). It inherits the source's size; it starts public unless
`private=True`, whatever the source's privacy. A running
source needs `source_policy="pause_and_resume"`: it pauses for the capture (its sessions
disconnect) and resumes right after; `"require_paused"` raises `pause_required` instead.
Every wait (`create`, `get_or_create`, `wait_ready`, `resume`, `fork`) asks
`GET /sandbox/:id/wait?until=ready`, which the server answers when the box gets there; it
asks again while the box is `settling`, with no deadline (a retryable failed read waits on a
backoff ladder), returns on `ready` or, for a private box, `awaits_tailnet`, and raises on
the rest, never retryable: paused `box_not_running`, a failed start `start_failed`, deleting
or gone `conflict`. An API older than `/wait` is polled with `GET /sandbox/:id` instead. A
`create` the server answers with the box already bound returns at once, with no wait. Rows carry `phase` and `allowed_actions`; a detail also carries `readiness`.
Reads, `create` and `fork` are retried when the error's `retryable` is true. Any other call raises the
error: wait, then call it again.

A created box's `base_url` changes once, a few minutes after create: from its boot address
to `box--<name>`. The SDK follows it. A box call whose request never left (a refused
connect, DNS, a TLS handshake) waits a rung of its backoff, re-reads the box with the same
wait and retries there, with no attempt ceiling; a paused, failed or deleted box ends the
call with that wait's error. A PTY whose dial fails does the same before it redials.

`fork` waits (no deadline) until the new box is ready, or for a private one until it is
running with its key, then seals `tailscale_auth_key` to that key. `wait=False` returns the
accepted box at once; follow it with `zb.sandboxes.get_fork(child.id)` or `box.fork_status()`
(a `tailscale_auth_key` needs the wait). A fork that fails raises its own code
(`copy_failed`, `source_gone`, …). Stopping the wait never stops the fork: cancel it with
`zb.sandboxes.cancel_transition(child.id)`. RAM and running processes are not copied.

## Errors

Every failure raises `ZipboxError` with `code` (`invalid_request`, `unauthorized`,
`forbidden`, `not_found`, `insufficient_credits`, `conflict`, `rate_limited`,
`box_not_running`, `unavailable`, `machine_limit_reached`, `box_key_changed`, `tailnet_not_connected`,
`tailscale_unavailable_egress_lockdown`, `tailscale_requires_update`, `box_private_unreachable`,
`name_taken`, `source_unsupported`, `source_busy`, `pause_required`, `requires_interactive`,
`idempotency_mismatch`, `source_gone`, `identity_reused`, `copy_failed`, `start_failed`,
`pricing_revision_stale`, `machine_size_unplaceable`), `status`, `message`, `request_id`, `retryable`, `retry_after_ms` and `docs_url`. An error whose
`retryable` is true is retried automatically on reads and on `create` and `fork`
(`max_retries`, default 3). A request that never left is retried for every method with no
ceiling; on a box route the SDK re-reads the box first. An account holds 250
machine names, and a deleted box keeps its name: reuse a fixed pool of names with
`get_or_create` instead of a fresh name per job. A new name past the limit raises
`machine_limit_reached` ([zipbox.ai/docs/machine-limit](https://zipbox.ai/docs/machine-limit)).

## Configuration

`Zipbox(api_key=None, base_url=None, max_retries=3, http_client=None,
retry_base_delay_s=0.5, retry_max_delay_s=30.0, poll_interval_s=1.0,
poll_max_interval_s=10.0, pty_base_delay_s=0.5, pty_max_delay_s=30.0, direct_connect=True)`. The key and URL
default to `ZIPBOX_API_KEY` and `ZIPBOX_API_URL` (else `https://api.tribes.xyz`). A wait's
retries after a failed read, and its checks against an API older than `/wait`, start at
`poll_interval_s` and grow 1.25× per check to `poll_max_interval_s`, with jitter.

`direct_connect` connects to a box at the host address the API names (`direct_ipv4`), with
the TLS server name, the certificate check and `Host` still the box's host, so a new or
resumed box answers as soon as its host serves it, without waiting for its DNS record
([zipbox.ai/docs/http-api#connecting-without-dns](https://zipbox.ai/docs/http-api#connecting-without-dns)). It is off with an `http_client` you pass and behind a proxy (`HTTPS_PROXY` or
`ALL_PROXY`, or a macOS or Windows system proxy); boxes are then reached by name. Set it `False` on a network that cannot reach IPv4 addresses.

Docs: [zipbox.ai/docs/sdk-python](https://zipbox.ai/docs/sdk-python) · Agent index:
[zipbox.ai/llms.txt](https://zipbox.ai/llms.txt) · Apache-2.0.
