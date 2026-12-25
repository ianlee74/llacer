# Remote access

llacer runs on your home PC. This guide sets it up so your phone (or a laptop) can use it from
anywhere, without putting llacer on the internet:

- **A VPN into your home network.** Away from home, the phone connects to your router's
  WireGuard server, in split-tunnel mode: only traffic for the home network goes through it.
- **A name and a real certificate.** `https://llacer.example.com` resolves to the PC's local IP
  address and has a free Let's Encrypt certificate. Passkeys, the microphone and the installable
  app all need HTTPS, and a bare `http://192.168…` address doesn't count.
- **Passkeys** to sign in, added from the PC with a one-time link.
- **A background task** that starts `llacer serve` when you sign in to Windows.

```mermaid
flowchart LR
  P["Phone<br/>(WireGuard on, off home Wi-Fi)"] -- "VPN, home subnet only" --> R["Home router<br/>WireGuard server"]
  R --> PC["PC: llacer serve<br/>https://llacer.example.com (192.168.1.20:443)<br/>http://127.0.0.1:4823"]
  P -. "everything else: straight to the internet" .-> I((Internet))
```

On the PC itself nothing changes: `http://127.0.0.1:4823` keeps working without a certificate
or a passkey, signed in by the link `llacer serve` prints.

Everything below uses `example.com`, the LAN `192.168.1.0/24` with the router at `192.168.1.1`
and the PC at `192.168.1.20`. Use your own.

## What you need

- A domain you control (any registrar), with DNS at a provider that has an API: Cloudflare,
  Route 53, deSEC, DigitalOcean, Gandi, OVH and many more. Only the DNS API is used; no web
  hosting.
- A router that can run a WireGuard server (UniFi, OPNsense, pfSense, OpenWrt, GL.iNet, FRITZ!Box,
  ASUS and others), and a public IP address on it. If your ISP puts you behind CGNAT (no
  public address), use a mesh VPN such as Tailscale instead; the rest of this guide is the same.
- llacer set up and working on the PC (`llacer setup`, `npm run web:build`, `llacer serve`).

## 1. A fixed address for the PC

In the router's DHCP settings, reserve an address for the PC (here `192.168.1.20`), so the name
always points at it.

## 2. A name: `llacer.example.com`

Add a DNS record at your DNS provider:

| Type | Name | Value |
|---|---|---|
| A | `llacer` | `192.168.1.20` |

A public record pointing at a private address is fine: it's useless to anyone outside your
network. Two things to check:

- **DNS-rebinding protection.** Some routers and DNS filters (dnsmasq's `stop-dns-rebind`,
  Pi-hole, many ISP routers) drop public answers that point to private addresses. If
  `nslookup llacer.example.com` on the PC returns nothing, either allow the domain there (for
  dnsmasq: `rebind-domain-ok=/example.com/`) or add the record as a **local DNS entry on the
  router** instead of (or as well as) the public one.
- **Away from home** the phone needs to resolve the name too. With the public record, it already
  does. With a router-only record, set the router as the VPN's DNS server (step 6).

## 3. A certificate (Let's Encrypt, DNS-01)

The DNS-01 challenge proves you own the domain by adding a TXT record through your DNS
provider's API, so nothing on your network has to be reachable from the internet. Use any
standard ACME client and let it renew automatically. Create an API token at your DNS provider
that can edit DNS for `example.com` only.

llacer needs two PEM files: the **certificate with its chain** and the **private key**. It
reads them at start and reloads them within a few seconds whenever the client renews them, so
renewals need no restart.

**Windows: win-acme.** Download [win-acme](https://www.win-acme.com/) and the DNS plugin for your
provider (for example the Cloudflare one), then run as administrator. (win-acme has no plugin for
every provider, name.com for one; use lego below instead.)

```powershell
wacs.exe --source manual --host llacer.example.com `
  --validation cloudflare --cloudflareapitoken <token> `
  --store pemfiles --pemfilespath C:\ProgramData\llacer-tls `
  --accepttos --emailaddress maya@example.com
```

It writes PEM files into `C:\ProgramData\llacer-tls` (the `…-chain.pem` certificate and
`…-key.pem` key; check the folder for the exact names) and installs its own scheduled task that
renews them. Make sure your Windows user can read the folder.

**Any platform: lego** (v5). Download it from the
[lego releases](https://github.com/go-acme/lego/releases); the page lists only some files until
you click **Show all N assets**, and the Windows zips are among the hidden ones. `lego run` both
gets the certificate and renews it: run it daily and it only renews when renewal is due
(`--renew-days 30` to pick the threshold yourself). There is no `renew` command in v5.

```bash
CF_DNS_API_TOKEN=<token> lego run --email maya@example.com --dns cloudflare \
  --domains llacer.example.com --accept-tos --path ~/.lego
# run the same command from a daily cron job to renew
```

Each DNS provider has its own name and settings (`lego dnshelp -c <name>`). On Windows, put the
settings in a file only your user can read, say `C:\ProgramData\llacer-tls\lego.env`:

```
CF_DNS_API_TOKEN=<token>
```

then get the certificate once and schedule the same command daily (PowerShell, as your user):

```powershell
$lego = "C:\Tools\lego\lego.exe"
$legoArgs = "run --email maya@example.com --dns cloudflare --domains llacer.example.com --accept-tos " +
            "--dns.resolvers 1.1.1.1:53,8.8.8.8:53 " +
            "--env-file C:\ProgramData\llacer-tls\lego.env --path C:\ProgramData\llacer-tls"
Start-Process $lego $legoArgs -NoNewWindow -Wait    # first certificate

Register-ScheduledTask -TaskName "llacer cert renew" `
  -Action (New-ScheduledTaskAction -Execute $lego -Argument $legoArgs) `
  -Trigger (New-ScheduledTaskTrigger -Daily -At 3am) `
  -Settings (New-ScheduledTaskSettingsSet -StartWhenAvailable)
```

`--dns.resolvers` matters on Windows: lego can't read the system's DNS servers there and falls
back to Cloudflare's, IPv6 addresses included, so on a PC without IPv6 the propagation check
times out (see Troubleshooting). The task only runs while you're signed in; that's fine, since
llacer itself starts at sign-in (step 5).

Files: `<path>/certificates/llacer.example.com.crt` (the certificate with its chain) and
`llacer.example.com.key`. With the Windows example, step 4's settings become:

```json
  "tls_cert": "C:\\ProgramData\\llacer-tls\\certificates\\llacer.example.com.crt",
  "tls_key": "C:\\ProgramData\\llacer-tls\\certificates\\llacer.example.com.key"
```

**name.com** (lego provider `namedotcom`): create a token under Account Settings → API, and set
`NAMECOM_USERNAME` and `NAMECOM_API_TOKEN`. The username is the account username shown next to
the token, not your email address. If two-step verification is on for the account, also turn on
**Name.com API Access** under Account Settings → Security; until you do, every call fails with
403 "Account Has Two Step Verification Enabled".

**macOS or Linux: certbot** with the DNS plugin for your provider:

```bash
certbot certonly --dns-cloudflare --dns-cloudflare-credentials ~/.secrets/cloudflare.ini -d llacer.example.com
```

Files: `/etc/letsencrypt/live/llacer.example.com/fullchain.pem` and `privkey.pem`; certbot
renews them on its own timer. (Give your user read access to the key.)

## 4. Turn on HTTPS in llacer

Set three settings, as user environment variables or in the app folder's `config.json`
(`%USERPROFILE%\.llacer\config.json` on Windows). The file is easier for the background task:

```json
{
  "public_origin": "https://llacer.example.com",
  "tls_cert": "C:\\ProgramData\\llacer-tls\\llacer.example.com-chain.pem",
  "tls_key": "C:\\ProgramData\\llacer-tls\\llacer.example.com-key.pem"
}
```

Restart `llacer serve`. It now also listens on **port 443 on every network interface**, for the
name `llacer.example.com` only, and prints:

```
Remote: https://llacer.example.com (HTTPS on port 443), signing in with a passkey. Remote unlocks last 5 minutes.
```

If port 443 is taken on the PC, put another port in the origin (`https://llacer.example.com:8443`).

Allow it through Windows Firewall for your home network only (PowerShell as administrator; make
sure your home network's profile is *Private*):

```powershell
New-NetFirewallRule -DisplayName "llacer (HTTPS)" -Direction Inbound -Protocol TCP -LocalPort 443 -Profile Private -Action Allow
```

From the phone, on home Wi-Fi, `https://llacer.example.com` should now show llacer's sign-in page.

## 5. Start llacer when you sign in

```bash
llacer service install
```

This creates a Windows scheduled task, `llacer`, that runs `llacer serve` each time you sign in
to Windows, **as you** (Claude Code's login is yours), never as SYSTEM, in a hidden window, with
no time limit, also on battery. It restarts the server if it crashes. `llacer service status`
shows whether it's running, `llacer service remove` removes it, and the server's output goes to
`%USERPROFILE%\.llacer\service\serve.log`.

It uses the vault from when you installed it (`--vault`) and reads the remote settings from
`config.json`. Run `llacer service install` again after changing the vault or moving the repository.
The PC must be on and signed in; set Windows not to sleep while plugged in if you want llacer
available all day.

Or use the **desktop app** ([desktop/README.md](../desktop/README.md)) instead of the task: turn on
*Start at sign-in* in its tray menu (it offers to remove this task). It serves the phone the same
way, from the same `config.json`, and keeps running in the tray when its window is closed.

## 6. Add a passkey to the phone

On the PC:

```bash
llacer passkey add --name "Maya's phone"
```

It prints a one-time link like `https://llacer.example.com/enroll#…`, valid for 10 minutes, and
a QR code of it. Scan the code with the phone's camera **at home on Wi-Fi** (or get the link to
the phone another way and open it there), and tap *Add passkey*. The phone saves a passkey for `llacer.example.com` (Face ID, fingerprint
or screen lock) and is signed in. Passkeys only work on the name they were made for, so always
use `https://llacer.example.com`, never the IP address.

- The PC's web app does the same: the phone button at the top right (on `127.0.0.1`, once remote
  access is set up) asks for an optional name and shows the code, and so does the desktop app's
  tray menu, *Add a phone…*. It isn't offered from afar: a
  new passkey is always added from the PC. `llacer passkey add --no-qr` prints only the link.
  Treat the link like a password until it's used or expires.
- `llacer passkey list` (or Settings → Devices on the PC) shows the passkeys; `llacer passkey remove "Maya's phone"` removes one and
  signs out the browsers that used it.
- A sign-in lasts until it's unused for 7 days, and 30 days at most
  (`LLACER_SESSION_IDLE_HOURS`, `LLACER_SESSION_MAX_DAYS`). *Sign out* in Settings → Devices (on a phone, also under More) signs a browser out.
- Install the app: Safari's Share → *Add to Home Screen*, or Chrome's *Install app*. It opens
  full screen. Without a connection it opens anyway and says it can't reach llacer; nothing from
  your vault is stored on the phone.
- On Android there's also [an app](../android/README.md) (Chrome, full screen, in the share
  sheet), built by GitHub for your host name.
- **Journal reminders on the phone:** More → Settings → Notifications turns them on for that device.
  They come by Web Push through the browser's push service (Google's for Chrome), encrypted for
  the phone and signed with your llacer's own key, so no account is involved, and they say only
  how long it's been since you journaled. Your llacer sends them, so the PC has to be on.
- **Share to llacer:** with the app installed on Android, *Share* from another app (photos, a
  link, text) opens llacer with it in the Assistant's box. The camera button there takes a photo.

## 7. The VPN: WireGuard on the router

Set up the router's WireGuard server following its manual. Typical settings:

- Listen port: UDP `51820` (the router opens it on its WAN side).
- A tunnel subnet for VPN clients that isn't your LAN, for example `10.6.0.0/24`.
- Clients may reach the LAN (on some routers this is a firewall rule from the VPN to the LAN).
- If your public IP address changes, use the router's dynamic DNS feature, for example
  `vpn.example.com`.

Add the phone as a peer. Its configuration should look like this:

```ini
[Interface]
PrivateKey = <the phone's private key>
Address = 10.6.0.2/32
# Only if llacer.example.com is a router-only DNS record (step 2):
DNS = 192.168.1.1

[Peer]
PublicKey = <the router's public key>
Endpoint = vpn.example.com:51820
# Split tunnel: only the home network goes through the VPN.
AllowedIPs = 192.168.1.0/24
PersistentKeepalive = 25
```

`AllowedIPs = 192.168.1.0/24` is the split tunnel: the phone sends only home-network traffic
through the VPN, and everything else (browsing, streaming, other apps) goes straight out over its
own connection. Many routers generate `AllowedIPs = 0.0.0.0/0` (everything through the VPN) by
default; change it.

Import it in the WireGuard app (most routers show a QR code), then make it connect by itself
whenever the phone isn't on home Wi-Fi:

- **iPhone (WireGuard app):** edit the tunnel → *On-Demand Activation*: turn on *Cellular* and
  *Wi-Fi*, and under Wi-Fi choose *Except these SSIDs* with your home network's name.
- **Android:** the official WireGuard app has no automatic rules. Use an app that does, for
  example WG Tunnel (auto-tunnel on mobile data and on Wi-Fi networks other than yours), or an
  automation app with the WireGuard app's tunnel intents.

## 8. Check it

From the phone on cellular, with the VPN on:

1. Open `https://llacer.example.com` (or the installed app) and sign in with the passkey.
2. Chat, and use voice (the microphone works because the page is HTTPS).
3. Unlock private data: with your passkey (and its llacer PIN, if you gave it one), once you've
   set that up (Settings → Privacy and lock, or the Unlock dialog → *Unlock with a passkey instead*; it uses the passkey this
   device signs in with, and needs the vault passphrase once). Or with the passphrase: llacer asks for the
   passkey first (it must be from the last minute), then the vault passphrase. A remote unlock lasts 5 minutes (`LLACER_REMOTE_UNLOCK_MINUTES`),
   and *Lock now* is always in the header. Every unlock and lock is written, with where it came
   from, to `%USERPROFILE%\.llacer\unlock.log` and to the server's output.
4. Leave it alone for 5 minutes: private data locks again by itself (using the app keeps it open,
   3 minutes at a time).
5. Split tunnel: a "what's my IP" site shows your mobile carrier's address, not your home's.
6. Turn the VPN off: llacer is unreachable.
7. Restart the PC and sign in: llacer comes back on its own (`llacer service status`).

## What's protected, and how

- llacer is never exposed to the internet: the name points at a private address, reachable only
  at home or through your VPN.
- Over HTTPS, llacer only answers to `llacer.example.com` (and, on its plain-HTTP port, to
  `localhost`/`127.0.0.1` from the PC itself), which stops DNS-rebinding attacks. The chat worker's endpoints, the engines'
  MCP endpoint and the PC's sign-in link aren't available remotely at all.
- Remote sign-in is a passkey with user verification. The session cookie is `HttpOnly`,
  `Secure` and `SameSite=Strict`, and changes also need llacer's own request header.
- Passkeys (public keys only), sign-ins (stored hashed), the pending enrollment link (hashed) and
  the unlock log live in the app folder, never in the vault.
- The private tier needs a fresh passkey check and the passphrase from afar, and stays open for
  less time.

## Alternative: Cloudflare Tunnel

Without a VPN (or behind CGNAT), a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
can carry `llacer.example.com` to the PC instead. `cloudflared` runs on the PC and connects out to
Cloudflare; the name then points at Cloudflare instead of your LAN address. Point the tunnel at
llacer's HTTPS listener with the public name:

```yaml
ingress:
  - hostname: llacer.example.com
    service: https://localhost:443
    originRequest:
      originServerName: llacer.example.com
      httpHostHeader: llacer.example.com
  - service: http_status:404
```

Know what you give up:

- **Cloudflare decrypts the traffic at its edge.** TLS ends at Cloudflare, so Cloudflare can see
  everything that passes: your chats, what llacer shows from the vault, and the vault passphrase
  when you unlock remotely. With the VPN, only your devices and your PC ever see it.
- llacer is reachable from the whole internet, guarded only by its passkey sign-in. Put a
  Cloudflare Access policy (for example, your email address) in front of it.
- The unlock log records Cloudflare's connection (`127.0.0.1`), not the phone's address.

## Troubleshooting

- **"Bad host."** The address in the browser isn't `LLACER_PUBLIC_ORIGIN`'s name. Use the name,
  not the IP address.
- **The certificate warning at start** ("isn't for llacer.example.com", "expired"): the files in
  `LLACER_TLS_CERT`/`LLACER_TLS_KEY` aren't the ones the ACME client renews, or the renewal failed.
- **lego times out waiting for the TXT record** with `dial udp [2606:4700:4700::1111]:53: ...
  unreachable network`: it's using Cloudflare's IPv6 resolvers on a PC without IPv6. Add
  `--dns.resolvers 1.1.1.1:53,8.8.8.8:53`.
- **lego gets 403 from name.com:** "Account Has Two Step Verification Enabled" means Name.com API
  Access is off (Account Settings → Security). Otherwise check `NAMECOM_USERNAME` is the account
  username, not the email address.
- **The passkey sheet doesn't appear** or says the operation isn't allowed: the page isn't the
  HTTPS name, or the enrollment link expired (run `llacer passkey add` again).
- **Works at home, not over the VPN:** check `AllowedIPs` covers the PC's subnet, the router lets
  VPN clients reach the LAN, and the phone can resolve the name (step 2).
- **Nothing on port 443:** another program has it (IIS, Skype for Business), or the firewall rule
  is missing or set to the wrong profile.
