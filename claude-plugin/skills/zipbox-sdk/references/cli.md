> Zipbox docs, markdown edition of https://zipbox.ai/docs/cli
> Every page and section: https://zipbox.ai/llms.txt · everything in one file: https://zipbox.ai/llms-full.txt
> API contract: https://zipbox.ai/openapi.json

# CLI

The zipbox command - install, login, every command and flag, --json output, CI use, SSH and the desktop.

`zipbox` drives your boxes from a terminal or a CI job. It is built on the [Go SDK](https://zipbox.ai/docs/sdk-go.md) and talks to the same API.

> This is the CLI for **your** computer. Inside a box, `zipbox` already names the box's own tool (`zipbox keys`, `zipbox-os`, …); the two are unrelated, and this one is not installed in boxes.

## Install

```sh
brew install tribes-protocol/tap/zipbox          # macOS, Linux
curl -fsSL https://zipbox.ai/install.sh | sh      # macOS, Linux
irm https://zipbox.ai/install.ps1 | iex           # Windows PowerShell
```

The installers verify the release checksum and install into a user-writable directory. Builds exist for macOS and Linux (amd64, arm64) and Windows (amd64); every release is on GitHub.

## Log in

```sh
zipbox login
```

`login` opens `zipbox.ai/cli/auth` in your browser. Sign in, and the page mints a key of kind `cli` and hands it to the CLI on a local callback - like `gh auth login`. The key is stored in your user config directory with owner-only permissions. In CI, skip `login` and set `ZIPBOX_API_KEY`; the environment variable always wins. The [Claude Code plugin](https://zipbox.ai/docs/integrations.md#claude-code)'s `/zipbox login` runs this same flow and reads the same stored key.

| Command                     | Does                                                      |
| --------------------------- | --------------------------------------------------------- |
| `zipbox login`              | Browser sign-in; stores a `cli` key                       |
| `zipbox login --no-browser` | Prints the sign-in URL instead of opening it              |
| `zipbox login --with-key`   | Reads a `zb_` key from stdin and stores it                |
| `zipbox logout`             | Forgets the stored key (delete it in Settings to kill it) |
| `zipbox whoami`             | The account and key in use                                |

## Boxes

| Command                                                                                                      | Does                                                                                      |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `zipbox sandbox create [--name <name>] [--size s] [--ssh-public-key <line>] [--mailbox] [--image-url <url>]` | Create a box and wait until it is ready                                                   |
| `zipbox sandbox create --private [--tailscale-auth-key-file <file>]`                                         | Create a box that is never public, then join it to your tailnet                           |
| `zipbox sandbox list`                                                                                        | Your boxes                                                                                |
| `zipbox sandbox get <box>`                                                                                   | One box                                                                                   |
| `zipbox sandbox pause <box>`                                                                                 | Pause the box (nothing billed) and wait until it reads paused                             |
| `zipbox sandbox resume <box>`                                                                                | Resume a paused box (one still stopping, once its pause lands) and wait until it is ready |
| `zipbox sandbox stop <box>` / `start <box>`                                                                  | Aliases of `pause` / `resume`                                                             |
| `zipbox sandbox restart <box>`                                                                               | Hard restart; files survive                                                               |
| `zipbox sandbox cancel <box>`                                                                                | Cancel the pause, resume, restart, resize or fork in flight                               |
| `zipbox fork <box> --name <name> [--pause] [--tailscale-auth-key-file <file>] [--no-wait]`                   | Fork a box into a new box with its files and a fresh identity                             |
| `zipbox sandbox resize <box> --size m [--preview]`                                                           | Preview a preset and ask before changing the box                                          |
| `zipbox sandbox resize <box> --vcpus 2 --mem 4 --disk 100 [--preview]`                                       | Preview explicit dimensions and ask before changing the box                               |
| `zipbox sandbox delete <box> [--yes]`                                                                        | Delete, permanently and at once                                                           |

`<box>` is a box id or its name. `sandbox` also answers to `box`; `sandbox list` to `sandbox ls`. `delete` asks for confirmation unless you pass `--yes` (`-y`).

`zipbox fork` makes a new box from a consistent capture of `<box>`'s disk: its files, software and settings, with a new name and identity ([Fork a box](https://zipbox.ai/docs/fork.md)). A running source answers `pause_required` unless you pass `--pause`, which pauses it for the capture (its sessions disconnect) and resumes it right after. The new box and the fork's operation id print as soon as the fork is accepted; the command then waits until the new box is ready. Ctrl-C stops only that wait, the fork keeps running: `zipbox sandbox get <name>` shows its phase and `zipbox sandbox cancel <name>` cancels it. `--no-wait` returns right after acceptance. `--tailscale-auth-key-file` (a file, or `-` for stdin) joins the new box to your tailnet once it runs; like every Tailscale key, it is never taken from the command line.

```sh
zipbox fork rent-jesse --name rent-jesse-2 --pause
zipbox fork build --name build-2 --tailscale-auth-key-file ./ts.key
```

An account holds 250 machine names and a deleted box keeps its name, so reuse names: look the box up with `zipbox sandbox get worker-07` and run `zipbox sandbox create --name worker-07` only when there is none; `create` with the name of a box you deleted brings that name back. A new name past the limit prints `machine_limit_reached` with its docs link ([Machine limit](https://zipbox.ai/docs/machine-limit.md)).

## Choose a size and confirm a resize

**Updating a script?** Replace the old `zipbox sandbox create [--name <name>] [--tier s]` syntax with `zipbox sandbox create [--name <name>] [--size s]`. The CLI rejects `--tier`. To change an existing box, use `zipbox sandbox resize` and review the price first.

CLI 0.7.0 refuses sizes above 6 vCPUs or 16 GiB, so upgrade to 0.7.1.

For create and resize, pass `--size xs`, `s`, `m` or `l`, or give all three dimensions together. Use 1–8 vCPUs, 2–32 GiB RAM in steps of 2 and 20–300 GB of disk in steps of 20. A preset starts with 20 GB and keeps the disk on resize. Disk cannot shrink or grow beyond 300 GB.

```sh
zipbox sandbox create --name ci-runner --vcpus 8 --mem 32 --disk 20
zipbox sandbox resize ci-runner --size m
```

The CLI prints the server preview. A restart stops running programs and preserves files. A real change to a box that is not running starts it, and billing begins at the target rate. A no-op changes nothing. If the change ends grandfathered free disk, a second prompt asks for separate consent. Decline to keep the current size and price.

For automation, read the preview first and have the owner approve that exact result. Use the same target flags, approved revision, price version, full target monthly cents and one UUID per operation. Supply `--confirm-restart` only for an approved restart and `--acknowledge-allowance` only for approved permanent loss of free disk. The example assumes both approvals.

```sh
zipbox sandbox resize ci-runner --vcpus 2 --mem 4 --disk 100 --preview --json

# After approval, using the values from that preview
zipbox sandbox resize ci-runner --vcpus 2 --mem 4 --disk 100 --yes \
  --expected-revision "$REVISION" --price-version "$VERSION" \
  --expected-monthly-cents "$MONTHLY_CENTS" --request-id "$REQUEST_ID" \
  --confirm-restart --acknowledge-allowance
```

The CLI checks the price again. If the preview changes, stop and request fresh approval. See the [HTTP example](https://zipbox.ai/docs/http-api.md#preview-and-confirm-a-resize) for the field mapping.

## Run commands

```sh
# stream output; exit with the remote exit code
zipbox exec <box> -- npm test
# print the command id and return
zipbox exec <box> --background -- npm run dev
# run code from stdin
echo 'print(1 + 1)' | zipbox run <box> --lang python -
# or from a file
zipbox run <box> --lang node script.js
```

`exec` joins its arguments with spaces and runs them with `bash -lc`, like `ssh`. It exits with the command's own status, so a CI step fails when the remote command fails. `run` (`--lang python|node|bash`, required) does the same for code read from a file, or from stdin with `-` or no file.

| `exec` flag       | Does                                                          |
| ----------------- | ------------------------------------------------------------- |
| `--cwd <dir>`     | Working directory (default `/root/workspace`)                 |
| `-e`, `--env K=V` | Environment variable; repeatable                              |
| `--timeout <dur>` | Kill the command after this long, e.g. `10m` (default: never) |
| `--background`    | Start it, print its id, return; it keeps running              |

## Files

| Command                                   | Does             |
| ----------------------------------------- | ---------------- |
| `zipbox files ls <box> [path]`            | List a directory |
| `zipbox files cat <box> <path>`           | Print a file     |
| `zipbox files put <box> <local> <remote>` | Upload           |
| `zipbox files get <box> <remote> [local]` | Download         |
| `zipbox files mkdir <box> <path>`         | Make a directory |
| `zipbox files mv <box> <from> <to>`       | Move or rename   |
| `zipbox files rm <box> <path>`            | Delete           |

Relative remote paths are under `/root/workspace`. `put` reads stdin when `<local>` is `-`, and a `<remote>` ending in `/` keeps the local file name. `get` writes to the remote file's name when `[local]` is omitted, and to stdout when it is `-`.

## Terminal, SSH, previews and logs

| Command                                            | Does                                                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `zipbox shell <box> [--attach <session>]`          | An interactive terminal on the box (reconnects by itself); `--attach` re-joins a session by id |
| `zipbox ssh <box> [--exec]`                        | Prints the `ssh root@<ipv6>` command; `--exec` runs it                                         |
| `zipbox preview <box> <port> [--label <label>]`    | A public HTTPS URL for a port ([Previews](https://zipbox.ai/docs/previews.md))                                     |
| `zipbox preview rm <box> <label>`                  | Remove a preview                                                                               |
| `zipbox logs <box> [--since …] [-n N] [-u <unit>]` | The system journal ([Logs](https://zipbox.ai/docs/logs.md))                                                        |

**SSH** goes directly to the box over IPv6 with the keys you added in **Settings → SSH keys** (or `--ssh-public-key` at create). Your network needs IPv6; if it has none, use `zipbox shell`, which runs over HTTPS. A private box takes SSH only from your tailnet: `ssh root@<name>.zbox.sh` from a tailnet device.

**The desktop.** Every box has a full desktop with a browser, at zipbox.ai in the box's window. From code, the SDKs' `screenshot()` and `desktop_screenshot` on the [MCP server](https://zipbox.ai/docs/mcp.md) capture it ([Desktop](https://zipbox.ai/docs/desktop.md)).

## Tailscale and private boxes

| Command                                                   | Does                                                                 |
| --------------------------------------------------------- | -------------------------------------------------------------------- |
| `zipbox tailscale connect <box> [--auth-key-file <file>]` | Join the box to your tailnet; the key is read from the file or stdin |
| `zipbox tailscale status <box>`                           | The box's tailnet state, addresses, MagicDNS name and key expiry     |
| `zipbox tailscale disconnect <box>`                       | Log the box out of your tailnet                                      |
| `zipbox private on <box>`                                 | Only devices on your tailnet can reach the box                       |
| `zipbox private off <box>`                                | Make it public again                                                 |

```sh
zipbox tailscale connect demo --auth-key-file ./ts.key
pbpaste | zipbox tailscale connect demo
zipbox private on demo
```

**The auth key never goes on the command line**, where shell history, `ps` and CI logs would keep it. `connect` reads it from `--auth-key-file`, or from stdin when no file is given, and seals it on your machine to the box's own key before anything is sent. There is no `--auth-key` flag. With `--private`, `sandbox create` returns once the box is running (a private box is not reachable until it joins), then sends the key from `--tailscale-auth-key-file` if you gave one. Off your tailnet, box commands on a private box (`exec`, `files`, `shell`, `preview`, `logs`) fail fast with `box_private_unreachable`; lifecycle and `tailscale` commands work from anywhere. See [Tailscale and private boxes](https://zipbox.ai/docs/tailscale.md).

## MCP

| Command                    | Does                                                      |
| -------------------------- | --------------------------------------------------------- |
| `zipbox mcp start`         | Serve the Zipbox MCP tools over stdio, with the CLI's key |
| `zipbox mcp init <client>` | Write the MCP config for `windsurf`, `claude` or `codex`  |
| `zipbox mcp config`        | Print a JSON config snippet for any other client          |

## Docs from the terminal

```sh
zipbox docs box-api    # prints https://zipbox.ai/docs/box-api as markdown
zipbox docs            # no slug: prints /llms.txt
```

Any slug from [/llms.txt](https://zipbox.ai/llms.txt) works. Agents in a terminal read docs this way without a browser.

## JSON output

Every command takes `--json` and prints one JSON document with stable field names: the same shapes as the [REST API](https://zipbox.ai/docs/http-api.md) - box rows from `sandbox`, command results `{id, exitCode, stdout, stderr, timedOut}` from `exec` and `run` (collected, then printed once the command exits; `exec --background` prints the command record), file entries `{name, kind, sizeBytes, modifiedAtMs}` from `files ls`. Errors print `{error: {code, status, message, requestId, retryable, retryAfterMs, docsUrl}}` on stderr (`retryAfterMs` only when Zipbox said how long to wait) and exit non-zero.

## Connecting to a box

The CLI connects to a box at the host address the API names, with the box's own name for TLS and `Host`, so a new or resumed box answers as soon as its host serves it, without waiting for its DNS record ([Connecting without DNS](https://zipbox.ai/docs/http-api.md#connecting-without-dns)). Behind an HTTP proxy (`HTTPS_PROXY` or `ALL_PROXY` set) it connects by name instead.

## Errors and exit status

Without `--json`, an error prints its message and code, the request id to quote to support, whether a retry may succeed (and after how long, when Zipbox said), and its docs link, on stderr.

| Exit status       | When                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `0`               | Success                                                                                                                                    |
| The command's own | `exec` and `run`: the remote command's status (`1` when the box could not tell how it ended). `shell`: the shell's. `ssh --exec`: `ssh`'s. |
| `1`               | The CLI itself failed: an error was printed on stderr                                                                                      |

A remote command can exit `1` too, so a script that must tell a failed call from a failed command runs with `--json`: a failed call prints `{error: …}` on stderr, a command prints its result `{id, exitCode, …}` on stdout.

## In CI

```yaml
- run: curl -fsSL https://zipbox.ai/install.sh | sh
- run: zipbox exec ci-runner --cwd app -- git pull
- run: zipbox exec ci-runner --cwd app -- make test
  env:
    ZIPBOX_API_KEY: ${{ secrets.ZIPBOX_API_KEY }}
```

Give CI its own key so you can delete it alone. A full workflow is on [Examples](https://zipbox.ai/docs/examples.md#github-actions).
