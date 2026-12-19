> Zipbox docs, markdown edition of https://zipbox.ai/docs/sdk-go
> Every page and section: https://zipbox.ai/llms.txt · everything in one file: https://zipbox.ai/llms-full.txt
> API contract: https://zipbox.ai/openapi.json

# Go SDK

The zipbox-go module - context-aware client, every method, streaming with io.Reader, PTY and typed errors.

`github.com/tribes-protocol/zipbox-go` is a client over the [REST API](https://zipbox.ai/docs/http-api.md) and the [Box API](https://zipbox.ai/docs/box-api.md): every method takes a `context.Context`, streams are `io.Reader`s or iterators, and errors are typed. It is the library the [CLI](https://zipbox.ai/docs/cli.md) is built on.

## Install

```sh
go get github.com/tribes-protocol/zipbox-go
```

## Quickstart

Create a box, run a command, write and read a file, open a preview, pause the box.

```go
package main

import (
	"context"
	"fmt"
	"log"
	"strings"

	"github.com/tribes-protocol/zipbox-go"
)

func main() {
	ctx := context.Background()
	c := zipbox.New("") // "" reads ZIPBOX_API_KEY
	opts := zipbox.CreateOptions{Tier: "s"}
	box, err := c.Sandboxes.GetOrCreate(ctx, "go-quickstart", opts)
	if err != nil {
		log.Fatal(err)
	}
	res, err := box.Exec(ctx, "go version")
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(res.ExitCode, res.Stdout)

	_ = box.Files.Write(ctx, "hello.txt", strings.NewReader("hi from Go\n"))
	data, _ := box.Files.Read(ctx, "hello.txt")
	fmt.Print(string(data))

	_, _ = box.ExecBackground(ctx, "python3 -m http.server 8000 --bind 127.0.0.1")
	preview, _ := box.Preview.Create(ctx, 8000, "") // "" = label p8000
	fmt.Println(preview.URL)

	_, _ = c.Sandboxes.Pause(ctx, box.ID)
}
```

## Client

`zipbox.New(apiKey, opts...)` returns a `*Client`. It reads `ZIPBOX_API_KEY` when `apiKey` is empty and `ZIPBOX_API_URL` for the control plane (default `https://api.tribes.xyz`). Options: `WithBaseURL`, `WithHTTPClient`, `WithMaxRetries` (default 3), `WithBackoff(base, max)` for retries and command stream reconnects (default 500 ms, 30 s), `WithPollInterval(min, max)` for the readiness checks in `Create` (default 1 s growing by 1.25× to 10 s, with jitter), `WithPtyBackoff(base, max)` for PTY reconnects (default 500 ms, 30 s), `WithDirectConnect` (default `true`). Nothing has a deadline unless your `ctx` does.

`WithDirectConnect(true)` connects to a box at the host address the API names (`DirectIPv4`) instead of resolving its name, with the TLS server name, the certificate check and `Host` still the box's host, so a new or resumed box answers as soon as its host serves it, without waiting for its DNS record ([Connecting without DNS](https://zipbox.ai/docs/http-api.md#connecting-without-dns)). It applies while the client's transport is nil or an `*http.Transport` (it dials on a copy; yours is never changed) and no proxy applies (`HTTPS_PROXY`, `ALL_PROXY`, or the transport's `Proxy`); otherwise boxes are reached by name, as with `false`. Pass `WithDirectConnect(false)` on a network that cannot reach IPv4 addresses.

## Boxes

| Method                                                                                                                                        | Returns                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `c.Sandboxes.Create(ctx, zipbox.CreateOptions{Name, Tier, MachineSize, SSHPublicKey, Mailbox, Private, ImageURL, DeleteAt, TTLSeconds})`      | `*Box`, ready (with `Private`, running)                                                                                                        |
| `c.Sandboxes.GetOrCreate(ctx, name, zipbox.CreateOptions{Tier, MachineSize, SSHPublicKey, Mailbox, Private, ImageURL, DeleteAt, TTLSeconds})` | `*Box`                                                                                                                                         |
| `c.Sandboxes.WaitReady(ctx, id)`                                                                                                              | `*Box`, ready (private and not joined: running)                                                                                                |
| `c.Sandboxes.List(ctx)`                                                                                                                       | `[]Sandbox`                                                                                                                                    |
| `c.Sandboxes.Get(ctx, id)`                                                                                                                    | `*SandboxDetail`                                                                                                                               |
| `c.Sandboxes.Pause(ctx, id)`                                                                                                                  | `*Box`, paused                                                                                                                                 |
| `c.Sandboxes.Resume(ctx, id)`                                                                                                                 | `*Box`, ready                                                                                                                                  |
| `c.Sandboxes.Stop(ctx, id)` / `Start`                                                                                                         | aliases of `Pause` / `Resume`: the same request and result                                                                                     |
| `c.Sandboxes.Restart(ctx, id)`                                                                                                                | `error`                                                                                                                                        |
| `c.Sandboxes.CancelTransition(ctx, id)` / `box.CancelTransition(ctx)`                                                                         | `TransitionCancelOutcome, error` (`TransitionCleared` / `TransitionCancelling` / `TransitionNone`; `CodeConflict` past the point of no return) |
| `c.Sandboxes.Fork(ctx, id, zipbox.ForkOptions{Name, SourcePolicy, Private, TailscaleAuthKey, NoWait})` / `box.Fork(ctx, opts)`                | `*Box`: the new box, ready (private: running; `NoWait`: as accepted)                                                                           |
| `c.Sandboxes.GetFork(ctx, id)` / `box.ForkStatus(ctx)`                                                                                        | `*SandboxFork` of the new box `id`                                                                                                             |
| `c.Sandboxes.PreviewResize(ctx, id, target)`                                                                                                  | `*ResizePreview`                                                                                                                               |
| `c.Sandboxes.Resize(ctx, id, confirmation)`                                                                                                   | `*ResizeResult`                                                                                                                                |
| `c.Sandboxes.Delete(ctx, id, ...DeleteOption)`                                                                                                | `error`                                                                                                                                        |
| `c.Sandboxes.SetDeadline(ctx, id, zipbox.DeadlineOptions{DeleteAt, TTLSeconds})` / `box.SetDeadline(ctx, opts)`                               | `*SandboxDeadline, error` (`DeleteAt`)                                                                                                         |
| `c.Sandboxes.ClearDeadline(ctx, id)` / `box.ClearDeadline(ctx)`                                                                               | `*SandboxDeadline, error`, both nil                                                                                                            |
| `c.Sandbox(id)`                                                                                                                               | `*Box` handle, no network call                                                                                                                 |
| `box.Refresh(ctx)` / `box.WaitReady(ctx)`                                                                                                     | `*SandboxDetail`                                                                                                                               |
| `box.Pause(ctx)` / `Resume` (aliases `Stop` / `Start`)                                                                                        | `*SandboxDetail`, paused / ready                                                                                                               |
| `box.Restart(ctx)` / `Delete(ctx, opts)`                                                                                                      | `error`                                                                                                                                        |

Every wait (`Create`, `GetOrCreate`, `WaitReady`, `Resume`, `Fork`) waits on `GET /sandbox/:id/wait?until=ready`, which the server answers as soon as the box's [`readiness`](https://zipbox.ai/docs/http-api.md#status-phase-and-readiness) is no longer `settling`, so it returns the moment the box is up; a held answer that is still `settling` is asked again at once, with no deadline, and a read that fails with a retryable error waits on the poll ladder. An API older than `/wait` is polled on `GET /sandbox/:id` instead. `Pause` waits the same way with `until=paused`, and only when the server did not answer with the paused box already; a box that reads running again (its pause was cancelled) raises `conflict`. The wait returns on `ready`, or on `awaits_tailnet` for a private box, and raises on the rest, never retryable: paused `box_not_running`, a failed start `start_failed`, deleting or gone `conflict`. A box call on a private box that has not joined a tailnet raises `tailnet_not_connected`. Every row carries `Phase` and `AllowedActions`; a `SandboxDetail` also carries `Readiness`. Against a control plane that does not send `readiness` yet, the SDK reads `ready` and `status` as before.

`c.Sandboxes.Delete(ctx, id)` returns once the box is gone and its name is free for a new `Create` ([Delete](https://zipbox.ai/docs/lifecycle.md#delete)): at once when the server answers that, else it waits on `GET /sandbox/:id/wait?until=gone` for the box's host to tear the box down, the way `pause` waits for `paused`, with no deadline. `Delete(ctx, id, zipbox.WithoutWait())` returns as soon as the delete is accepted: a box on a tailnet is signed out first, which takes minutes. A box that reads running or paused again in that wait (the delete did not take effect) raises `conflict`. A `Create` of the name while a delete is still landing (one sent without the wait, or by another process) answers `conflict` with `retryable: true`, which `Create` sends again after its `retryAfterMs`, with the same `Idempotency-Key`, as often as `WithMaxRetries` allows (default 3). A name another account holds, or a box of yours that is not being deleted, raises `conflict`, not retryable.

A created box's `BaseURL` is not permanent: it answers on its boot address first and moves once, to `box--<name>`, a few minutes after create. The SDK follows it. A box call (or a PTY dial) that fails before anything was sent (a refused connect, DNS, a TLS handshake) waits one rung of the `WithBackoff` ladder, re-reads the box with the same wait `Create` uses, and retries on the `BaseURL` and token that read returned, with no attempt ceiling: `ctx` is the only bound. A box that is paused, failed or deleted meanwhile ends the call with the wait's own error. A request that was sent is never repeated this way.

`GetOrCreate` takes every `CreateOptions` field except `Name` (leave it empty) and applies them only when it creates the box. A box that already has the name is returned as it is, even when it differs (another tier, not private): that is not an error and nothing is resized. `Delete` is permanent: the box and every backup of it are gone at once.

```go
opts := zipbox.CreateOptions{Tier: "l", Mailbox: true}
box, err := c.Sandboxes.GetOrCreate(ctx, "ci-runner", opts)
```

### Fork

`Fork` makes a new box from a consistent capture of the source's disk: its files, software and settings, with a new name and identity ([Fork a box](https://zipbox.ai/docs/fork.md)). `SourcePolicy` is required: `zipbox.ForkRequirePaused` refuses a running source with `CodePauseRequired`, `zipbox.ForkPauseAndResume` pauses it for the capture and resumes it right after. One `Idempotency-Key` per call is reused on every retry. `TailscaleAuthKey` stays on your machine: it is sealed to the new box once that box runs, never part of the fork request, needs the wait (`NoWait` false, the default), and is redacted when `ForkOptions` is printed. A new box its fork removed (a cancel or a failure) returns its fork's error code, or `CodeConflict` when the fork was cancelled. Cancelling `ctx` stops only the wait; `CancelTransition(ctx, child.ID)` cancels the fork.

```go
child, err := box.Fork(ctx, zipbox.ForkOptions{
	Name:         "ci-runner-2",
	SourcePolicy: zipbox.ForkPauseAndResume,
})
```

### Delete deadline

At a box's deadline the server deletes it, within a minute and with no client connected, and nothing is billed after it ([Delete deadline](https://zipbox.ai/docs/lifecycle.md#delete-deadline)). Give `DeleteAt` (a `time.Time`, sent as ISO 8601 in UTC with milliseconds; the zero time is unset) or `TTLSeconds` (from when the server accepts the request), not both, 60 seconds to 365 days ahead; the SDK sends what you give it and the server answers `CodeInvalidRequest` for both. The delete is permanent: nothing is kept. `GetOrCreate` arms a deadline only on a box it creates. Once the deadline has passed, `SetDeadline` and `ClearDeadline` return `CodeConflict`, never retried. Every row carries `DeleteAt` (`*time.Time`), nil without a deadline.

```go
opts := zipbox.CreateOptions{Name: "job-42", TTLSeconds: 3600}
job, err := c.Sandboxes.Create(ctx, opts)
if err != nil {
	return err
}
// move it, then remove it
moved := zipbox.DeadlineOptions{DeleteAt: time.Now().Add(2 * time.Hour)}
if _, err := job.SetDeadline(ctx, moved); err != nil {
	return err
}
_, err = job.ClearDeadline(ctx)
```

## Choose a size and preview a resize

Use a preset or exact dimensions on creation. Choose 1–8 vCPUs, 2–32 GiB of RAM in 2 GiB steps and 20–300 GB of disk in 20 GB steps.
The helper takes RAM in GiB and converts it to MiB. For a preset with a specific disk, use `zipbox.PresetSize("m", 80)` (returns a size and an error).
A preset alone starts with 20 GB and keeps the current disk on resize.

```go
size := zipbox.NewMachineSize(3, 4, 80)
opts := zipbox.CreateOptions{MachineSize: &size}
box, err := c.Sandboxes.Create(ctx, opts)
if err != nil { return err }
preview, err := box.PreviewResize(ctx, zipbox.ResizeTarget{Tier: "m"})
if err != nil { return err }
```

To preview explicit dimensions, pass `zipbox.ResizeTarget{MachineSize: &size}` as the target.
CPU and RAM can move in either direction. Disk only grows. Show both sizes, rates
and the cost breakdown from the preview. Stop on a no-op. If `Restarts`
is true, ask before restarting. Files stay and running programs stop. If `Starts`
is true, the box is not running, so ask “Resize and start
this box at this rate? It is not running now and bills once it starts.” Ask separately
before permanently giving up grandfathered free disk. Even a CPU-only change can
end that benefit. Call `box.Resize(ctx, confirmation)` with a `ResizeConfirmation`
only after approval. Copy the resolved size, revision, price version and full
monthly cents. Set `ConfirmRestart` to `Restarts`.
Keep one UUID per operation and reuse it for identical retries.
On `pricing_revision_stale`, show the fresh preview and ask again. For
`machine_size_unplaceable`, choose another size.
See the [interactive examples](https://zipbox.ai/docs/examples.md#resize-a-box) and
[confirmation fields](https://zipbox.ai/docs/http-api.md#preview-and-confirm-a-resize).

## Tailscale and private mode

| Method                                | Returns                                     |
| ------------------------------------- | ------------------------------------------- |
| `box.Tailscale.Status(ctx)`           | `*TailscaleStatus`; `nil` when never joined |
| `box.Tailscale.Connect(ctx, authKey)` | `error`                                     |
| `box.Tailscale.Disconnect(ctx)`       | `error`                                     |
| `box.SetPrivate(ctx, enabled)`        | `error`                                     |

`Connect` reads the box's `AgentPublicKey` fresh, seals the auth key on your machine with the standard library (`crypto/ecdh`, `crypto/hkdf`, AES-GCM), and sends only the envelope; on `box_key_changed` it re-reads the key and re-seals once. `TailscaleStatus` has `State`, `Tailnet`, `IPv4`, `IPv6`, `DNSName`, `KeyExpiry`, `Pending` and `Peers` (your other devices: `Name`, `DNSName`, `OS`, `Online`, `IPv4`, `Connection`). `Sandbox.TailscaleSupported` is `false` when the box's ZipOS predates Tailscale; `Connect` then returns `tailscale_requires_update`. With `Private: true`, `Create` returns once the box is running with its key, because a private box is not ready until it joins your tailnet. On a private box, box calls from off your tailnet return `box_private_unreachable`. See [Tailscale and private boxes](https://zipbox.ai/docs/tailscale.md).

```go
box, err := c.Sandboxes.Create(ctx, zipbox.CreateOptions{
	Name:    "build",
	Private: true,
})
if err != nil {
	log.Fatal(err)
}
err = box.Tailscale.Connect(ctx, os.Getenv("TS_AUTHKEY"))
```

## Commands

| Method                                           | Returns                                                             |
| ------------------------------------------------ | ------------------------------------------------------------------- |
| `box.Exec(ctx, cmd, opts...)`                    | `*ExecResult{ID, ExitCode, Stdout, Stderr, Signal, TimedOut}`       |
| `box.ExecArgv(ctx, argv, opts...)`               | `*ExecResult`; no shell                                             |
| `box.ExecStream(ctx, cmd, opts...)`              | `*ExecStream` of `ExecEvent`s                                       |
| `box.ExecStreamArgv(ctx, argv, opts...)`         | `*ExecStream`; no shell                                             |
| `box.ExecBackground(ctx, cmd, opts...)`          | `*Command` (embeds `CommandRecord`; adds `Wait`, `Events`, …)       |
| `box.ExecBackgroundArgv(ctx, argv, opts...)`     | `*Command`; no shell                                                |
| `box.RunCode(ctx, zipbox.Python, code, opts...)` | `*ExecResult`; also `zipbox.Node` (ES module), `zipbox.Bash`        |
| `box.Command(id)`                                | `*Command` handle, no network call                                  |
| `box.Commands.Get(ctx, id)`                      | `*CommandRecord`                                                    |
| `box.Commands.List(ctx)`                         | `[]CommandRecord`                                                   |
| `box.Commands.Events(ctx, id, since)`            | `*ExecStream` to the exit; re-attaches after a drop                 |
| `box.Commands.Stdin(ctx, id, r io.Reader)`       | `error`                                                             |
| `box.Commands.CloseStdin(ctx, id)`               | `error`                                                             |
| `box.Commands.Signal(ctx, id, sig)`              | `error`; `zipbox.SIGTERM`, `SIGKILL`, `SIGINT`, `SIGHUP`, `SIGQUIT` |

Options: `zipbox.WithCwd(dir)`, `WithEnv(map)`, `WithUser(user)`, `WithTimeout(d)` (opt-in deadline), `WithStdin()` (background only). Read an `*ExecStream` like a `bufio.Scanner` and close it:

```go
stream, err := box.ExecStream(ctx, "npm run build")
if err != nil {
	log.Fatal(err)
}
defer stream.Close()
for stream.Next() {
	if ev := stream.Event(); ev.Type == zipbox.EventStdout {
		fmt.Print(ev.Data)
	}
}
if err := stream.Err(); err != nil {
	log.Fatal(err)
}
```

A stream that drops after the command started re-attaches from its last cursor by itself, with capped backoff and no attempt limit; only an answered error or `ctx` ends it. `stream.Cursor()` is the position to pass as `since` to `Commands.Events` to come back later; `cmd.Wait(ctx)` on a `*Command` collects everything to the exit. Cancelling `ctx` disconnects a stream; that stops a foreground command. Use `ExecBackground` for work that must outlive the call.

## Files

| Method                                           | Returns       |
| ------------------------------------------------ | ------------- |
| `box.Files.Read(ctx, path)`                      | `[]byte`      |
| `box.Files.ReadTo(ctx, path, w io.Writer)`       | `int64` bytes |
| `box.Files.Write(ctx, path, r io.Reader)`        | `error`       |
| `box.Files.List(ctx, path)`                      | `[]FileEntry` |
| `box.Files.Stat(ctx, path)`                      | `*FileEntry`  |
| `box.Files.Mkdir(ctx, path)`                     | `error`       |
| `box.Files.Move(ctx, from, to)`                  | `error`       |
| `box.Files.Copy(ctx, from, to)`                  | `error`       |
| `box.Files.Delete(ctx, path)`                    | `error`       |
| `box.Files.Upload(ctx, localPath, remotePath)`   | `error`       |
| `box.Files.Download(ctx, remotePath, localPath)` | `error`       |

## PTY

`box.Pty.Create(ctx, zipbox.PtyOptions{Cols, Rows, ClientLabel})` returns a `*Pty` that is an `io.ReadWriteCloser` with `Resize(cols, rows)`, `Takeover()` (take the session over from another client), `Detach()` (leave the session running), `ExitCode()` and `SessionID`; zero `Cols`/`Rows` leave the box's default size; `Close()` kills the session. `box.Pty.Attach(ctx, sessionID, opts)` re-attaches a session and the box replays its screen. It reconnects by itself with backoff and no attempt limit.

## Previews, logs, SSH, account

| Method                                                 | Returns                                              |
| ------------------------------------------------------ | ---------------------------------------------------- |
| `box.Preview.Create(ctx, port, label)`                 | `*Preview{URL, Label, Host}`; `""` label = `p<port>` |
| `box.Preview.Remove(ctx, label)`                       | `error`; a label or the full host                    |
| `box.Logs(ctx, zipbox.LogOptions{Since, Lines, Unit})` | `string`                                             |
| `box.SSHInfo(ctx)`                                     | `*SSHInfo{Host, User, Command}`                      |
| `box.Screenshot(ctx)`                                  | `[]byte` PNG of the desktop                          |
| `c.Account.Balance(ctx)` / `Usage(ctx)`                | `map[string]any`                                     |
| `c.Account.WhoAmI(ctx)`                                | `*WhoAmI{UserID, Username, ImageURL, APIKey}`        |

## Errors

Failures are `*zipbox.Error` with `Code`, `Status`, `Message`, `RequestID`, `Retryable`, `RetryAfter` (a `time.Duration`) and `DocsURL`. `zipbox.IsCode(err, code)` is the short form. A non-zero exit code is a result.

```go
var zerr *zipbox.Error
if errors.As(err, &zerr) && zerr.Code == zipbox.CodeInsufficientCredits {
	fmt.Println("top up first:", zerr.DocsURL)
}
```
