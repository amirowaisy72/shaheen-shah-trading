# Shaheen Shah Trading Ltd — Website

Corporate website for **SHAHEEN SHAH TRADING LTD** (UK wholesale & e-commerce
trading company, registered in England & Wales, Company No. 17228021), with:

- Public pages: Home, About, Services, Contact, Privacy Policy, Terms
- A homepage **SMS consent form** (visitors subscribe to SMS updates)
- A password-protected **/admin** dashboard with an **SMS sending panel**
  (via Pak Sender), consent subscriber list, contact enquiries and a sent log

Built with Node.js + Express. No build step — handcrafted HTML/CSS/JS.

## Run locally

```bash
npm install
npm start
```

Then open:

- Website: http://localhost:3000
- Admin:   http://localhost:3000/admin  (default password: `shaheentrading`)

## Configuration (.env)

Copy `.env.example` to `.env` and set real values:

| Variable            | Purpose                                                        |
| ------------------- | -------------------------------------------------------------- |
| `PORT`              | Port to listen on (default `3000`)                             |
| `ADMIN_PASSWORD`    | Password for `/admin`. **Change this before going live.**      |
| `SESSION_SECRET`    | Secret for signing admin session cookies (long random string). If unset, one is generated into `data/.session-secret`. |
| `PAKSENDER_API_KEY` | Pak Sender API key. Without it, the Send SMS panel shows "API key not configured" and cannot send. |

## How SMS sending works

The admin panel sends from the **server** (the API key never reaches the
browser):

```
POST https://paksender.com/api/v1/messages/send-sms
Authorization: Bearer <PAKSENDER_API_KEY>
{"receiver_number": "+923001234567", "message": "..."}
```

The panel always shows Pak Sender's real response. Note: Pak Sender only
accepts API traffic from **approved domains** — until this website is live
on the company's own domain and that domain is registered/approved with
Pak Sender, sends will return an error such as `SITE_NOT_ALLOWED`. That is
expected behaviour, not a bug in this site.

Every send attempt is logged to `data/sent.json` with the API's status and
response.

## Data

All data is stored as JSON files under `data/` (created automatically):

- `data/consents.json` — SMS consent submissions (name, phone, consent
  wording + version, timestamp, user agent). **Never expose this publicly.**
- `data/enquiries.json` — contact form submissions
- `data/sent.json` — SMS send log

These files are git-ignored along with `.env`.

## Deploying (summary)

1. Host the app on any Node.js host (VPS, Render, Railway, etc.) or behind a
   reverse proxy; set the `.env` values on the server (use a strong
   `ADMIN_PASSWORD` and `SESSION_SECRET`, add the real `PAKSENDER_API_KEY`).
2. Point the company domain (or a subdomain) at the host and enable HTTPS.
3. Ask Pak Sender to register/approve that domain for API access — after
   approval, the Send SMS panel will deliver messages.
4. Keep the `data/` directory persistent and backed up — it holds the
   consent records, which are your proof of consent.
