# inbox

**Your own inbox for every address on your domain. Free, self-hosted, and with zero npm packages.**

Send mail to `anything@yourdomain.com` and it lands in one clean, Gmail-style web inbox that you run yourself.
You don't create addresses ahead of time: every new address shows up in the sidebar the moment its first mail arrives.

![Inbox in light mode, with an email and its attachments](screenshots/inbox-light.png)

---

## Why

- **Unlimited addresses for free.** Use a different address for every site you sign up to (`shop@`, `github@`, `newsletter@`). You see at once who leaked or sold your address, and you can read everything in one place.
- **No mailbox to pay for.** Cloudflare Email Routing receives the mail for free. A tiny Worker passes each message to your server. There's no paid mail host and no forwarding to Gmail.
- **You own the data.** Every message is a line in a file on your own machine. Nothing is stored by a third party.
- **Nothing to install.** The server uses only Node's built-in modules (`http`, `fs`, `crypto`, `path`). No `npm install`, no `node_modules`, nothing to keep updated.

## Features

- Gmail-style layout: an address sidebar, a message list, and a reader side by side
- One sidebar entry per address, created automatically, with message counts
- Attachments as cards, with picture previews and a one-click download
- HTML mail shown formatted in a locked-down frame: no scripts, and outside images stay off until you press **Show images**
- Names and subjects in any language (RFC 2047), file names in any language (RFC 2231)
- Star messages, plus a **Starred** view across every address
- Select, delete selected, and delete all for one address, each with a confirm step
- Light and dark mode, remembered per browser, starting from your system setting
- No page reloads: the list and reader update in place, and the back and forward buttons still work
- Works on phones: the sidebar slides in from a menu button
- **Show original** and **Download message (.eml)** tucked into a three-dot menu
- A JSON API with an API key, for scripts and automation

| Dark mode | HTML mail | Three-dot menu |
|---|---|---|
| ![Dark mode](screenshots/inbox-dark.png) | ![HTML mail](screenshots/html-mail.png) | ![More menu](screenshots/more-menu.png) |

| Phone | Sign in |
|---|---|
| ![Phone](screenshots/phone.png) | ![Sign in](screenshots/login.png) |

## How it works

```
Someone sends mail to  hello@yourdomain.com
        │
        ▼
Cloudflare Email Routing   (free; the domain's MX records point to Cloudflare)
        │  catch-all route: "Send to a Worker"
        ▼
worker.js  (Cloudflare Email Worker)
        │  POST https://inbox.yourdomain.com/ingest
        │  header x-ingest-secret: <shared secret>
        ▼
server.js  (Node.js, on your own machine, port 8095)
        │  checks the secret, stores the raw mail in messages.jsonl
        ▼
Web app + JSON API  (login with a password, or an API key)
```

- **Receiving:** Cloudflare accepts the mail for your domain and runs the Worker. The Worker reads the raw message and posts it to your server with a shared secret. If the post fails, the Worker rejects the mail, so the sender gets a bounce instead of the mail being lost.
- **Storing:** the server appends one JSON line per message to `messages.jsonl`. Stars and deletes rewrite the file safely (write to a temp file, then rename).
- **Reading:** the server parses MIME itself: multipart, base64, quoted-printable and charsets. It caches each parsed message, so clicks stay fast.
- **Safety:** HTML mail is shown from its own route in a sandboxed frame with a strict security policy, so mail scripts can't run. Downloads go out as attachments with `nosniff`. Every route checks the login cookie or the API key.

## Setup

You need a domain on Cloudflare, Node.js 18 or newer on the machine that will run the server, and a way to give that machine an HTTPS address (for example a Cloudflare Tunnel, with Caddy or similar in front).

1. **Start the server.**
   ```sh
   ./run.sh
   ```
   On first start it creates three private files next to `server.js` (mode 600):
   - `password`: the web login password. Read it with `cat password`.
   - `api-key`: the key for the JSON API.
   - `secret`: the shared secret the Worker sends.

   The server listens on `127.0.0.1:8095`. `run.sh` is safe to run again: it only starts the server if it isn't already running.

2. **Give it a public HTTPS name**, for example `inbox.yourdomain.com`, through a Cloudflare Tunnel or a reverse proxy pointing at `127.0.0.1:8095`.

3. **Create the Worker.** In Cloudflare, go to **Workers & Pages → Create → Worker** and paste `worker.js`. Under **Settings → Variables and Secrets**, add a variable `INBOX_URL` set to your inbox address (for example `https://inbox.yourdomain.com`), and a secret `INGEST_SECRET` holding the contents of the `secret` file.

4. **Route your mail to it.** In your zone, go to **Email → Email Routing**, enable it, and accept the MX and TXT records. Under **Routes**, set the **Catch-all** action to **Send to a Worker** and pick your Worker. Add named routes the same way if you want them.

5. **Open** `https://inbox.yourdomain.com`, sign in with the password, and send yourself a test mail.

## API

Send the login cookie or `Authorization: Bearer <api-key>`.

| Method | Path | What it does |
|---|---|---|
| GET | `/api/inboxes` | Every address, with its message count and last date |
| GET | `/api/messages?to=<address>&limit=50` | Messages for one address, newest first |
| GET | `/api/message/<id>` | One message: headers, readable body, attachment list |
| GET | `/api/message/<id>/attachment/<n>` | Download one attachment |
| GET | `/api/starred` | Starred messages across every address |
| POST | `/api/star` | `{ "id": "...", "starred": true }` |
| POST | `/api/delete` | `{ "ids": ["...", "..."] }` |
| POST | `/api/delete-all` | `{ "to": "hello@yourdomain.com" }` |

```sh
curl -H "Authorization: Bearer $(cat api-key)" https://inbox.yourdomain.com/api/inboxes
```

## Limits

- **Receiving only.** Sending from your domain needs a mail relay (for example Brevo), and isn't included.
- **Mail size:** up to 30 MB per message. Cloudflare's own limit is 25 MiB.
- **Uptime:** mail can only arrive while the server is reachable. If it's down, the Worker rejects the mail and the sender gets a bounce.
- **Attachments sent without base64** (rare) may come through damaged, because the Worker passes the raw message as text. Gmail, Outlook and other normal mail apps use base64, so this doesn't affect them.
- **Storage** is a single JSON-lines file. That's fine for personal use, but it isn't built for very large mailboxes.

## Files

| File | What it is |
|---|---|
| `server.js` | The server: storage, MIME parsing, web app, API |
| `app.js` | Browser script: no-reload navigation, star, delete, select |
| `worker.js` | Cloudflare Email Worker that forwards mail to the server |
| `run.sh` | Starts the server if it isn't running |
| `screenshots/` | The pictures in this README |

## You might also like

<p><a href="https://openstore.cc.cd/more/p32929/inbox/personal/0"><picture><source media="(prefers-color-scheme: dark)" srcset="https://openstore.cc.cd/more/p32929/inbox/personal/0-dark.svg"><img src="https://openstore.cc.cd/more/p32929/inbox/personal/0-light.svg" width="50%" align="top" alt="More apps by p32929 on OpenStore (1)"></picture></a><a href="https://openstore.cc.cd/more/p32929/inbox/personal/1"><picture><source media="(prefers-color-scheme: dark)" srcset="https://openstore.cc.cd/more/p32929/inbox/personal/1-dark.svg"><img src="https://openstore.cc.cd/more/p32929/inbox/personal/1-light.svg" width="50%" align="top" alt="More apps by p32929 on OpenStore (2)"></picture></a><br><a href="https://openstore.cc.cd/more/p32929/inbox/personal/2"><picture><source media="(prefers-color-scheme: dark)" srcset="https://openstore.cc.cd/more/p32929/inbox/personal/2-dark.svg"><img src="https://openstore.cc.cd/more/p32929/inbox/personal/2-light.svg" width="50%" align="top" alt="More apps by p32929 on OpenStore (3)"></picture></a><a href="https://openstore.cc.cd/more/p32929/inbox/personal/3"><picture><source media="(prefers-color-scheme: dark)" srcset="https://openstore.cc.cd/more/p32929/inbox/personal/3-dark.svg"><img src="https://openstore.cc.cd/more/p32929/inbox/personal/3-light.svg" width="50%" align="top" alt="More apps by p32929 on OpenStore (4)"></picture></a></p>

<p><a href="https://p32929.github.io/share/?repo=inbox"><picture><source media="(prefers-color-scheme: dark)" srcset="https://p32929.github.io/readme/footer-share-dark.svg"><img src="https://p32929.github.io/readme/footer-share-light.svg" width="50%" align="top" alt="Share this project with your friends in one click"></picture></a><a href="https://p32929.github.io/support/"><picture><source media="(prefers-color-scheme: dark)" srcset="https://p32929.github.io/readme/footer-support-dark.svg"><img src="https://p32929.github.io/readme/footer-support-light.svg" width="50%" align="top" alt="If you like my work and want to support me, feel free to support"></picture></a><br><a href="https://openstore.cc.cd/add"><picture><source media="(prefers-color-scheme: dark)" srcset="https://p32929.github.io/readme/footer-join-dark.svg"><img src="https://p32929.github.io/readme/footer-join-light.svg" width="100%" align="top" alt="Put your own apps on OpenStore: free, your listing lives in your own repo"></picture></a></p>
