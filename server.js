const express = require('express');
const multer = require('multer');
const Database = require('better-sqlite3');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3456;

// Ensure uploads dir exists
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir);

// --- Database ---
const db = new Database(path.join(__dirname, 'marloo-sign.db'));
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS signing_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    file_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at TEXT
  );
  CREATE TABLE IF NOT EXISTS signers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    signing_request_id INTEGER NOT NULL REFERENCES signing_requests(id),
    email TEXT NOT NULL,
    name TEXT,
    token TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending',
    sent_at TEXT,
    viewed_at TEXT,
    signed_at TEXT
  );
`);

// --- Middleware ---
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const upload = multer({
  storage: multer.diskStorage({
    destination: uploadsDir,
    filename: (req, file, cb) => {
      const uniqueName = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${path.extname(file.originalname)}`;
      cb(null, uniqueName);
    }
  }),
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf') cb(null, true);
    else cb(new Error('Only PDF files are allowed'));
  },
  limits: { fileSize: 20 * 1024 * 1024 }
});

// --- Dashboard ---
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'index.html'));
});

// --- API: List all requests ---
app.get('/api/requests', (req, res) => {
  const requests = db.prepare(`
    SELECT * FROM signing_requests ORDER BY created_at DESC
  `).all();

  const signers = db.prepare(`
    SELECT * FROM signers ORDER BY id
  `).all();

  const result = requests.map(r => ({
    ...r,
    signers: signers.filter(s => s.signing_request_id === r.id)
  }));

  res.json(result);
});

// --- Create signing request ---
app.post('/create', upload.single('file'), (req, res) => {
  const { name, emails } = req.body;
  const file = req.file;

  if (!file || !name || !emails) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const emailList = emails.split('\n').map(e => e.trim()).filter(Boolean);
  if (emailList.length === 0) {
    return res.status(400).json({ error: 'At least one signer email is required' });
  }

  const result = db.prepare(`
    INSERT INTO signing_requests (name, file_name) VALUES (?, ?)
  `).run(name, file.filename);

  const requestId = result.lastInsertRowid;

  const insertSigner = db.prepare(`
    INSERT INTO signers (signing_request_id, email, token) VALUES (?, ?, ?)
  `);

  for (const email of emailList) {
    const token = crypto.randomBytes(32).toString('hex');
    insertSigner.run(requestId, email, token);
  }

  res.redirect('/');
});

// --- Send signing request ---
app.post('/send/:id', (req, res) => {
  const { id } = req.params;

  const request = db.prepare('SELECT * FROM signing_requests WHERE id = ?').get(id);
  if (!request) return res.status(404).json({ error: 'Not found' });

  const now = new Date().toISOString();

  db.prepare(`UPDATE signing_requests SET status = 'sent' WHERE id = ?`).run(id);
  db.prepare(`UPDATE signers SET status = 'sent', sent_at = ? WHERE signing_request_id = ? AND status = 'pending'`).run(now, id);

  const signers = db.prepare('SELECT * FROM signers WHERE signing_request_id = ?').all(id);

  const baseUrl = `${req.protocol}://${req.get('host')}`;
  const links = signers.map(s => ({
    email: s.email,
    link: `${baseUrl}/sign/${s.token}`
  }));

  res.json({ links });
});

// --- Signing page ---
app.get('/sign/:token', (req, res) => {
  const signer = db.prepare(`
    SELECT s.*, sr.name as document_name, sr.file_name
    FROM signers s
    JOIN signing_requests sr ON sr.id = s.signing_request_id
    WHERE s.token = ?
  `).get(req.params.token);

  if (!signer) return res.status(404).send('Invalid signing link');

  let html = fs.readFileSync(path.join(__dirname, 'views', 'sign.html'), 'utf8');

  html = html
    .replace(/\{\{TOKEN\}\}/g, signer.token)
    .replace(/\{\{DOCUMENT_NAME\}\}/g, escapeHtml(signer.document_name))
    .replace(/\{\{SIGNER_EMAIL\}\}/g, escapeHtml(signer.email))
    .replace(/\{\{SIGNER_NAME\}\}/g, escapeHtml(signer.name || ''))
    .replace(/\{\{ALREADY_SIGNED\}\}/g, signer.status === 'signed' ? 'true' : 'false')
    .replace(/\{\{SIGNED_DATE\}\}/g, signer.signed_at || '');

  res.type('html').send(html);
});

// --- Serve PDF ---
app.get('/sign/:token/document', (req, res) => {
  const signer = db.prepare(`
    SELECT s.*, sr.file_name
    FROM signers s
    JOIN signing_requests sr ON sr.id = s.signing_request_id
    WHERE s.token = ?
  `).get(req.params.token);

  if (!signer) return res.status(404).send('Not found');

  const filePath = path.join(uploadsDir, signer.file_name);
  res.type('application/pdf').sendFile(filePath);
});

// --- Mark as viewed ---
app.post('/sign/:token/view', (req, res) => {
  const signer = db.prepare('SELECT * FROM signers WHERE token = ?').get(req.params.token);
  if (!signer) return res.status(404).json({ error: 'Not found' });

  if (signer.status === 'sent') {
    const now = new Date().toISOString();
    db.prepare(`UPDATE signers SET status = 'viewed', viewed_at = ? WHERE token = ?`).run(now, req.params.token);
  }

  res.json({ ok: true });
});

// --- Sign ---
app.post('/sign/:token/sign', (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Name is required' });

  const signer = db.prepare('SELECT * FROM signers WHERE token = ?').get(req.params.token);
  if (!signer) return res.status(404).json({ error: 'Not found' });
  if (signer.status === 'signed') return res.json({ ok: true, alreadySigned: true });

  const now = new Date().toISOString();
  db.prepare(`UPDATE signers SET status = 'signed', name = ?, signed_at = ? WHERE token = ?`).run(name.trim(), now, req.params.token);

  // Check if all signers have signed
  const allSigners = db.prepare('SELECT * FROM signers WHERE signing_request_id = ?').all(signer.signing_request_id);
  const allSigned = allSigners.every(s => s.token === req.params.token || s.status === 'signed');

  if (allSigned) {
    db.prepare(`UPDATE signing_requests SET status = 'completed', completed_at = ? WHERE id = ?`).run(now, signer.signing_request_id);
  } else {
    db.prepare(`UPDATE signing_requests SET status = 'partially_signed' WHERE id = ?`).run(signer.signing_request_id);
  }

  res.json({ ok: true });
});

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

app.listen(PORT, () => {
  console.log(`Marloo Sign test app running at http://localhost:${PORT}`);
});
