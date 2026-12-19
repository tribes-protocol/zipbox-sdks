> Zipbox docs, markdown edition of https://zipbox.ai/docs/previews
> Every page and section: https://zipbox.ai/llms.txt · everything in one file: https://zipbox.ai/llms-full.txt
> API contract: https://zipbox.ai/openapi.json

# Previews

Give any port on a box an HTTPS URL - preview(port), the URL shape, who can open it, remove.

A preview is an HTTPS URL for a port on your box. Start a dev server on port 4000, call `preview.create(4000)`, and receive `https://p4000--<name>.zbox.sh`, usually within a few seconds.

## Create a preview

`create(port, { label })` runs the box's own `tribes-caddy add <label>.<box host> 127.0.0.1:<port> --no-wait --preview` and returns the URL the box answers with. The label defaults to `p<port>`.

- **A public box** serves the preview at `https://<label>--<name>.zbox.sh`, one label under `zbox.sh`, like the box's terminal (`box--<name>`). Its host already holds a certificate for that whole domain, so no certificate is ordered. The control plane publishes the name's DNS record, pointed at the box's host, and the call returns once public DNS answers it: Cloudflare takes about 5 seconds to serve a new name.
- **A private box** serves it at `https://<label>.<name>.zbox.sh` with its own certificate, on your tailnet only. The first preview requests that certificate, and the call returns once it is installed and HTTPS works.

While a preview is pending the SDKs repeat the same call, honoring the delay the box asks for, with capped exponential backoff, jitter and no attempt ceiling. A pending attempt returns no URL; repeating the same label resumes the same preview. Nothing here blocks boot or the box's terminal, IDE or desktop. Ports 3000 and 3001 are reserved for the platform IDE and desktop.

#### TypeScript

```ts
await box.execBackground('npx vite --port 4000 --host 127.0.0.1')
const preview = await box.preview.create(4000, { label: 'web' })
console.log(preview.url) // https://web--demo.zbox.sh
```

#### Python

```python
box.exec_background("npx vite --port 4000 --host 127.0.0.1")
preview = box.preview.create(4000, label="web")
print(preview.url)  # https://web--demo.zbox.sh
```

#### Go

```go
_, _ = box.ExecBackground(ctx, "npx vite --port 4000 --host 127.0.0.1")
preview, err := box.Preview.Create(ctx, 4000, "web")
fmt.Println(preview.URL)
```

#### Rust

```rust
sbx.exec_background("npx vite --port 4000 --host 127.0.0.1").await?;
let preview = sbx.preview().create(4000, Some("web")).await?;
println!("{}", preview.url);
```

#### CLI

```sh
zipbox preview $ID 4000 --label web
```

#### curl

```sh
curl -N -X POST "$BASE/exec" -H "Authorization: Bearer $BOX_TOKEN" \
  -d '{"argv":["tribes-caddy","add","web.demo.zbox.sh",
    "127.0.0.1:4000","--no-wait","--preview"]}'
# exit 75: pending JSON with retryAfterMs; retry this command after that delay.
# exit 0: the last line is {"status":"ready","url":"https://web--demo.zbox.sh"}
```

## URL shape

- **Public box:** `https://<label>--<name>.zbox.sh` (`https://web--demo.zbox.sh`). It always uses the box's chosen name, including right after `create` returns while the box still answers on a temporary name.
- **Private box:** `https://<label>.<name>.zbox.sh` (`https://web.demo.zbox.sh`).

A box that has run without a restart since before platform previews serves the private form, with its own certificate, until its next restart. The SDKs return whichever URL the box serves.

A label is one DNS label: lower case letters, digits and single hyphens, never `--`. `box`, `ide`, `vnc`, `tunnel`, `hs`, `derp`, `stun` and `xn` are reserved. On a public box `<label>--<name>` must fit in 63 characters; the default `p<port>` always does. Each label is one site; creating the same label again points it at the new port. A public box holds up to 10 previews. At 10, a new label is refused at once with a `conflict` error and nothing is created; a label the box already holds still works. Free a slot with `preview.remove(label)` (`zipbox preview rm <box> <label>`), then create the new one.

Your own sites under `<name>.zbox.sh` (`tribes-caddy add app.demo.zbox.sh …` without `--preview`) still use the box's own certificate, as before.

## Who can open a preview

A preview has no sign-in in front of it, so who can open it is decided by the box:

- **A public box:** anyone with the URL. That matches how sites you serve from the box with `tribes-caddy` have always worked. Don't preview something you would not put on the internet.
- **A [private box](https://zipbox.ai/docs/tailscale.md):** only devices on your tailnet. Its DNS points at the box's tailnet address, and the box serves it with its own certificate. Off your tailnet it does not answer. A public preview stops answering the moment the box goes private.

Signed previews are not in this version ([Errors and limits](https://zipbox.ai/docs/errors.md#out-of-v1)).

Bind your dev server to `127.0.0.1`; Caddy proxies to it, so it never needs to listen publicly.

## Remove a preview

#### TypeScript

```ts
await box.preview.remove('web')
```

#### Python

```python
box.preview.remove("web")
```

#### Go

```go
err = box.Preview.Remove(ctx, "web")
```

#### Rust

```rust
sbx.preview().remove("web").await?;
```

#### CLI

```sh
zipbox preview rm $ID web
```

#### curl

```sh
curl -N -X POST "$BASE/exec" -H "Authorization: Bearer $BOX_TOKEN" \
  -d '{"argv":["tribes-caddy","rm","web.demo.zbox.sh","--preview"]}'
```

Removing a preview deletes its DNS record too. Deleting the box removes all of them. `tribes-caddy list` (via `exec`) shows every site the box serves. A Caddy reload drops open websockets for about a second, including PTYs; they reconnect by themselves.
