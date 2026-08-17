# Digital Menu Platform

One server, many restaurants. A superadmin creates a project, uploads the
restaurant's menu PDF, and the 3D flipbook builds itself — no code, no folder
to set up by hand.

```bash
node serve.js 3456
```

- **Admin panel** — <http://localhost:3456/admin>
- **A restaurant's menu** — `http://localhost:3456/<address>/`

The bare host deliberately serves nothing: there is no home page and no picker.
A card opens only when its own address is typed.

---

## What a project is

A project is one restaurant. It owns a public address and three features:

| Feature | State | What it does |
|---|---|---|
| **Digital Menu** | Live | The 3D page-turning booklet, built from an uploaded PDF |
| **QR Code** | Coming soon | Printable codes for each table |
| **Ordering** | Coming soon | Order from the table, straight to the kitchen |

The two unbuilt features already answer on `/<address>/qr` and
`/<address>/order` with a placeholder page, so an early sticker or a shared
link never lands on a browser error.

---

## Creating a menu

1. Open the admin panel and sign in.
2. **New project** — type the restaurant's name. The address fills itself in
   and can be overridden.
3. Drop the menu PDF on the *Digital Menu* card.

The converter renders every page, extracts the dish names and prices, and the
book is live at its address within seconds. Replacing the PDF later rebuilds
it in place — the address, the QR codes printed against it, and the settings
all stay put.

### What the converter reads out of a PDF

- **Page artwork** at ~150 DPI, as WebP with JPEG fallbacks, plus thumbnails
  for the contents drawer.
- **Contents** — the heading at the top of each page.
- **Dishes** — a name and its price. Prices are matched by *position*, not by
  reading order, so a two-column menu with a price column of its own is paired
  correctly. A line with no price is never taken as a dish.
- **Full page text**, which backs search on the pages where no dish list could
  be read — a photo spread, or a menu priced by the section.

A scanned PDF with no text layer still produces a perfectly good book; only
the search index will be empty.

---

## The three original menus

`scorpio-club/`, `Jugnu-menu/` and `Sonam-Kitchen/` were built by hand before
this panel existed, each with its own tuned viewer, dish index and build
script. They are **adopted** as projects on first boot: the panel lists them,
renames them and links to them, and their addresses keep working.

They are marked *Hand-built*, and PDF upload is disabled for them — the
generic builder cannot reproduce the per-restaurant work in
`<folder>/build/build.py`, so it is not allowed to overwrite it. To rebuild one
of those, run its own script as before.

Deleting a hand-built project from the panel removes only the listing. Its
folder on disk is left alone.

---

## Requirements

Node needs nothing from npm — the server, the router, the auth and the uploads
are all standard library.

The PDF converter is Python, the same toolchain the original menus were made
with:

```bash
pip install pymupdf pillow
```

If it is missing, the panel says so plainly at the top of the page and the
upload is blocked rather than left to fail halfway.

---

## Layout

```
serve.js                  boot, ports, the banner
platform/
  router.js               every request the server answers
  lib/db.js               the whole state, one JSON file
  lib/auth.js             superadmin account and sessions (scrypt)
  lib/projects.js         the project model
  lib/build.js            drives the converter, tracks progress
  lib/pages.js            the "coming soon" pages
  lib/seed.js             adopts the three hand-built menus, once
  worker/pdf2book.py      PDF -> pages + book.json
  data/db.json            created at runtime, never committed
admin/                    the panel
viewer/                   the shared flipbook, served under every address
projects/<address>/       created per project: source.pdf, pages/, book.json
```

`platform/data/` and `projects/` are runtime state and are gitignored — a
fresh clone starts at the first-run setup screen and re-adopts the three
hand-built menus.

---

## Putting it on a real domain

The defaults are tuned for a PC on the restaurant's own network. A public
domain is a different place, and three settings have to change with it.

```bash
MENU_ADMIN_FROM=any \
MENU_TRUST_PROXY=loopback \
MENU_HOSTS=menu.example.com \
MENU_FORCE_HTTPS=1 \
node serve.js 8080 --only
```

| Variable | What it is for |
|---|---|
| `MENU_ADMIN_FROM` | `local` · `private` (default) · `any`. On a domain the visitors are public addresses, so `private` would lock **you** out of your own panel. |
| `MENU_TRUST_PROXY` | `loopback`, `private`, or a list of IPs/CIDRs. Which proxy this server believes when it says who the visitor is. |
| `MENU_HOSTS` | The domain(s) you answer to. Anything else gets 421, which is what a scanner walking IP ranges deserves. |
| `MENU_FORCE_HTTPS` | Redirects plain http to https with a 308, before a password can be typed over a plain connection. |
| `MENU_DATA_DIR` | Where `db.json` lives. Point it at a persistent volume. |
| `--only` | Bind **just** the port given. Without it the server also grabs 80 and 8080, which collides with the proxy. |

### `MENU_TRUST_PROXY` is not optional behind a proxy

Get this one wrong and two defences fail silently, while everything still
*looks* fine.

Behind nginx every request arrives from `127.0.0.1`. Without
`MENU_TRUST_PROXY` the server believes that literally:

- the admin gate sees loopback, decides every visitor is sitting at the
  keyboard, and lets the whole internet at `/admin`;
- every visitor in the world shares one rate-limit bucket, so the five-try
  lockout never applies to any individual attacker — and one attacker can lock
  *you* out by burning the shared count.

With it set, the forwarded address is used instead. It is believed **only**
when the connection came from a proxy you named: a visitor who sends their own
`X-Forwarded-For` is ignored, and the chain is read right-to-left so an
attacker cannot prepend a fake hop.

### nginx

```nginx
server {
    listen 443 ssl http2;
    server_name menu.example.com;

    ssl_certificate     /etc/letsencrypt/live/menu.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/menu.example.com/privkey.pem;

    client_max_body_size 100M;          # menu PDFs; the app caps at 80M
    proxy_read_timeout 15m;             # a long PDF build

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;
    }
}
server {
    listen 80;
    server_name menu.example.com;
    return 308 https://$host$request_uri;
}
```

`$proxy_add_x_forwarded_for` — not `$remote_addr` — is what appends to the
chain correctly when there is another proxy in front.

### Caddy

Caddy gets the certificate itself and sets the forwarded headers by default:

```
menu.example.com {
    reverse_proxy 127.0.0.1:8080
    request_body { max_size 100MB }
}
```

### Cloudflare in front

Cloudflare replaces the visitor's address with its own, so add its ranges (or
just `private` if the proxy is also local) to `MENU_TRUST_PROXY`, and prefer
`CF-Connecting-IP` if you later need per-visitor accuracy through it.

### What must survive a deploy

`platform/data/` and `projects/` are gitignored, so a fresh clone has neither.
Both are state, not code:

- `platform/data/db.json` — the administrator account and the project list.
- `projects/<slug>/` — each restaurant's uploaded PDF and rendered pages.

Put them on a volume that survives redeploys. A clone without them boots to the
first-run setup screen and re-adopts the three hand-built menus, but every
project created in the panel is gone.

### Before you point the domain at it

- [ ] `MENU_TRUST_PROXY` set, and `http://your-domain/ping` reports a **public**
      address rather than `127.0.0.1`. This is the one-line check that the
      whole IP-based half of the security is working.
- [ ] `MENU_HOSTS` set — hitting the server's bare IP should give 421.
- [ ] `MENU_FORCE_HTTPS=1`, and http redirects with a 308.
- [ ] The admin password is long. On a public domain it is the only thing
      between the internet and your menus.
- [ ] `--only` passed, so nothing fights the proxy for port 80.
- [ ] `platform/data/` is on persistent storage and is **not** inside a
      directory the web server can serve.

The boot banner prints all of this back at you and warns about the dangerous
combinations, so read it once after the first deploy.


## The account

The first visit to `/admin` asks you to create the superadmin. The password is
stored as a scrypt hash on this machine and **there is no reset** — if it is
lost, delete `platform/data/db.json` and set the account up again. The
projects are listed in that same file, so keep a copy before deleting it.

Sessions are httpOnly cookies, good for 30 days. Changing the password signs
out every device.

---

## Security, briefly

What is in place, and what each part is actually for:

| Defence | Against |
|---|---|
| Admin panel gated by client address (`MENU_ADMIN_FROM`) | A forwarded router port exposing the panel along with the menus |
| Sign-in rate limit: 5 tries, then 1m → 5m → 25m → 2h | Guessing the password from the LAN |
| scrypt on the threadpool, parameters stored per record | Cracking a stolen hash; and a login flood stalling the menus |
| Optional TLS (`--https`, or a real certificate at `platform/data/tls/`) | The password being read off a shared Wi-Fi |
| Content-Security-Policy, `nosniff`, `frame-ancestors 'none'` on the panel | An injection turning into script execution |
| Same-origin check on every mutating request | A page on another site acting through your signed-in browser |
| Allowlisted project files | Build scripts, `package.json` and source PDFs being public downloads |
| Escaping of all PDF-derived text | A malicious menu PDF running script on the restaurant's page |
| Path guard: `..`, NUL, backslash, colon, Windows device names | Reading files outside the folder being served |
| Upload staged then swapped; render staged then swapped | A bad upload or a failed build destroying a live menu |
| Single-instance lockfile | Two copies overwriting each other's projects |

Loopback gets a looser sign-in allowance than the LAN on purpose: whoever is at
this keyboard can read the password hash out of `db.json` and attack it offline
anyway, so a five-try lockout would only ever lock out the operator.


## Notes

- The server binds `0.0.0.0`, so a phone on the same Wi-Fi can reach it at the
  address printed in the banner. Type it with `http://` in front.
- If a phone cannot reach it, the Windows firewall is blocking the port. Right-
  click `allow-on-wifi.bat` and pick "Run as administrator" — once.
- `http://<host>/ping` is a plain-text reachability probe — the easiest thing
  to open on a phone to prove it is getting through at all.
- Every request is logged with the client's IP. Nothing in the log means the
  device never reached this PC: a firewall or the router is blocking it.
