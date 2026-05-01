# Marloo Sign — Test App

A lightweight DocuSign-style signing app for testing the Marloo Sign UX. Upload a PDF, send signing links, and signers can draw or type their signature and place it on the document. The signature gets permanently stamped onto the actual PDF file.

**Live:** https://marloo-sign-test.fly.dev

## How It Works

### 1. Create a Signing Request
- Go to the dashboard (`/`)
- Enter a document name, upload a PDF (max 20MB), and add signer email addresses (one per line)
- Click **Create Signing Request** — this saves the PDF and creates a unique cryptographic token per signer

### 2. Send to Signers
- On the dashboard, click **Send** next to your signing request
- This marks the request as sent and generates unique signing links for each signer
- Click **Show Links** to reveal the URLs — copy and send them manually (email is not automated in this test app)

### 3. Signer Signs the Document
When a signer opens their link (`/sign/:token`), they see a 3-step flow:

1. **Create signature** — Choose between two methods:
   - **Draw:** Freehand drawing on a canvas (supports mouse and touch)
   - **Type:** Enter your name, which renders in a cursive font preview
2. **Place on document** — The PDF renders as canvas elements (not the browser's native PDF viewer). Click anywhere on any page to place the signature. Drag to reposition. Click the red x to remove and re-place
3. **Confirm and sign** — Click "Finish & Sign" to submit. The signature image, page number, and exact position are sent to the server

Each placed signature includes a verification code (e.g. `MS-A1B2C3D4`) derived from the signer's unique token.

### 4. Signed PDF Output
When a signer submits their signature, the server:
1. Loads the current PDF (original, or the latest signed version if other signers have already signed)
2. Converts the browser coordinates to PDF coordinates (browser Y is top-down, PDF Y is bottom-up)
3. Embeds the signature PNG image at the correct position on the correct page using **pdf-lib**
4. Draws the verification code and signer info (`Signed by [name] — [date]`) below the signature
5. Saves a new signed PDF file

On the dashboard:
- A green **Download Signed PDF** button appears once any signer has signed
- Re-opening a signing link shows the signed PDF with signatures embedded
- Multiple signers each add their signature cumulatively to the same document

## Status Tracking

Statuses apply at both the request level and individual signer level:

| Status | Request Level | Signer Level |
|--------|--------------|--------------|
| `draft` | Created but not sent | — |
| `pending` | — | Created, not yet sent |
| `sent` | Links generated | Link generated for this signer |
| `viewed` | — | Signer opened their link |
| `partially_signed` | Some signers signed | — |
| `signed` | — | This signer has signed |
| `completed` | All signers have signed | — |

## Prerequisites

- **Node.js** v18+ (v20 recommended)
- **npm**

## Running Locally

```bash
cd marloo-sign-test
npm install
node server.js
```

Open http://localhost:3456

The SQLite database (`marloo-sign.db`) and uploaded files (`uploads/`) are created automatically in the project directory.

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3456` | Server port |
| `DATA_DIR` | `.` (project root) | Directory for database and uploads. Set to `/data` on Fly.io for persistent volume |

## Deploying to Fly.io

The app is already configured for Fly.io with a Docker container and a persistent volume for the SQLite database and uploaded files.

```bash
# First time
flyctl auth login
flyctl launch --name marloo-sign-test --region syd

# Subsequent deploys
flyctl deploy
```

The `fly.toml` configures:
- Sydney region (`syd`)
- Persistent volume mounted at `/data` (stores DB + uploads across deploys)
- Auto-stop/start to save resources when idle
- HTTPS enforced
- 256MB RAM, shared CPU

## Tech Stack

| Layer | Technology | Purpose |
|-------|-----------|---------|
| Server | Node.js + Express | HTTP server, API routes, template rendering |
| Database | SQLite via [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) | Stores signing requests, signers, tokens, statuses |
| PDF rendering (frontend) | [PDF.js v3](https://mozilla.github.io/pdf.js/) | Renders PDF pages as `<canvas>` elements in the browser, avoiding the native PDF viewer |
| PDF stamping (backend) | [pdf-lib](https://pdf-lib.js.org/) | Pure JS library to load PDFs, embed PNG images, draw text, and save modified PDFs |
| File uploads | [Multer](https://github.com/expressjs/multer) | Handles multipart form uploads, saves PDFs to disk |
| Containerisation | Docker | `node:20-slim` base image |
| Hosting | [Fly.io](https://fly.io) | Sydney region, persistent volume, auto-stop/start |

## Project Structure

```
marloo-sign-test/
  server.js          — Express server, all API routes, PDF stamping logic
  views/
    index.html       — Dashboard: create requests, track status, show links, download signed PDFs
    sign.html        — Signing page: draw/type signature, place on PDF canvas, confirm & submit
  Dockerfile         — Multi-step Docker build for Fly.io deployment
  fly.toml           — Fly.io app configuration (region, volume, VM size, networking)
  package.json       — Dependencies: express, better-sqlite3, multer, pdf-lib
  .gitignore         — Ignores node_modules, uploads/, *.db
  Procfile           — Process definition for PaaS hosting
```

## API Routes

| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| `GET` | `/` | — | Serves the dashboard HTML |
| `GET` | `/api/requests` | — | Returns all signing requests with their signers as JSON |
| `POST` | `/create` | — | Creates a signing request. Multipart form: `file` (PDF), `name` (string), `emails` (newline-separated) |
| `POST` | `/send/:id` | — | Marks request as sent, returns JSON with signing links |
| `GET` | `/api/requests/:id/signed` | — | Downloads the signed PDF file |
| `GET` | `/sign/:token` | Token | Renders the signing page HTML with signer context injected |
| `GET` | `/sign/:token/document` | Token | Serves the PDF binary (signed version if signer already signed, otherwise original) |
| `POST` | `/sign/:token/view` | Token | Marks signer status as "viewed" (only if current status is "sent") |
| `POST` | `/sign/:token/sign` | Token | Accepts `{ name, signatureImage, pageNumber, x, y, wrapperWidth, wrapperHeight }`. Stamps signature onto PDF, updates status |

## How PDF Stamping Works

The coordinate mapping between browser and PDF is the key complexity:

1. **PDF.js** renders each page at 1.5x scale onto a `<canvas>` element
2. When the user places a signature, the browser records:
   - `pageNumber` — which page (1-indexed)
   - `x, y` — pixel position relative to the page wrapper (top-left origin)
   - `wrapperWidth, wrapperHeight` — the rendered page dimensions in pixels
3. The server calculates scale factors: `scaleX = pdfWidth / wrapperWidth`
4. PDF coordinates use a bottom-left origin (Y-axis is flipped), so:
   - `pdfX = x * scaleX`
   - `pdfY = pdfHeight - (y * scaleY) - signatureHeight`
5. The signature PNG is embedded using `pdfDoc.embedPng()` and drawn with `page.drawImage()`
6. Verification code and signer info are drawn as text using the Courier font

## Security Notes

- Each signer gets a unique **64-character cryptographic token** (`crypto.randomBytes(32)`) — this is the only authentication for signing links
- No login system — the dashboard is open (this is a test app)
- Uploaded PDFs and the SQLite database are stored on the server's persistent volume
- HTTPS is enforced on Fly.io

## Known Limitations

- **No email sending** — signing links must be copied and shared manually
- **No expiry** — signing links never expire
- **No decline flow** — signers can only sign, not decline
- **No field placement** — the sender cannot pre-define where signatures should go; the signer chooses
- **Single signature per signer** — each signer places one signature (no initials, dates, or checkboxes)
- **No undo after signing** — once submitted, the signature is permanently stamped
- **Typed signature font** — the cursive font (`Brush Script MT` / `Dancing Script`) may render differently across browsers and OSes. The rendered image is captured client-side, so whatever the signer sees is what gets stamped
- **SQLite** — not suitable for high concurrency; fine for testing
- **Dashboard auto-refresh** — polls every 5 seconds (no WebSockets)
