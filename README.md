# CashHaiTo (React + Node/Express + MySQL)

Blue "shield" brand, split into two folders so each part is easy to find, run and host:

```
CashHaiTo/
├── frontend/              ← ONLY the website (React + Vite)
│   ├── index.html
│   ├── public/            favicon, app icons
│   ├── scripts/           build helper (pre-compresses files)
│   └── src/
│       ├── assets/        logo files (light + dark versions)
│       ├── components/    Navbar, Footer, Logo, cards …
│       ├── pages/         Home, Browse, Chat, Admin …
│       ├── data/          API client + cache
│       ├── chat/          end-to-end-encrypted chat (browser side)
│       ├── i18n/          English / Hindi / Marathi
│       └── styles.css     the blue theme (all colours at the top)
├── backend/               ← ONLY the server + database
│   ├── .env               your settings (DB password, secret, admin login, SMTP)
│   ├── database/          MySQL scripts (open in Workbench, or run automatically)
│   └── src/
│       ├── index.js       starts the API and serves the built website
│       ├── routes/        auth, requests, wallet, contact, admin …
│       ├── chat/          chat database + WebSocket
│       ├── middleware/ utils/ …
│       └── scripts/       db:init helper
└── package.json           one-command scripts for both parts
```

## 1. Create the database (MySQL Workbench)
1. Open Workbench and connect with your MySQL user.
2. **File → Open SQL Script…** → `backend/database/cashhaito.sql` → press the ⚡ button.
3. *(Optional)* run `backend/database/demo_data.sql` to get 5 sample listings.

No Workbench? `npm run db:init` (or `npm run db:demo`) does the same from the terminal.
The chat database (`cashhaito_chat`), traffic and notification tables are also created automatically when the server starts.

## 2. Run it
Install Node.js 18+ first, then in the project folder:

```bash
npm install        # installs frontend + backend together
npm run build      # builds the website into frontend/dist
npm start          # open http://localhost:5000
```

Edit `backend/.env` first (MySQL password, `JWT_SECRET`, admin password).

**Developing?** `npm run dev` starts the API (port 5000) and the website with hot reload (http://localhost:5173) together.
Want them separate? `cd backend && npm run dev` and `cd frontend && npm run dev` in two terminals.

## 3. Put it on a real server
1. Install Node 18+ and MySQL, run `backend/database/cashhaito.sql`.
2. *Recommended:* create a non-root MySQL user (commented block at the bottom of `cashhaito.sql`) and use it in `backend/.env`.
3. In `backend/.env` set a **new** long `JWT_SECRET`, a strong `DB_PASSWORD`, and — once you have HTTPS — `COOKIE_SECURE=true` and `TRUST_PROXY=true`.
4. `npm install && npm run build`, then keep it alive: `npm i -g pm2 && cd backend && pm2 start ecosystem.config.cjs && pm2 save`.
5. Put Nginx/Caddy in front for HTTPS, proxying everything to `http://127.0.0.1:5000`.

## Speed notes
- Pages load on demand (each page is its own small file) and links no longer reload the whole site.
- JS/CSS are pre-compressed with Brotli + gzip at build time and served with 1-year caching.
- API answers carry an ETag, so unchanged data returns a tiny `304`; listings and the logged-in user are cached in memory for a few seconds (and cleared on every change); list queries run in parallel; MySQL connections are kept alive; an extra index speeds up filtered listings.
- Background refresh of listings is every 20 s (and only while the tab is visible).

## Changing the colours / logo
- Colours: top of `frontend/src/styles.css` (`--brand`, `--brand-dark`, …).
- Logo: files in `frontend/src/assets/` (`logo-full*.png`, `logo-horizontal*.png`; the `-dark` ones have white lettering for dark mode) and favicons in `frontend/public/`.

## Chat (user to user, end-to-end encrypted)
- Open any request → **Chat**. Only registered CashHaiTo users can chat; WhatsApp links were removed. **Call** is still there.
- Live over WebSocket (`/ws`): instant delivery, typing indicator, online dot, sent / delivered / read ticks, unread badge in the menu, and "send my live location" inside the chat.
- **Encryption:** each user has an ECDH P-256 key pair made in the browser. Two users derive a shared AES-256-GCM key; messages are encrypted before leaving the browser and the server/database only ever see ciphertext. The private key stays on the device (IndexedDB); an encrypted backup (locked with the login password) lets chats open on a new phone after login. The first time on a device the chat page asks for the password once.
- Because of this, **nobody (admin, database owner) can read chats**, and if a user forgets their password their old messages cannot be recovered.
- Both people can compare the *safety code* shown at the top of a chat to be sure nobody is in the middle.

## Notifications, last seen and message ticks
- **Bell icon** (top bar, next to Chat) shows a red number for new notifications, and the **Chat icon** shows a red number of unread messages, like Instagram. Opening the bell lists them; clicking one opens the chat. Notifications never contain message text (chat stays end-to-end encrypted).
- **Ticks:** clock = sending, grey double tick = sent, **blue double tick = seen**.
- **Online / last seen:** a green dot and "online" while the person is on the site; otherwise "last seen 5 min ago" (only a timestamp is stored, in the chat database table `chat_presence`).
- The admin panel has its own bell (new contact messages, new users, new requests) and a red counter on **Contact messages**.

## Replying to contact messages by e-mail (admin)
Admin panel → **Contact messages** → **Reply** → write → **Send reply by e-mail**. The mail goes to the visitor's address and the reply is saved on the message ("Replied").
For this the server needs an outgoing mail account. In `.env` fill the `SMTP_*` lines, then restart. Gmail example:
```
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=yourname@gmail.com
SMTP_PASS=<16-character Google App password>
SMTP_FROM=yourname@gmail.com
```
(Google account → Security → 2-Step Verification → App passwords.) Until this is set, the reply box shows a notice and offers **Open in my mail app** instead.
Existing databases upgrade themselves on the next start (new columns/tables are added automatically; `backend/database/notifications.sql` holds the new tables).

## Admin panel
- Open `/login` and sign in with `ADMIN_PHONE` / `ADMIN_PASSWORD` from `.env` (default `8999978343` / `pass@123`). It opens `/admin`. This login is checked separately from normal users, and nobody can register that number.
- **Change the password before going live** (use `ADMIN_PASSWORD_HASH` with a bcrypt hash if you prefer not to store it plainly).
- Overview, live visitors, website traffic (views, unique visitors, top pages, devices, referrers), users, requests, chat activity (counts only), contact messages. Users / requests / messages can be deleted.
- Traffic is counted anonymously (random visitor id in the browser, no IP address stored; rows older than 180 days are deleted).

## What the backend does
| Area | Details |
|---|---|
| Login | Mobile + password, bcrypt-hashed, JWT in an httpOnly cookie (7 days) |
| Photos | Stored in MySQL, served from `/api/users/:id/photo` and cached by the browser |
| Requests | Create / list (search, filter) / view / mark completed / delete (owner only) |
| Phone numbers | Never in listings; only sent to logged-in users after they press Contact |
| Wallet | Completing a request records a sent/received entry |
| Contact page | Messages saved in table `contact_messages` |
| Security | Helmet + CSP, rate limits on login/contact/API, input validation, parameterised SQL |

## Why pages open instantly now
- Every URL (e.g. `/browse`) is served by the server, so refresh/back/bookmarks never 404.
- Data is cached in the browser and refreshed quietly in the background (every 10 s, on tab focus, and after any change), so you never need to reload.
- Pages are prefetched on hover, the list shows placeholders instead of a blank screen, and static files are cached for a year.
