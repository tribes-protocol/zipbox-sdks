> Zipbox docs, markdown edition of https://zipbox.ai/docs/quickstart
> Every page and section: https://zipbox.ai/llms.txt · everything in one file: https://zipbox.ai/llms-full.txt
> API contract: https://zipbox.ai/openapi.json

# Quickstart

An API key, one install line, and ten lines of code that open a box and run a command.

> **Agents:** read [/llms.txt](https://zipbox.ai/llms.txt) for every page and section, or use the `search_docs` tool on `https://mcp.zipbox.ai/docs/mcp` (no sign-in needed). The SDKs move faster than your training data.

## Get an API key

Sign in at [zipbox.ai](https://zipbox.ai/dashboard), open **Settings → API keys**, and press **Add API key** at the top right. It is shown once; copy it and export it:

```sh
export ZIPBOX_API_KEY=zb_...
```

Booting a box needs a credit balance above $0. New accounts get free credits when they add a card.

## Install

#### TypeScript

```sh
npm install @zipbox/sdk
```

#### Python

```sh
pip install zipbox
```

#### Go

```sh
go get github.com/tribes-protocol/zipbox-go
```

#### Rust

```sh
cargo add zipbox tokio --features tokio/full
```

#### CLI

```sh
curl -fsSL https://zipbox.ai/install.sh | sh
```

#### curl

```sh
# Nothing to install. Control plane: https://api.tribes.xyz
```

## Open a box and run a command

`getOrCreate` returns the box with that name, creating it (and waiting until it is ready) the first time. It takes the same options as `create` (`tier` or `machineSize`, `sshPublicKey`, `mailbox`, `private`, `imageUrl`) and applies them only when it creates the box; a box that already has the name comes back as it is.

A box created with an API key (`ZIPBOX_API_KEY`) is a clean Debian machine with `python3`, `node`, `npm`, `git` and `curl`. It runs no coding agent and installs none; install what you need with `exec`, for example `npm install -g @earendil-works/pi-coding-agent`.

#### TypeScript

```ts
import { Zipbox } from '@zipbox/sdk'

const zb = new Zipbox() // reads ZIPBOX_API_KEY
const box = await zb.sandboxes.getOrCreate('quickstart', { tier: 's' })
const result = await box.exec('python3 --version')
console.log(result.exitCode, result.stdout)
```

#### Python

```python
from zipbox import Zipbox

zb = Zipbox()  # reads ZIPBOX_API_KEY
box = zb.sandboxes.get_or_create("quickstart", tier="s")
result = box.exec("python3 --version")
print(result.exit_code, result.stdout)
```

#### Go

```go
package main

import ("context"; "fmt"; "github.com/tribes-protocol/zipbox-go")

func main() {
	ctx := context.Background()
	c := zipbox.New("") // "" reads ZIPBOX_API_KEY
	opts := zipbox.CreateOptions{Tier: "s"}
	box, _ := c.Sandboxes.GetOrCreate(ctx, "quickstart", opts)
	res, _ := box.Exec(ctx, "python3 --version")
	fmt.Println(res.ExitCode, res.Stdout)
}
```

#### Rust

```rust
use zipbox::{CreateOptions, Zipbox};

#[tokio::main]
async fn main() -> Result<(), zipbox::Error> {
    let zb = Zipbox::from_env()?;
    let opts = CreateOptions { tier: Some("s".into()), ..Default::default() };
    let sbx = zb.sandboxes().get_or_create_with("quickstart", opts).await?;
    let res = sbx.exec("python3 --version").await?;
    println!("{:?} {}", res.exit_code, res.stdout);
    Ok(())
}
```

#### CLI

```sh
# create the box and wait until it is ready
zipbox sandbox create --name quickstart
# run a command in it
zipbox exec quickstart -- python3 --version
```

#### curl

```bash
# the key, and "direct": ready as soon as the box serves, with its address
H=(-H "Authorization: Bearer $ZIPBOX_API_KEY" -H "Zipbox-Connect: direct")
# claim a box
ID=$(curl -s -X POST https://api.tribes.xyz/sandbox/identity/claim "${H[@]}" \
  -H "Idempotency-Key: $(uuidgen)" --json '{"name":"quickstart"}' \
  | jq -r .sandboxId)
# repeat these two until "ready" is true
BOX=$(curl -s https://api.tribes.xyz/sandbox/$ID "${H[@]}")
jq .ready <<<"$BOX"
# then take baseUrl and boxToken
BASE=$(jq -r .baseUrl <<<"$BOX") TOKEN=$(jq -r .boxToken <<<"$BOX")
# run a command at the host's address (directIpv4), by the box's name
curl -N "$BASE/exec" -H 'Accept: text/event-stream' \
  --resolve "${BASE#https://}:443:$(jq -r .directIpv4 <<<"$BOX")" \
  -H "Authorization: Bearer $TOKEN" -d '{"cmd":"python3 --version"}'
```

The exit code is a result, not an error: a command that exits `1` returns `exitCode: 1` and raises nothing.

## Pause it when you are done

Nothing pauses a box on a clock. A paused box bills nothing; resuming it brings it back with its files and installed software.

#### TypeScript

```ts
await zb.sandboxes.pause(box.id)
```

#### Python

```python
zb.sandboxes.pause(box.id)
```

#### Go

```go
_, err := c.Sandboxes.Pause(ctx, box.ID)
```

#### Rust

```rust
zb.sandboxes().pause(sbx.id()).await?;
```

#### CLI

```sh
zipbox sandbox pause quickstart
```

#### curl

```sh
curl -X POST https://api.tribes.xyz/sandbox/$ID/pause -H "$AUTH"
```

## Next

- Run code, stream output, re-attach to a background command: [Run commands](https://zipbox.ai/docs/commands.md).
- Write and read files: [Files](https://zipbox.ai/docs/files.md).
- Put a dev server on a public URL: [Previews](https://zipbox.ai/docs/previews.md).
- Let Claude or Codex drive the box: [MCP server](https://zipbox.ai/docs/mcp.md).
- The full method list for your language: [TypeScript](https://zipbox.ai/docs/sdk-ts.md), [Python](https://zipbox.ai/docs/sdk-python.md), [Go](https://zipbox.ai/docs/sdk-go.md), [Rust](https://zipbox.ai/docs/sdk-rust.md).
