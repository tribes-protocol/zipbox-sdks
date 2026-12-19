> Zipbox docs, markdown edition of https://zipbox.ai/docs/mcp
> Every page and section: https://zipbox.ai/llms.txt · everything in one file: https://zipbox.ai/llms-full.txt
> API contract: https://zipbox.ai/openapi.json

# MCP server

Connect Claude, Codex or any MCP client to your boxes - the hosted server at mcp.zipbox.ai, stdio via the CLI, and every tool.

Zipbox runs one hosted MCP server, `https://mcp.zipbox.ai` (streamable HTTP, with an SSE fallback). Any MCP client can connect with **OAuth** - sign in to Zipbox and approve the app - or with a **bearer API key**. Clients that only speak stdio use `zipbox mcp start` from the [CLI](https://zipbox.ai/docs/cli.md), which serves exactly the same tools.

## Connect Claude

**Claude (web, desktop, mobile):** Settings → Connectors → Add custom connector → `https://mcp.zipbox.ai`. Claude opens the Zipbox sign-in; approve it and the tools appear.

**Claude Code:** the [Zipbox plugin](https://zipbox.ai/docs/integrations.md#claude-code) includes this server, with a pane of your boxes and `/zipbox` commands. To add the server alone:

```sh
claude mcp add --transport http zipbox https://mcp.zipbox.ai
# or, with a key instead of OAuth:
claude mcp add --transport http zipbox https://mcp.zipbox.ai \
  --header "Authorization: Bearer zb_..."
```

## Connect Codex

```sh
codex mcp add zipbox --url https://mcp.zipbox.ai
```

Or, with a key, in `~/.codex/config.toml`:

```toml
[mcp_servers.zipbox]
url = "https://mcp.zipbox.ai"
bearer_token_env_var = "ZIPBOX_API_KEY"
```

## Connect Windsurf or any stdio client

```sh
zipbox mcp init windsurf   # writes the client's MCP config
zipbox mcp config          # prints a JSON snippet for any other client
zipbox mcp start           # what the config runs: the same tools over stdio
```

`zipbox mcp start` authenticates with the CLI's key (`zipbox login`, or `ZIPBOX_API_KEY`).

## Tools

Every tool has a title, a one-line description, read-only or destructive hints, and a typed input schema.

| Tool                        | Parameters                                                                             | Hints                 | Does                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------- |
| `list_sandboxes`            | -                                                                                      | read-only             | Your boxes                                                                                     |
| `get_sandbox`               | `id`                                                                                   | read-only             | One box: status, size, resource sample                                                         |
| `create_sandbox`            | `name?`, `tier?` or `machineSize?`, `mailbox?`, `private?`, `ttlSeconds?`, `deleteAt?` |                       | Create a box and wait until it is ready; the result names the `readiness` it ended on          |
| `preview_resize`            | `id`, `tier` or `machineSize`                                                          | read-only             | Get the exact price and restart behavior for this box                                          |
| `resize_sandbox`            | `id` and all confirmation fields below                                                 | destructive           | Submit one approved change                                                                     |
| `fork_sandbox`              | `id`, `name`, `pause?`                                                                 |                       | Fork a box into a new box; returns at once with the new box and its operation                  |
| `pause_sandbox`             | `id`                                                                                   |                       | Pause a box (nothing billed); returns the box once it reads paused                             |
| `resume_sandbox`            | `id`                                                                                   |                       | Resume a paused box (one still stopping, once its pause lands); returns it once ready          |
| `stop_sandbox`              | `id`                                                                                   |                       | Alias of `pause_sandbox`: the same schema and result                                           |
| `start_sandbox`             | `id`                                                                                   |                       | Alias of `resume_sandbox`: the same schema and result                                          |
| `restart_sandbox`           | `id`                                                                                   |                       | Hard-restart a running box                                                                     |
| `cancel_sandbox_transition` | `id`                                                                                   |                       | Cancel the pause, resume, restart, resize or fork in flight: `cleared`, `cancelling` or `none` |
| `delete_sandbox`            | `id`                                                                                   | destructive           | Delete a box, permanently and at once: nothing can be recovered                                |
| `execute_command`           | `id`, `cmd`, `cwd?`, `timeoutMs?`                                                      | destructive           | Run a command; returns exit code and output (capped)                                           |
| `run_code`                  | `id`, `language`, `code`                                                               | destructive           | Run Python, Node or Bash code                                                                  |
| `start_background_command`  | `id`, `cmd`, `cwd?`                                                                    | destructive           | Start a long-running command; returns its id                                                   |
| `get_command_output`        | `id`, `commandId`, `since?`                                                            | read-only             | Output and state of a command, from a cursor                                                   |
| `read_file`                 | `id`, `path`                                                                           | read-only             | A file's contents                                                                              |
| `write_file`                | `id`, `path`, `content`                                                                | destructive           | Write a file                                                                                   |
| `list_files`                | `id`, `path?`                                                                          | read-only             | A directory listing (default `/root/workspace`)                                                |
| `get_file_info`             | `id`, `path`                                                                           | read-only             | Kind, size and modification time                                                               |
| `create_folder`             | `id`, `path`                                                                           |                       | `mkdir`                                                                                        |
| `move_file`                 | `id`, `path`, `destination`                                                            | destructive           | Move or rename                                                                                 |
| `delete_file`               | `id`, `path`                                                                           | destructive           | Delete a file or folder                                                                        |
| `git_clone`                 | `id`, `url`, `path?`, `branch?`                                                        |                       | Clone a repository; uses your connected GitHub account                                         |
| `preview_link`              | `id`, `port`, `label?`                                                                 |                       | A public HTTPS URL for a port ([Previews](https://zipbox.ai/docs/previews.md))                                     |
| `get_logs`                  | `id`, `since?`                                                                         | read-only             | The box's system journal                                                                       |
| `desktop_screenshot`        | `id`                                                                                   | read-only             | A PNG of the box's desktop, returned as an image                                               |
| `tailscale_status`          | `id`                                                                                   | read-only             | The box's tailnet status (`get_sandbox` has `privateMode`)                                     |
| `tailscale_connect_link`    | `id`                                                                                   | read-only             | A link to the box's Settings → Tailscale, where you paste an auth key                          |
| `tailscale_disconnect`      | `id`                                                                                   | destructive           | Log the box out of your tailnet                                                                |
| `set_private_mode`          | `id`, `enabled`                                                                        |                       | Make the box private (tailnet only) or public                                                  |
| `set_sandbox_deadline`      | `id`, `ttlSeconds?`, `deleteAt?`                                                       | destructive           | Set or move the box's delete deadline: the server deletes it at that time                      |
| `clear_sandbox_deadline`    | `id`                                                                                   |                       | Remove the box's delete deadline                                                               |
| `search_docs`               | `query`                                                                                | read-only (see below) | Search these docs                                                                              |
| `read_doc`                  | `slug`                                                                                 | read-only (see below) | One docs page as markdown                                                                      |

**Output cap.** A tool result shows at most 32 KiB of output. `execute_command` returns the command id with its result; `get_command_output` reads the rest from the box, which keeps everything (64 MiB per stream).

**Command state.** `get_command_output` returns once the command exits, its page is full, or 2 seconds pass with no new output. In that last case it reads the command's state from the box (one read, with the SDK's usual retries) and says so: still running, exited with its code, ended with no exit status (its process is gone, as after a restart), or that the box could not be reached.

**Errors.** A failed tool call is a result with `isError: true` whose text is `{error: {code, message, retryable, retryAfterMs, requestId, docsUrl}}`: retry only when `retryable` is true, after `retryAfterMs` when it is set, and quote `requestId` to support. See [Errors](https://zipbox.ai/docs/errors.md).

**Reuse names.** An account holds 250 machine names and a deleted box keeps its name. `create_sandbox` with a new name past that answers `machine_limit_reached`; a model should use a box it already has (`list_sandboxes`) or the name of one it deleted, which `create_sandbox` brings back. See [Machine limit](https://zipbox.ai/docs/machine-limit.md).

**Forks run on their own.** `fork_sandbox` copies a box's files, software and settings into a new box with a new name and identity ([Fork a box](https://zipbox.ai/docs/fork.md)). A running source needs `pause: true`: it pauses for the capture and resumes right after; without it the tool answers `pause_required`. The tool returns once the fork is accepted; follow it with `get_sandbox` on the new box (its `fork` field shows the phase) and cancel it with `cancel_sandbox_transition`. The new box starts public unless `private: true`; a private one the owner connects to their tailnet from the dashboard. A source with machine-scoped credentials answers `requires_interactive`: the owner forks it from the dashboard.

**Nothing stops on a clock.** A command `execute_command` starts has no deadline unless you pass `timeoutMs`; use `start_background_command` for dev servers and watchers.

**A box can delete itself.** `create_sandbox` with `ttlSeconds` (or `deleteAt`, not both) gives the box a delete deadline: the server deletes it at that time, after the conversation has ended too, and bills nothing after it. The delete is permanent: nothing is kept. `set_sandbox_deadline` moves it and `clear_sandbox_deadline` removes it; once it has passed both answer `conflict`. See [Delete deadline](https://zipbox.ai/docs/lifecycle.md#delete-deadline).

## Preview before resizing

`create_sandbox` accepts a compute preset with 20 GB of disk or a complete `machineSize`, for example `{"vcpus":8,"memMib":32768,"diskGb":20}`. On resize, a preset keeps the current disk. See [size limits](https://zipbox.ai/docs/lifecycle.md#create-a-box).

1. Call `preview_resize` with the box ID and exactly one target. Show both sizes and the server's exact hourly and monthly prices, included CPU, extra CPU and disk charges. Never calculate a price. Stop on a no-op.
2. If `restarts` is true, ask the owner to approve the price and restart. Files survive and running programs stop. If `starts` is true, ask “Resize and start this box at this rate? It is not running now and bills once it starts.” If `target.endsAllowance` is true, ask separately to permanently give up grandfathered free disk above 20 GB, even for compute-only changes. Offer to keep the current size.
3. Call `resize_sandbox` with `id` and the [confirmation fields](https://zipbox.ai/docs/http-api.md#preview-and-confirm-a-resize). Copy `target.machineSize` to `machineSize`, `pricingRevision` to `expectedRevision`, `priceVersion` unchanged and `target.monthlyCents` to `expectedMonthlyCents`. After approval, set `confirmRestart` to `restarts` and `acknowledgeAllowance` to the separate allowance decision. Reuse the UUID `requestId` only for an identical retry. A stale preview needs new consent.

## Private boxes and Tailscale

**MCP cannot reach a [private box](https://zipbox.ai/docs/tailscale.md).** A private box answers only to devices on your tailnet. The hosted MCP server runs in Zipbox's cloud and can never join your tailnet, and `zipbox mcp start` only bridges to it, so it fails the same way. On a private box, every tool that talks to the box itself (`execute_command`, `run_code`, the background and output tools, the file tools, `git_clone`, `preview_link`, `get_logs`, `desktop_screenshot`) returns `box_private_unreachable`: "build is private: it can only be reached from devices on your tailnet. Zipbox MCP can't reach it." Lifecycle tools and the Tailscale tools go through the control plane and keep working, so a model can still pause, resume, check and make a private box public again.

**MCP reaches boxes by name.** The hosted server runs in a Cloudflare Worker, which cannot connect to a box's host address with the box's own TLS name, so it does not send `Zipbox-Connect: direct` ([Connecting without DNS](https://zipbox.ai/docs/http-api.md#connecting-without-dns)): a box it creates or resumes reads ready once its DNS record names its host, which after a resume onto another host can take longer than from an SDK.

**No tool takes an auth key.** A key passed to a tool would sit in plain text in the model's transcript and on the MCP server. `tailscale_connect_link` returns the box's **Settings → Tailscale** link instead; paste the key there, where it is sealed in your browser. `fork_sandbox` takes no key either. From code, use an SDK's `tailscale.connect`, which seals on your machine.

## Resources and prompts

| Resource                | Contents                                         |
| ----------------------- | ------------------------------------------------ |
| `zipbox://sandboxes`    | Your boxes, so a model can ground without a call |
| `zipbox://sandbox/{id}` | One box                                          |
| `zipbox://docs/{slug}`  | A docs page as markdown                          |
| `zipbox://skill`        | The Zipbox agent skill                           |

The `onboard_box` prompt walks a model through opening a box and running a command. The server's `instructions` (sent at initialize) tell the model to prefer `search_docs` over prior knowledge, that `execute_command` output is capped with the rest in `get_command_output`, and that nothing stops on a clock.

## Read the docs before signing in

`search_docs` and `read_doc` also run on a second, docs-only endpoint, `https://mcp.zipbox.ai/docs/mcp`, which needs no OAuth or key, so a client can learn how to connect before it connects. `https://mcp.zipbox.ai` itself always asks for sign-in (`401` with an OAuth challenge), docs tools included.

```sh
claude mcp add --transport http zipbox-docs https://mcp.zipbox.ai/docs/mcp
```

## OAuth and removing access

Connecting with OAuth creates an API key named after the app - "Claude (OAuth)", "Codex (OAuth)", or whatever name the client registered - in **Settings → API keys**. Delete that row to disconnect the app: its next call fails with `401` and it asks you to sign in again. Other apps are untouched. Building your own client? See [OAuth](https://zipbox.ai/docs/oauth.md).
