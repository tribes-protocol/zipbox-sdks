# SDK conformance suite

One set of fixtures, four SDKs. Every SDK (`sdks/typescript`, `sdks/python`, `sdks/go`,
`sdks/rust`) runs every file in `fixtures/` against a local mock server in its own test
suite. A fixture that one SDK passes and another fails is a bug in the failing SDK.

The wire contract itself is `packages/public-api-contract/openapi.json` (served at
`https://zipbox.ai/openapi.json`). These fixtures pin the client behaviour that an
OpenAPI document cannot: token caching, 401 recovery, retries, path resolution, SSE
collection and error mapping.

## Fixture shape

```json
{
  "name": "exec_streams_and_collects",
  "description": "…",
  "call": { "op": "sandbox.exec", "args": { "id": "sbx_1", "cmd": "…" } },
  "exchanges": [{ "request": { … }, "response": { … } }],
  "expect": { "result": { … } } // or { "error": { "code": "…", "status": 404 } }
}
```

- `call.op` is an SDK-agnostic operation name (table below). The runner maps it to the
  SDK's own method and passes `args` in that language's idiom.
- `exchanges` are served **in order**. The mock server fails the test when a request
  arrives that does not match the next exchange, and when the call finishes with
  exchanges left unserved.
- `expect.result` is a **subset** match against the SDK's return value converted to
  JSON (camelCase keys; a Python/Go/Rust runner converts its own field names). `null`
  means the call returns nothing. `{"length": n, "items": [...]}` matches a list: its
  length, and each item as a subset at the same index. `{"text": "…"}` matches a
  string or bytes result decoded as UTF-8.
- `expect.error` is a subset match against the raised error: `code` (the public
  error code), `status` (HTTP status, when there was one), `requestId`, `docsUrl`,
  `retryable`.

### Matching a request

| Field      | Rule                                                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `method`   | Exact.                                                                                                                                |
| `path`     | Path plus query string, exact. Query parameters are percent-encoded (`/` → `%2F`).                                                    |
| `headers`  | Each listed header must be present (names lower-case) with this value. `{{ANY}}` = any non-empty value. Unlisted headers are ignored. |
| `body`     | JSON body, deep-equal after parsing. Absent = not checked.                                                                            |
| `bodyText` | Raw body, exact string. Absent = not checked.                                                                                         |

Inside `body`, the string `{{ANY}}` matches any non-null value at that position. It stands in for
values a client generates fresh on every call, such as a sealed envelope.

### Serving a response

`status`, optional `headers`, and either `body` (serialized as JSON with
`content-type: application/json`) or `bodyText` (sent verbatim, with the listed
`content-type`).

### Placeholders

| Placeholder | Replaced with                                                                                                                                                                                                                           |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{{BASE}}`  | The mock server's origin, e.g. `http://127.0.0.1:43123`. Control plane and box are the same server: box routes (`/exec`, `/files`, …) and control-plane routes (`/sandbox`, `/account`, `/billing`) never collide.                      |
| `{{HOST}}`  | The hostname of `{{BASE}}` (no port).                                                                                                                                                                                                   |
| `{{PORT}}`  | The port of `{{BASE}}`.                                                                                                                                                                                                                 |
| `{{ANY}}`   | Header matching only: any non-empty value.                                                                                                                                                                                              |
| `{{SAME}}`  | Header matching only: the same non-empty value this header carried on the fixture's previous request (a retry that must reuse its `Idempotency-Key`).                                                                                   |
| `{{DEAD}}`  | An origin no box answers on, e.g. `http://127.0.0.1:43124`: a port the runner bound and closed before the fixture runs, so every dial is refused and the request never leaves the client. Stands in for a box `baseUrl` that has moved. |

Runners construct the client with `apiKey = "zb_" + "T" * 43` and
`baseUrl = {{BASE}}`, with retry backoff and create polling shortened so the suite runs
in milliseconds (the delays are configuration, never skipped logic).

## Operations

| `op`                         | Args                                                                                              | Behaviour pinned                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sandboxes.list`             | —                                                                                                 | `GET /sandbox`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `sandboxes.get`              | `id`                                                                                              | `GET /sandbox/:id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `sandboxes.create`           | `name?`, `tier?`, `sshPublicKey?`, `mailbox?`, `imageUrl?`, `deleteAt?`, `ttlSeconds?`            | `POST /sandbox/identity/claim` with an `Idempotency-Key`. An answer that is ready (`readiness` `ready`, or `ready: true` without it) with a `baseUrl` returns at once and its `boxToken` is the one box calls use; otherwise it waits on the box as `sandboxes.waitReady` does. The delete-deadline fields go on the claim body only when given: `deleteAt` (the runner passes the language's native date) as ISO 8601 in UTC with milliseconds, as JavaScript's `toISOString` writes it; `ttlSeconds` as given. No client clock arithmetic and no both-or-neither check: the server answers `invalid_request`                                                                                                                                                        |
| `sandboxes.getOrCreate`      | `name`, `tier?`, `sshPublicKey?`, `mailbox?`, `private?`, `imageUrl?`, `deleteAt?`, `ttlSeconds?` | `GET /sandbox`; a `paused` or `stopping` box is resumed as `sandboxes.resume` sends it (a resume answered ready returns at once), then waited on as `sandboxes.waitReady` does; a missing name is created with the options; an existing box is returned as it is (the options apply only on create: no `PUT /sandbox/:id/deadline` is sent for it). A resume that answers `conflict` while the box reads `provisioning` or `running` (another caller resumed it) goes on to the wait, and one that answers `not_found` (the name was mid-delete) creates the name                                                                                                                                                                                                     |
| `sandboxes.waitReady`        | `id`                                                                                              | `GET /sandbox/:id/wait?until=ready` (rule 11): returns on `ready` or `awaits_tailnet`, raises on the rest, asks again at once while a held answer is `settling`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `sandboxes.pause`            | `id`                                                                                              | `POST /sandbox/:id/pause` → the box. A `200` (or any answer whose `readiness` is `paused`) returns at once; otherwise it waits with `GET /sandbox/:id/wait?until=paused` (rule 11). A box that reads `ready` or `awaits_tailnet` in that wait (the Pause was cancelled or refused), or `start_failed`, `deleting` or `gone`, raises `conflict`, not retryable                                                                                                                                                                                                                                                                                                                                                                                                         |
| `sandboxes.resume`           | `id`                                                                                              | `POST /sandbox/:id/resume` → the box. On `conflict` while the box reads `stopping`, re-read `GET /sandbox/:id` with backoff, then resume once it reads `paused`; a box that comes out of that wait `provisioning` or `running` is not resumed again. An answer whose `readiness` is `ready` returns at once; otherwise it waits as `sandboxes.waitReady` does                                                                                                                                                                                                                                                                                                                                                                                                         |
| `sandboxes.stop`             | `id`                                                                                              | Alias of `sandboxes.pause`: the same request and result (`sandboxes_stop_is_pause.json` mirrors `sandboxes_pause.json`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `sandboxes.start`            | `id`                                                                                              | Alias of `sandboxes.resume`: the same request and result (`sandboxes_start_is_resume.json` mirrors `sandboxes_resume.json`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `sandboxes.restart`          | `id`                                                                                              | `POST /sandbox/:id/reset`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `sandboxes.cancelTransition` | `id`                                                                                              | `POST /sandbox/:id/transition/cancel` → the outcome as a string (`cleared` / `cancelling` / `none`); a 409 (past the point of no return) raises `conflict` with the server's reason, not retried                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `sandboxes.fork`             | `id`, `name`, `sourcePolicy`, `private?`, `tailscaleAuthKey?`, `wait?`                            | `POST /sandbox/:id/fork` with an `Idempotency-Key` and a body of exactly `{name, sourcePolicy}`, plus `private: true` only when `private` is true (absent = the child starts public, whatever the source's privacy; never `private: false`; the Tailscale key never leaves the client); a retry reuses the same key. With `wait` (default on), then waits on the child as `sandboxes.waitReady` does (rule 11); a `not_found` child reads `GET /sandbox/:childId/fork` once: its error (`conflict` if unknown/cancelled) or a retryable read's error. With `tailscaleAuthKey`, then connects the child as `tailscale.connect` does. `wait: false` returns the accepted child without reading it; with a `tailscaleAuthKey` it is `invalid_request` before any request |
| `sandboxes.getFork`          | `id` (the child)                                                                                  | `GET /sandbox/:id/fork` → the fork projection                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `sandboxes.setTier`          | `id`, `tier`                                                                                      | `POST /sandbox/:id/tier`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `sandboxes.delete`           | `id`, `wait?`                                                                                     | `DELETE /sandbox/:id`, no body: the delete is permanent and immediate. A `200` (or any answer whose `readiness` is not `deleting`) returns nothing at once. A `202` with `readiness: deleting` waits with `GET /sandbox/:id/wait?until=gone` (rule 11): `gone` or a `404` returns nothing, `deleting` is asked again at once, `settling` and a retryable error wait on the poll backoff, and anything else (the delete did not take effect) raises `conflict`, not retryable. `wait: false` returns on the `202` without reading the wait                                                                                                                                                                                                                             |
| `sandbox.exec`               | `id`, `cmd`                                                                                       | Box token fetched lazily and cached; `POST /exec` SSE collected to `{id, exitCode, stdout, stderr}`; a request that never reached the box re-reads the box and retries on its new `baseUrl` (rule 2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `sandbox.execBackground`     | `id`, `cmd`                                                                                       | `POST /exec` with `background: true` → the command record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `commands.events`            | `id`, `commandId`, `since?`                                                                       | `GET /exec/:id/events?since=` → `{events: [{type, cursor, …payload}]}`; a stream that ends without `exit` re-attaches from the last cursor                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `commands.closeStdin`        | `id`, `commandId`                                                                                 | `POST /exec/:id/stdin?close=1`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `commands.signal`            | `id`, `commandId`, `signal`                                                                       | `POST /exec/:id/signal`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `files.read`                 | `id`, `path`                                                                                      | `GET /files/download?path=`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `files.write`                | `id`, `path`, `content`                                                                           | `POST /files/write?dir=&name=`, raw body                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `files.list`                 | `id`, `path`                                                                                      | `GET /files?path=` → the entries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `files.stat`                 | `id`, `path`                                                                                      | Lists the parent, returns the entry (`not_found` if absent)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `files.mkdir`                | `id`, `path`                                                                                      | `POST /files/mutate` `{action: mkdir}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `files.move`                 | `id`, `path`, `destination`                                                                       | `POST /files/mutate` `{action: move}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `files.copy`                 | `id`, `path`, `destination`                                                                       | `POST /files/mutate` `{action: copy}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `files.delete`               | `id`, `path`                                                                                      | `POST /files/mutate` `{action: delete}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `preview.create`             | `id`, `port`, `label?`                                                                            | Exec `tribes-caddy add <label>.<box host> 127.0.0.1:<port>`; returns `{url}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `sandbox.logs`               | `id`, `since?`, `lines?`, `unit?`                                                                 | Exec `journalctl -o short-iso --no-pager [--since S] [-n N] [-u U]`; returns its stdout as `{text}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `account.balance`            | —                                                                                                 | `GET /billing/summary`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `account.whoami`             | —                                                                                                 | `GET /account/whoami`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `sandbox.setPrivate`         | `id`, `enabled`                                                                                   | `PUT /sandbox/:id/private` `{enabled}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `sandbox.setDeadline`        | `id`, `deleteAt?`, `ttlSeconds?`                                                                  | `PUT /sandbox/:id/deadline` with only the fields given (`deleteAt` as on `sandboxes.create`) → `{deleteAt}`; a 409 (the deadline has passed) raises `conflict`, not retried                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `sandbox.clearDeadline`      | `id`                                                                                              | `DELETE /sandbox/:id/deadline`, no body → `{deleteAt: null}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `tailscale.status`           | `id`                                                                                              | `GET /sandbox/:id/tailscale` → the `tailscale` field (`null` when the box never joined)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `tailscale.connect`          | `id`, `authKey`                                                                                   | `GET /sandbox/:id` for `agentPublicKey`, seal locally, `PUT /sandbox/:id/tailscale` `{envelope, agentPublicKey}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `tailscale.disconnect`       | `id`                                                                                              | `DELETE /sandbox/:id/tailscale`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

`sandboxes.create` also takes `private?`. A `403 machine_limit_reached` from `sandboxes.create`
(the account already holds 250 machine names) raises that code, never `forbidden`, and is not
retried. A fork's `409 pause_required`, `409 name_taken` and `403 requires_interactive` likewise
raise their own codes and are not retried. `sandbox.*` and `tailscale.*` ops run on the handle
`zb.sandbox(id)`.

## Client rules every SDK implements

1. **Auth.** `Authorization: Bearer <apiKey>` on the control plane; the key comes from
   the constructor or `ZIPBOX_API_KEY`. The control plane URL comes from the
   constructor, `ZIPBOX_API_URL`, or the default `https://api.tribes.xyz`.
2. **Box token.** Fetched from `GET /sandbox/:id` on first use of a box, cached per box
   id for the client's lifetime. A box answering 401 re-fetches the detail **once** and
   retries the request once; a second 401 raises `unauthorized` with `retryable: true`
   (a deleted key fails the re-fetch itself, at the control plane, so this one is a live
   key the box has not received yet). A box whose detail is not `ready` raises
   `box_not_running` without calling the box. A box's `baseUrl` is not permanent: a
   created box answers on its boot address first and moves once, to `box--<name>`. A box
   request that fails before anything was sent (refused or failed connect, DNS, a TLS
   handshake that fails or ends early) waits one rung of the unsent ladder (base 500 ms,
   factor 2, cap 30 s, jitter), drops the cached box, runs the rule 11 wait, and retries on
   the `baseUrl` and token that wait returned, with no attempt ceiling. The wait's verdict
   ends it: `paused`, `start_failed`, `deleting` and `gone` raise the wait's own error. The
   ladder grows across these re-reads and resets only when the box answers a request.
3. **Errors.** A body shaped `{error: {code, …}}` is the envelope: raise its `code`,
   `message`, `requestId`, `retryable`, `retryAfterMs`, `docsUrl`. Any other non-2xx
   (box routes answer `{error: "<message>"}`) maps by status: 400/413/422
   `invalid_request`, 401 `unauthorized`, 402 `insufficient_credits`, 403 `forbidden`,
   404 `not_found`, 409 `conflict`, 429 `rate_limited`, 502 `box_not_running`, other
   5xx `unavailable`. `docsUrl` is always `https://zipbox.ai/docs/errors#<code>`.
4. **Retries.** One rule: an error whose `retryable` is true is retried on GET requests
   and on `create` and `fork` (each carries one `Idempotency-Key` per call, reused on
   every retry), up to `maxRetries` (default 3). By code, `rate_limited`, `unavailable`
   and `box_not_running` are retryable; the envelope's own `retryable` overrides that,
   and a code the SDK does not know maps by status. The delay is `Retry-After` when the
   response has one, else the envelope's `retryAfterMs`, else exponential backoff with
   jitter. Nothing else is retried, except a request that was never sent: a control-plane
   request retries it in place on the unsent ladder, a box request re-reads the box first
   (rule 2). A follower (`commands.events`) and a wait (rule 11) never retry sooner than
   that hint either.
5. **Exit codes are results.** `exec` returns a non-zero `exitCode`; it never raises for it.
6. **Paths.** A path that does not start with `/` is joined to `/root/workspace`.
7. **No timeouts by default.** No SDK sets a request or exec deadline unless the caller
   passes one. A box runs until someone stops it.
8. **PTY reconnect.** A PTY socket that drops reconnects with exponential backoff
   (cap 30 s, jitter) and no attempt ceiling; the ladder resets only when a frame is
   received. It re-attaches the same session id with the same `clientId` and `resume=1`.
   The first connection waits on the same ladder while the box gives no answer (a failed
   connect, TLS handshake or upgrade) or still answers 401 after the token re-read
   succeeded (a live key the box has not received yet). A dial that is refused or fails
   before the upgrade drops the cached box and re-reads it with the rule 11 wait before the
   next attempt, so a PTY follows a box whose `baseUrl` moved. A PTY ends only on an
   answered verdict: the control plane refusing the key, or the box or session gone.
9. **Box envelopes.** A credential the box consumes (a Tailscale auth key) is sealed on the
   caller's machine to the box's `agentPublicKey` and never sent in the clear. The scheme is
   P-256 ECDH → HKDF-SHA256 (empty salt, `info` = `zipbox-tailscale-v1|<sandbox id>`, 32 bytes)
   → AES-256-GCM (12-byte iv, ciphertext with the 16-byte tag appended), every field base64url
   without padding. The key is read with `GET /sandbox/:id` right before sealing (a claim
   re-mints it); a box without one, or not `provisioning`/`running`, raises `box_not_running`
   without a request. A `409 box_key_changed` re-reads the key and re-seals **once**. The auth
   key is never logged, never stored, and never part of an error message.
10. **Private boxes.** `create` with `private: true` returns once the box is `running` with an
    `agentPublicKey`; it is not `ready` until it joins a tailnet. A box-direct call on a box whose
    row says `privateMode: true` first probes `GET <baseUrl>/challenge` with a 5 s deadline. Any
    HTTP answer counts as reachable, and so does a failed TLS handshake (the box answered; its
    certificate is what is missing, and the box call itself waits that out); success is cached
    per box. A connection that was never made within the deadline raises
    `box_private_unreachable` instead of hanging. Lifecycle calls go to the control plane and
    always work.
11. **Readiness.** A wait (`create`, `getOrCreate`, `waitReady`, `fork`, `resume`, and `pause`
    for `paused`) reads `readiness` from `GET /sandbox/:id/wait?until=ready|paused`. The server
    holds that request until the box reaches `until`, cannot reach it by itself, or the
    server's hold limit passes, and always answers the box's detail; a held answer that is
    still `settling` is asked again at once, with no deadline. For `ready`: `ready` returns;
    `awaits_tailnet` returns (rule 10); `paused` raises `box_not_running`, `start_failed`
    raises `start_failed`, and `deleting` and `gone` raise `conflict`, all with
    `retryable: false`. For `paused`: `paused` returns; anything but `settling` raises
    `conflict`, `retryable: false`. `delete` waits the same way with `until=gone` after a `202`
    (see `sandboxes.delete`), where a `404` means gone. A read that fails with a retryable error waits on the poll
    backoff (1 s growing by 1.25× to 10 s, with jitter) and never ends the wait. A `404` from
    `/wait` is an API that predates it: the wait reads `GET /sandbox/:id` once; a `404` there
    raises `not_found`, a `200` falls back to re-reading `GET /sandbox/:id` on the poll
    backoff with the same verdicts. Public statuses are `provisioning`, `running`, `stopping`,
    `paused`, `deleting` and `destroyed`. A row
    without `readiness` (an older control plane) falls back to the rule before it: `ready`
    returns, a private box running with its key returns, `destroyed` and
    `deleting` raise `conflict`, anything else keeps reading. A box call on a
    detail that is not `ready` raises `tailnet_not_connected` (`retryable: false`) for
    `awaits_tailnet`, else `box_not_running`, retryable only when `readiness` is `settling`
    (without `readiness`: only while `provisioning` or `running`). Every lifecycle call drops
    the box's cached token; a detail that is `ready` (a lifecycle answer, a `/wait` answer, a
    create answer) caches it again, and every read that is not `ready` drops it.
12. **Pre-connect on resume.** Every ready detail also records the box's origin as its _last
    known origin_, which a lifecycle call does not drop. `resume` (and `start`), while its
    `POST /sandbox/:id/resume` is in flight, opens a connection to that origin on the client's
    own pool: one `GET <origin>/healthz` with no `Authorization`, its body read so the
    connection goes back to the pool, so the first box call after the resume skips the TCP
    and TLS round trips (the box's host terminates TLS and serves while the box is paused).
    It is never waited for, never retried and has no timer. None is sent for a private box
    or a box this client never saw ready. A resume that fails, or that answers a different
    `baseUrl` (a name cutover, private mode), drops it, and the box is reached the normal
    way. Not a fixture: the fixtures serve one ordered conversation and cannot express a
    request racing another; each SDK unit-tests it (`preconnect` in its test suite).
13. **Streamed create.** `create` sends `Accept: application/x-ndjson, application/json`.
    A control plane that streams answers `200 application/x-ndjson` once the box is placed:
    a first line `{"type":"placed","sandboxId","baseUrl"}`, sent the moment the placement
    commits, and a last line `{"type":"answer","status","headers","body"}`, the answer it
    would have given unstreamed. The `placed` line is informational: the SDK MUST NOT resolve
    or connect to its `baseUrl` before the final answer. That origin is handed out before its
    DNS record is known to exist, and an early lookup caches the wrong answer: the zone's
    black-hole wildcard (`*.zbox.sh` answers `192.0.2.1` / `100::` for a name with no
    record) or the NXDOMAIN, for the zone's 1800 s SOA minimum. The box's origin is the
    `baseUrl` of the final answer. The `answer` line is read as the
    response it stands for: its `status`, `headers` (`Retry-After`, `X-Request-Id`,
    `Server-Timing`) and JSON `body` go through the same success, error and retry rules as an
    unstreamed answer. Any other response (every refusal, a replayed create, a server that
    does not stream) is read as it is. A stream that ends before its `answer` line is a
    retryable `unavailable`, like a dropped connection: the retry sends the same
    `Idempotency-Key` and gets the same box. Fixtures `sandboxes_create_streamed` and
    `sandboxes_create_streamed_error` cover the reading (their placed origin is `{{DEAD}}`,
    so a connection to it would never reach the mock); each SDK unit-tests that nothing
    reaches the placed origin (`claimstream` / `claim_stream` in its test suite).

14. **Direct dial.** Every client has a `directConnect` option, on by default. With it on, the
    SDK sends `Zipbox-Connect: direct` on every control-plane request when it owns the transport
    (Go: a nil or `*http.Transport` transport; Rust: no `.http_client()`; Python: no
    `http_client`; TypeScript: neither `fetch` nor `WebSocket` passed), no proxy applies
    (`HTTPS_PROXY` or `ALL_PROXY` set, either case; Python reads `urllib.request.getproxies()`,
    which adds the macOS and Windows system proxy its HTTP client follows) and the runtime can
    dial an address (TypeScript: Node only, and only once `undici` has loaded, which it cannot
    in a bundle that left it out; Bun, Deno and Workers send nothing). Otherwise it sends
    nothing and behaves exactly as without the option: a client that cannot dial an address
    must never ask for one, because the API then answers `ready` before the name resolves. The API then answers `ready` as soon as
    the host serves the box, without waiting for the public DNS record, and adds `directIpv4`.
    A detail that carries `directIpv4` caches it with the box's origin and token (same cache,
    same invalidation), and every box request, probe, pre-connect and PTY to that origin
    connects to that address on the origin's port, with the TLS server name, the certificate
    check and `Host` still the origin's host. A detail without it (an older API, a private box)
    resolves the name as before. The unsent ladder, the re-read and the retry are unchanged; a
    re-read refreshes the address. Fixture `box_direct_dial` dials `box--direct.invalid`, a name
    no resolver answers, through its `directIpv4`; `box_direct_absent_resolves_name` reaches a
    box by name when the detail has no address. Each SDK unit-tests the handshake against a
    throwaway CA (the server name is the box's host, the chain is verified against it, and a
    certificate for another name fails) for HTTP and the PTY, and that no header is sent with
    the option off, a proxy set or an injected client (TypeScript also: `undici` that cannot
    be loaded sends no header and reaches the box by name).

## Box envelope vector

`vectors/box_envelope.json` is a fixed-ephemeral-key vector. Every SDK seals its `plaintext` to
`recipient.agentPublicKey` under `info` with `ephemeral.privateKeyHex` and `iv` in place of
fresh randomness, and must reproduce `envelope` byte for byte. It also opens `envelope` with the
recipient key (a round trip through the same construction as the microvmd opener) and must fail
to open it under `wrongInfo`. `apps/microvmd/test/helpers/BoxEnvelopeVector.test.ts` opens the
same vector with the real guest opener, so a vector that drifts from the box fails CI there too.
