---
name: zipbox-sdk
description: >-
  Drive Zipbox boxes (long-lived Linux machines) from code or a terminal: create or
  reuse a box, run commands and stream their output, start background jobs and
  re-attach, read and write files, open a PTY, publish a port as a public HTTPS
  preview, read logs, pause or delete the box. Covers the TypeScript, Python, Go and
  Rust SDKs, the `zipbox` CLI, the MCP server and plain HTTP. Load it whenever a task
  says Zipbox, a box or sandbox to create or drive, ZIPBOX_API_KEY, @zipbox/sdk,
  zipbox-go, or the zipbox crate — including an agent on one box driving another.
allowed-tools: bash read
---

# Zipbox SDK

Zipbox gives you machines ("boxes") you drive from code. A box is a real, long-lived
Linux machine with root, a public IPv6 address, its own `<name>.zbox.sh` domain and a
desktop. **Nothing on a box stops on a clock**: it runs until someone pauses it.

One credential does everything: an **account API key** (`zb_…`), read from
`ZIPBOX_API_KEY`. The SDKs, the CLI and the MCP server use it to reach the control
plane and fetch per-box tokens; you never handle the box tokens yourself.

The `references/` directory holds the full docs pages as markdown, generated from
zipbox.ai/docs. When this file and a reference disagree, the reference wins.

## Preflight

Run these before writing any code:

```sh
# the key: prints it if set, nothing if missing
printenv ZIPBOX_API_KEY
# the CLI, if you will use it
zipbox whoami
# the Python SDK
python3 -c "import zipbox"
# the TypeScript SDK
node -e "require.resolve('@zipbox/sdk')"
```

- **No key?** Ask the user to create one at zipbox.ai → **Settings → API keys** (it
  is shown once) and to make it available as `ZIPBOX_API_KEY`. On a Zipbox box, the
  user adds it as a **Key = value** variable in the box's **Settings → Provider
  keys**; it then appears in every new shell. Never ask for the key in chat, and never
  write it into a file in a repository.
- **Not on a Zipbox box?** Install the piece you need: `pip install zipbox`,
  `npm install @zipbox/sdk`, `go get github.com/tribes-protocol/zipbox-go`,
  `cargo add zipbox`, or the CLI with `curl -fsSL https://zipbox.ai/install.sh | sh`.
- **Inside a box, `zipbox` may already be a different command** (the box's own tool:
  `zipbox keys`, `zipbox-os`). Check `zipbox --help` — the account CLI has `sandbox`,
  `exec` and `files` subcommands.
- A box needs credit to boot. `402 insufficient_credits` means the user must top up
  in the dashboard; you cannot buy credit with a key.

## Pick the tool

| Situation                                     | Use                                      |
| --------------------------------------------- | ---------------------------------------- |
| Writing a program or a script                 | An SDK (Python shown first below)        |
| One-off commands in a terminal, CI steps      | The `zipbox` CLI                         |
| You are an MCP client (Claude, Codex)         | The MCP tools at `https://mcp.zipbox.ai` |
| A language with no SDK                        | Plain HTTP — `references/http-api.md`    |

## Python essentials

```python
from zipbox import Zipbox, ZipboxError

zb = Zipbox()                                   # reads ZIPBOX_API_KEY
# Options apply only on creation. Use tier or machine_size, never both.
box = zb.sandboxes.get_or_create("worker", tier="m")

# bash -lc; returns, never raises, on non-zero exit
r = box.exec("python3 --version")
print(r.exit_code, r.stdout, r.stderr)

# relative paths are under /root/workspace
box.files.write("notes/plan.md", "# plan\n")
print(box.files.read_text("notes/plan.md"))
print([e.name for e in box.files.list("notes")])

for event in box.exec_stream("pytest -q"):      # live output
    if event.type in ("stdout", "stderr"):
        print(event.data, end="")

cmd = box.exec_background("npm run dev -- --port 3000 --host 127.0.0.1")
# public https://app--<name>.zbox.sh
print(box.preview.create(3000, label="app").url)

# bills nothing while paused; resume() brings it back as it was
zb.sandboxes.pause(box.id)
```

Async code: `from zipbox import AsyncZipbox`, then the same calls with `await`
(`async with AsyncZipbox() as zb:`).

Other Python calls include `zb.sandboxes.list()`, `get(id)`, `create(name=, tier=)` or `create(name=, machine_size=)`,
`wait_ready(id)`, `resume(id)` (returns the box once ready; `stop`/`start` are aliases of
`pause`/`resume`), `restart(id)`, `preview_resize(id, tier=)`, `resize(id, confirmation)`, `cancel_transition(id)` (cancels
a pause/resume/restart/resize/fork still in flight: `"cleared"`, `"cancelling"` or `"none"`;
`conflict` past the point of no return), `fork(id, name=, source_policy=, private=None)` (a running
source needs `"pause_and_resume"`; the new box starts public unless `private=True`), `get_fork(child_id)`, `delete(id)` (permanent: nothing is kept), `set_deadline(id, ttl_seconds= or delete_at=)` / `clear_deadline(id)` (the server deletes the box then, permanently, no client needed; `conflict` once passed); `box.run_code("python",
code, cwd=)`; `box.commands.get/events/stdin/close_stdin/signal`;
`box.files.read/stat/mkdir/move/copy/delete/upload/download`; `box.pty.create()`;
`box.logs(since="10 min ago", unit=)`, `box.ssh_info()` and `zb.account.balance()`. Every SDK offers these parameters.

### TypeScript delta

```ts
import { Zipbox } from '@zipbox/sdk'
const zb = new Zipbox()
const box = await zb.sandboxes.getOrCreate('worker', { tier: 'm' })
const { exitCode, stdout } = await box.exec('node --version')
for await (const e of box.execStream('npm test'))
  if (e.type === 'stdout') process.stdout.write(e.data)
await box.files.write('a.txt', 'hi')
await box.files.readText('a.txt')
const { url } = await box.preview.create(3000)
```

camelCase names (`getOrCreate`, `execBackground`, `runCode`, `previewResize`, `resize`, `sshInfo`),
promises everywhere, `AbortSignal` via `{ signal }`. Node 20+ (PTYs on Node 20 need a
`WebSocket` constructor passed in). Never put a key in a browser page.

### Go delta

```go
c := zipbox.New("")                          // "" reads ZIPBOX_API_KEY
opts := zipbox.CreateOptions{Tier: "m"}
box, _ := c.Sandboxes.GetOrCreate(ctx, "worker", opts)
res, _ := box.Exec(ctx, "go version")        // res.ExitCode, res.Stdout
_ = box.Files.Write(ctx, "a.txt", strings.NewReader("hi"))
p, _ := box.Preview.Create(ctx, 3000, "")    // p.URL; "" label = p3000
```

Every call takes a `context.Context`; cancelling it disconnects a stream. Errors are
`*zipbox.Error` (use `errors.As`).

### Rust delta

```rust
let zb = zipbox::Zipbox::from_env()?;
// `box` is a Rust keyword
let opts = zipbox::CreateOptions {
    tier: Some("m".into()),
    ..Default::default()
};
let sbx = zb.sandboxes().get_or_create_with("worker", opts).await?;
// res.exit_code, res.stdout
let res = sbx.exec("uname -a").await?;
sbx.files().write("a.txt", "hi").await?;
let url = sbx.preview().create(3000, None).await?.url;
```

Tokio; streams implement `futures::Stream` (pin them with `Box::pin` before
polling); every failure is one `zipbox::Error` struct with a `code: ErrorCode`.
`res.exit_code` is an `Option<i32>`.

### CLI

```sh
# create a box and wait until it is ready
zipbox sandbox create --name worker
# run a command; exits with the remote exit code
zipbox exec worker --cwd app -- make test
zipbox exec worker --background -- npm run dev
zipbox files put worker ./local.txt remote.txt
zipbox files cat worker remote.txt
zipbox preview worker 3000
zipbox sandbox pause worker
zipbox docs box-api                     # any docs page as markdown
```

Add `--json` to any command for machine-readable output.

## Common patterns

### Long-running job with re-attach

Start it in the background, keep its id, come back later from a cursor:

```python
cmd = box.exec_background("python3 train.py")
# ... later, maybe from another process:
for event in box.commands.events(cmd.id, since="0-0"):
    if event.type == "exit":
        print("finished with", event.exit_code)
```

A background command survives your client disconnecting and a restart of the box's
agent. A foreground `exec` is killed if you disconnect — use background for anything
that must outlive the call. Output is kept on the box (64 MiB per stream).

### Preview a dev server

1. Bind the server to `127.0.0.1:<port>` and start it with `exec_background`.
2. `box.preview.create(port, label="app")` → its `url`, `https://app--<name>.zbox.sh` in seconds.
3. Previews are **public**: anyone with the URL can open them. Tell the user.
4. `box.preview.remove("app")` when done.

### Drive another box from this one

You are an agent on box A and need a clean machine for a job:

1. Preflight: `ZIPBOX_API_KEY` must be set on box A (see Preflight).
2. `zipbox sandbox create --name job-1` (or `get_or_create("job-1", tier="m")`).
3. Run the work there with `exec`; copy results back with `files.read` / `zipbox files cat`.
4. **Pause it** (`zipbox sandbox pause job-1`) — nothing pauses it for you, and a
   running box bills by the hour. Delete it if it will never be reused, or create it with a deadline (`ttl_seconds=3600`) the server deletes it at.

Prefer one named box per recurring job; a fresh box per run leaks a reserved address
and, once used, a mailbox.

### Git repositories

Private GitHub repositories clone without a token in your code if the user connected
GitHub in zipbox.ai Settings: `box.exec("git clone https://github.com/org/repo")`.

### Run a snippet

`box.run_code("python", source)` writes the code to a temp file and runs it with
`python3` (also `"node"`, `"bash"`). It returns an exec result.

## Rules that save you a retry

- **Choose one size.** Use `--size m` or `--vcpus 8 --mem 32 --disk 20`. Choose 1–8 vCPUs, 2–32 GiB of RAM in 2 GiB steps and 20–300 GB of disk in 20 GB steps. In API requests, 32 GiB is `memMib: 32768`. If the CLI is 0.7.0, upgrade it or use the SDK. A preset starts with 20 GB and keeps the disk on resize. CPU and RAM can go up or down. Disk only grows.
- **Preview first.** Use `zipbox sandbox resize worker --size m --preview`, `box.preview_resize(tier="m")` or MCP `preview_resize`. Show both sizes, exact hourly and monthly rates, CPU and disk charges from the server. Never compute a price. Stop on a no-op.
- **Ask before resizing.** Ask the owner to approve the price and restart (files stay, running programs stop). If `starts` is true, ask “Resize and start this box at this rate? It is not running now and bills once it starts.” If `target.endsAllowance`, separately confirm permanent loss of grandfathered free disk even for compute changes. Offer to cancel. Send `resize` or MCP `resize_sandbox` with the [exact fields](references/http-api.md#preview-and-confirm-a-resize). Reuse a UUID only for an identical retry. On a stale reply show the new preview and ask again.
- **Exit codes are results.** Check `exit_code`; a failing command does not raise.
- **Box not ready → `box_not_running`.** Resume it (`resume(id)`) and retry; `retryable` says if it comes back by itself, and a private box off its tailnet raises `tailnet_not_connected`.
- **Waits never hang.** `create`, `get_or_create`, `wait_ready`, `resume` and `fork` wait on `GET /sandbox/:id/wait` while `readiness` is `settling`, then raise `box_not_running` (paused), `start_failed` (resume it again) or `conflict` (deleting or gone). `pause` waits for `paused` and raises `conflict` if the pause was cancelled. Rows carry `phase` and `allowed_actions`.
- **Pause what you start.** No idle timeout exists to clean up after you.
- **Relative paths** resolve under `/root/workspace`; raw HTTP box routes need absolute paths.
- **Do not retry `exec` blindly** — it runs the command again. The SDKs only retry safe requests, plus any box call that never reached the box (refused connection, DNS, failed TLS handshake): they re-read the box first, because a new box's `baseUrl` moves once, to `box--<name>`, a few minutes after create. Keep one client and let it follow; with raw HTTP, re-read `GET /sandbox/:id` on a connect error.
- **A new or resumed box is ready before its DNS record.** The SDKs and CLI connect to a box at its host address (`directIpv4`, by the box's own TLS name) by default, so they see it ready as soon as it serves. With raw HTTP, send `Zipbox-Connect: direct` and dial `curl --resolve "<box host>:443:<directIpv4>"`. Behind a proxy, with your own HTTP client (TypeScript `fetch`/`WebSocket`, Python or Rust `http_client`, a Go transport that is not an `*http.Transport`), in Bun, Deno or a Worker, or in a Node bundle that left `undici` out, they connect by name and wait for the record. On a network that cannot reach IPv4 addresses, set `directConnect: false` (`direct_connect=False`, `WithDirectConnect(false)`).
- **Files over 250 MiB** fail with `invalid_request`; move them with `exec` (`curl`, `git`, `rsync`) instead.
- **Keys cannot** mint keys, approve OAuth apps, buy credit or connect GitHub — send the user to the dashboard for those.

## Limits

| Limit                               | Value                                           |
| ----------------------------------- | ----------------------------------------------- |
| Control-plane requests per key      | 600 / minute (`429` with `Retry-After`)         |
| Running commands per box            | 32 (`429` beyond)                               |
| Concurrent file transfers per box   | 8                                               |
| File read/write per request         | 250 MiB                                         |
| Output kept per command stream      | 64 MiB, then a `gap` event                      |
| Output kept per box                 | 512 MiB, oldest finished evicted first          |
| MCP tool result                     | 32 KiB shown; the rest via `get_command_output` |
| Machine names per account           | 250 (reuse names; deleted boxes keep theirs)    |
| Box lifetime, command duration, PTY | Unlimited                                       |

Not in this version: named snapshots/templates (reuse a box by name instead), volumes, LSP,
outbound network policy, per-key scopes, memory pause/resume, file watch, private previews.

## Errors

Every error has a `code` (branch on it, not the message) and a `docs_url` / `docsUrl` into `references/errors.md`:

| Code                          | Do                                                     |
| ----------------------------- | ------------------------------------------------------ |
| `unauthorized`                | Key missing or deleted: check `ZIPBOX_API_KEY`         |
| `insufficient_credits`        | Ask the user to add credit                             |
| `forbidden`                   | Dashboard-only action; send the user there             |
| `not_found`                   | Wrong box id, command id or path                       |
| `conflict`                    | Wrong state (e.g. already running): read the box first |
| `box_not_running`             | Resume the box, then retry                             |
| `rate_limited`, `unavailable` | Wait (`retry_after_ms`) and retry                      |
| `invalid_request`             | Fix the request                                        |
| `machine_limit_reached`       | Reuse one of the account's existing names              |

`delete` returns once the box is gone and its name is free (`wait: false` returns sooner). A
`conflict` with `retryable` true clears by itself: a box being deleted still holds the name
(`create` retries it), or the box is busy, for example resizing (wait, then resend).

## I need to… → read this

| I need to…                                             | Read                                                                                                 |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Get started from nothing                               | `references/quickstart.md`                                                                           |
| Understand keys, revocation, rate limits               | `references/api-keys.md`                                                                             |
| Create, pause, resume, resize, delete, delete deadline | `references/lifecycle.md`                                                                            |
| Stream, background, stdin, signals, files, PTY         | `references/box-api.md`                                                                              |
| Publish a port                                         | `references/previews.md`                                                                             |
| Fork a box: same files, new name and identity          | `references/fork.md`                                                                                 |
| Join a tailnet, private (tailnet-only) boxes           | `references/tailscale.md`                                                                            |
| Read system logs                                       | `references/logs.md`                                                                                 |
| Call the API with curl or from another language        | `references/http-api.md`                                                                             |
| Exact method lists per language                        | `references/sdk-python.md`, `references/sdk-ts.md`, `references/sdk-go.md`, `references/sdk-rust.md` |
| Use the CLI, SSH, the desktop                          | `references/cli.md`                                                                                  |
| Connect an MCP client, the tool list                   | `references/mcp.md`, `references/oauth.md`                                                           |
| Set up Claude Code, Claude or Codex                    | `references/integrations.md`                                                                         |
| Framework integrations (AI SDK, LangChain, Agents SDK) | `references/examples.md`                                                                             |
| Stay under the machine limit / reuse names             | `references/machine-limit.md`                                                                        |
| Decode an error or a limit                             | `references/errors.md`                                                                               |
| See everything Zipbox can and cannot do                | `references/api.md`                                                                                  |

Everything is also online: https://zipbox.ai/llms.txt (index), any page as markdown at
`https://zipbox.ai/docs/<page>.md`, and the API contract at https://zipbox.ai/openapi.json.
