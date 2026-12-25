# Running llacer in a container

The reference setup is still the home PC ([remote-access.md](remote-access.md)). The container
image is for anyone who would rather run `llacer serve` on a server, a NAS or a cloud host. It's
the same server with the same sign-in rules, packaged with the web app already built.

## The image

```bash
docker build -t llacer .
```

- `node:24-slim`. The first stage builds `web/`. The second installs the server's runtime
  dependencies (`npm ci --omit=dev`) and copies `src/`, `bin/`, `skills/` and the built
  `web/dist`. Node 24 runs the TypeScript directly, so the server needs no build step.
- It runs as the image's `node` user, not root.
- The entry point is `vault` (`node src/cli/llacer.ts`). The default command is `serve --no-open`.
  Node's `ExperimentalWarning` (the passkey library uses Web Crypto features Node still marks
  experimental) is turned off, so stderr carries only real errors.
- One volume, `/data`, holds everything llacer keeps:

  | Path | Setting | What |
  |---|---|---|
  | `/data/vault` | `LLACER_VAULT` | The vault. |
  | `/data/app` | `LLACER_DATA` | The app folder: passkeys, sign-ins, the unlock log, the browser sign-in code, `server.json`. |

  The search index is a cache, so it stays on the container's own disk and is rebuilt at start.
  SQLite doesn't belong on a network share such as Azure Files.
- `PORT=8080` and `LLACER_LOG_FORMAT=json` (one JSON object per line on stdout).
- `HEALTHCHECK` calls `/healthz` (below) every 30 seconds.
- `.dockerignore` keeps `.env`, `*.pem`, `*.key`, `.git`, `.claude`, `node_modules`, `test/` and
  `docs/` out of the build context.
- Claude Code (`@anthropic-ai/claude-code`) is installed at a pinned version
  (`CLAUDE_CODE_VERSION`, a build argument), with its auto-updater off. Rebuild the image to
  update it.
- The image bakes in no token, no API key and no remote-access settings. You set them when you
  run it.

## First run: the vault

`llacer init` asks for the passphrase on a terminal, so run it once, interactively, against the
volume:

```bash
docker run -it --rm -v llacer-data:/data llacer init
```

You can also copy an existing vault into the volume. The private tier's key file
(`.llacer/identity.age`) is encrypted with your passphrase, so a copied vault is as safe as the
original.

## Serving it: behind a TLS-ending proxy

In a container, llacer is usually reached through a reverse proxy that holds the certificate and
forwards plain HTTP. Examples are Azure Container Apps' ingress, Caddy, Traefik and nginx. Tell
llacer that's the setup:

```bash
docker run -d --name llacer -p 127.0.0.1:8080:8080 -v llacer-data:/data \
  -e LLACER_PUBLIC_ORIGIN=https://llacer.example.com \
  -e LLACER_BEHIND_PROXY=true \
  -e CLAUDE_CODE_OAUTH_TOKEN \
  llacer
```

`LLACER_BEHIND_PROXY=true` is an explicit opt-in. Without it nothing changes: llacer listens on
127.0.0.1 only, plus HTTPS with its own certificate when `LLACER_TLS_CERT`/`LLACER_TLS_KEY` are
set. With it:

- llacer listens over plain HTTP on `LLACER_LISTEN_HOST` (default `0.0.0.0`, every interface)
  at `PORT`, for the proxy. It needs `LLACER_PUBLIC_ORIGIN` and refuses certificate files (the
  proxy holds the certificate).
- **Who's asking depends on the listener, not on the address.** Everything on the proxy's port
  is treated as another device: it signs in with a passkey, and the launch link's cookie means
  nothing there. That holds even for a connection from 127.0.0.1. A sidecar proxy in the same
  network namespace connects from loopback, and the requests it forwards still come from the
  internet.
- **The host check stays.** Only `Host: <the public name>` is answered (a port in it is fine).
  Anything else gets 403, including `localhost` and `127.0.0.1`.
- **HTTPS only.** Every request must carry `X-Forwarded-Proto: https`, or it gets 403. llacer
  reads the value the nearest proxy added (the last one), so a client can't vouch for itself.
- **`X-Forwarded-For`** is only written to the audit log, as the address the nearest proxy
  reports (the last value). It never decides anything. `X-Forwarded-Host` is ignored.
- **Passkeys and CSRF are unchanged.** Same as the HTTPS listener: the relying-party ID is the
  public name, the session cookie is `__Host-llacer; HttpOnly; Secure; SameSite=Strict`, changes
  need the `x-llacer: 1` header, a remote unlock needs a fresh passkey check, and responses
  carry HSTS.
- **Local-only routes stay local.** `/mcp`, `/worker/*`, `/signin` and `/api/passkeys/link` are 404 on the proxy's
  port. They live on a separate listener at 127.0.0.1 inside the container, on a free port,
  which the built-in worker and the engines use.
- **No connected accounts.** Settings → Research is only on the PC llacer runs on, so a Google account can't be
  connected in a container. `/api/accounts` and `/oauth/callback` are 404 on the proxy's port too.

What the proxy must do:

1. End TLS for the public name and forward to the container's `PORT`.
2. Pass the original `Host` header through (in nginx, `proxy_set_header Host $host;`).
3. Set `X-Forwarded-Proto` to `https`, and append to `X-Forwarded-For`.
4. Not buffer responses: chat replies stream as server-sent events (in nginx, `proxy_buffering off;`).
5. Be the only way in. Publish the container's port to the proxy alone (as with
   `-p 127.0.0.1:8080:8080` above, or a private network), not to the internet. Anyone who reaches
   the port directly can claim to be the proxy. They'd still need a passkey, but the HTTPS
   guarantee would be gone.

A minimal Caddyfile, for example (Caddy passes `Host` through and sets the forwarded headers
itself):

```
llacer.example.com {
  reverse_proxy 127.0.0.1:8080 {
    flush_interval -1
  }
}
```

Then add a passkey from inside the container. `docker exec` gets the container's environment, so
the CLI finds the same app folder:

```bash
docker exec -it llacer node src/cli/llacer.ts passkey add --name "Maya's phone"
```

Open the printed `https://llacer.example.com/enroll#…` link on the phone within 10 minutes.

### Or: llacer's own certificate

If there's no proxy, mount the certificate and key and use the HTTPS listener, as on the PC:

```bash
docker run -d --name llacer -p 8443:8443 -v llacer-data:/data -v /etc/llacer-tls:/tls:ro \
  -e LLACER_PUBLIC_ORIGIN=https://llacer.example.com:8443 \
  -e LLACER_TLS_CERT=/tls/fullchain.pem -e LLACER_TLS_KEY=/tls/privkey.pem \
  llacer
```

The HTTPS listener uses the origin's port, and the `node` user can't bind ports below 1024. So
give the origin a high port, as above, or put a proxy in front for 443. Renewed certificates
are picked up within a few seconds.

## `/healthz`

`GET /healthz` (or `HEAD`) answers `200 {"status":"ok"}`, or `503 {"status":"unavailable"}` when
the vault's folder has gone (an unmounted volume, say). It needs no sign-in. It never says more:
the answer is byte for byte the same whether you're signed in or not, the private tier is locked
or unlocked, and the vault is empty or full. There are no counts, no lock state and no version.

Probes address a container by its IP, so on the proxy and HTTPS listeners `/healthz` skips the
host check. On the PC's 127.0.0.1 listener the host check stays, so a web page can't use DNS
rebinding to find out llacer is running. The image's `HEALTHCHECK` calls
`http://127.0.0.1:$PORT/healthz` from inside the container. If you set `LLACER_LISTEN_HOST` to
one address, override the health check to call that address.

## Logs

With `LLACER_LOG_FORMAT=json` (the image's default), `llacer serve` writes one JSON object per
line to stdout: `time` (UTC, ISO 8601), `level` (`info`, `warn`, `error`), `source` (`server`,
`worker`) and `msg`. Audit events also carry their fields (`event`, `origin`, `ip`, `passkey`,
`minutes`, `reason`):

```json
{"time":"2026-10-08T14:02:11.408Z","level":"info","source":"server","msg":"[llacer] unlock for 5 min (remote, passkey \"Maya's phone\", 203.0.113.7)","event":"unlock","origin":"remote","ip":"203.0.113.7","passkey":"Maya's phone","minutes":5}
```

Logs hold start-up messages, certificate warnings, the audit events (unlock, lock, auto-lock,
refused unlocks, sign-ins, enrollments, sign-outs) and job ids with their mode. They never hold
request paths, vault content, passphrases, cookies or tokens. `unlock.log` in the app folder
keeps the audit events too.

## Chat engines in a container

`llacer serve` runs the chat worker in the same process, as on the PC. In the container:

- **Claude Code, on your subscription, is the norm.** The image includes Claude Code, but no one
  can run /login inside a container. Instead, on any computer where you're signed in to Claude,
  run:

  ```bash
  claude setup-token
  ```

  It prints a token that lasts a year (it needs a Pro, Max, Team or Enterprise plan). Pass it as
  `CLAUDE_CODE_OAUTH_TOKEN` from your host's secret store (`-e CLAUDE_CODE_OAUTH_TOKEN` reads it
  from your shell; on Azure, a secret reference). Chat, including from your phone, then runs on
  your subscription with no API credits and no "Use API credits?" question. llacer passes the
  token to Claude Code and nothing else. When it expires or is revoked, chat turns say so: make a
  new one, update the secret and restart the container. It can be revoked well before the year
  is up: running `claude setup-token` again, signing out of Claude, or revoking sessions on
  claude.ai all do it.
- **The token is yours alone.** It signs in to your Claude account, so use it only for your own
  llacer. Never put it in an image, a repository or a shared config, and don't hand it to anyone
  else. Anthropic doesn't allow routing other people's requests through a Claude subscription,
  so an instance that serves other people must run on API keys (below). Everyone who runs their
  own llacer uses their own token.
- **The API key is the fallback.** With `ANTHROPIC_API_KEY` set and Claude Code unavailable (no
  token, or a rejected one), the first message of each conversation asks "Use API credits for
  this conversation?", and a yes runs the rest of that conversation on the API. The rules are
  the same as on the PC; see [configuration.md](configuration.md#chat-engines). Pass the key the
  same way as the token, never in the image. Setting both is fine: Claude Code is always
  preferred.
- **With neither,** chat turns end with how to sign Claude Code in. Explore, Projects, unlocking
  and everything else still work. The availability check is `claude --version` and
  `claude auth status`, never a model call.
- **The worker stays inside the container.** `/worker/*` and `/mcp` only listen on the
  container's 127.0.0.1, so a `llacer worker` on another machine can't reach them. There's no
  need for one either: run `llacer serve` without `--no-worker`.
- **Other variables stay out.** llacer removes `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and
  every other `CLAUDE_CODE_*` variable from Claude Code's environment, so the key is never
  billed without asking. Claude Code keeps its settings and session files in the container's
  `/home/node/.claude`, which isn't on the volume. Nothing in it needs to survive a restart.

## One instance

Run exactly one container per vault. The job queue, sign-in challenges, the unlock state and the
API engine's conversation history live in the process's memory. Two instances would each have
their own and would both write the vault. In Azure Container Apps, set the minimum and maximum
replicas to 1. Restarts are fine: passkeys and sign-ins are on the volume, and the private tier
starts locked, as it does on the PC.

## Optional: Azure Container Apps

An outline, not a tested recipe. Hosting llacer in the cloud means the vault lives there too,
which is a different trust decision from the home PC. Read [SECURITY.md](../SECURITY.md#threat-model) first.

1. Push the image to a registry the app can pull from (Azure Container Registry, for example).
2. Create a storage account with an Azure Files share. Add it to the Container Apps environment
   as storage, and mount it at `/data`. The container runs as uid 1000 (`node`), so the mount
   has to be writable by that user. llacer watches the vault for changes, and file events on SMB
   shares are unreliable. A full rescan every 10 minutes catches edits made elsewhere.
3. Create the app with:
   - ingress on target port `8080`, with insecure (HTTP) connections not allowed;
   - minimum and maximum replicas `1`;
   - a custom domain `llacer.example.com` with a managed certificate;
   - environment variables `LLACER_PUBLIC_ORIGIN=https://llacer.example.com` and
     `LLACER_BEHIND_PROXY=true`, and `CLAUDE_CODE_OAUTH_TOKEN` (and optionally `ANTHROPIC_API_KEY`)
     as a secret reference (or from Key Vault).

   The ingress keeps `Host`, sets `X-Forwarded-Proto` and appends `X-Forwarded-For`, which is
   what llacer needs. Its health probes can use `/healthz`.
4. Restrict who can reach it. External ingress is on the internet, guarded only by the passkey
   sign-in. Prefer internal ingress reached over a VPN into the virtual network, or at least IP
   restrictions on the ingress.
5. Run `llacer init` (or copy a vault into the share) and `llacer passkey add` through
   `az containerapp exec`, which opens a shell in the running container.
