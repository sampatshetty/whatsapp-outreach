// ─────────────────────────────────────────────────────────────────────────────
//  WhatsApp Personalised Outreach — server.js
//  Stack: Express · whatsapp-web.js · Anthropic Haiku · xlsx
// ─────────────────────────────────────────────────────────────────────────────

const express = require('express');
const path    = require('path');
const fs      = require('fs');
const xlsx    = require('xlsx');
const qrcode  = require('qrcode');
const { Client, LocalAuth } = require('whatsapp-web.js');
const Anthropic = require('@anthropic-ai/sdk');

const app  = express();
const PORT = 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── Config paths ──────────────────────────────────────────────────────────────
const TEMPLATE_FILE = path.join(__dirname, 'template.json');
const LOG_FILE      = path.join(__dirname, 'session_log.json');
const EXCEL_FILE    = path.join(__dirname, 'contacts.xlsx');    // drop your file here

// ── Defaults ──────────────────────────────────────────────────────────────────
const DEFAULT_TEMPLATE = {
  hint:    'Following up on our recent conversation about a potential collaboration.',
  delay:   12,   // seconds between messages
  jitter:  5,    // ± random seconds added to delay
  limit:   50    // max contacts per run
};

// ── In-memory state ───────────────────────────────────────────────────────────
let waClient      = null;
let qrDataUrl     = null;
let waReady       = false;
let runActive     = false;
let stopRequested = false;
let sseClients    = [];          // connected browser tabs
let sessionLogs   = [];          // logs for current session

// ── Anthropic client ──────────────────────────────────────────────────────────
const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY   // set in your shell: export ANTHROPIC_API_KEY=sk-...
});

// ─────────────────────────────────────────────────────────────────────────────
//  UTILITIES
// ─────────────────────────────────────────────────────────────────────────────

function readTemplate() {
  if (fs.existsSync(TEMPLATE_FILE)) {
    return { ...DEFAULT_TEMPLATE, ...JSON.parse(fs.readFileSync(TEMPLATE_FILE, 'utf8')) };
  }
  return { ...DEFAULT_TEMPLATE };
}

function saveTemplate(data) {
  fs.writeFileSync(TEMPLATE_FILE, JSON.stringify(data, null, 2));
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function randomDelay(delaySec, jitterSec) {
  const ms = (delaySec + Math.random() * jitterSec) * 1000;
  return ms;
}

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  sseClients.forEach(res => res.write(payload));
}

function log(type, message, extra = {}) {
  const entry = { time: new Date().toISOString(), type, message, ...extra };
  sessionLogs.push(entry);
  broadcast('log', entry);
  console.log(`[${type.toUpperCase()}] ${message}`);
}

// ─────────────────────────────────────────────────────────────────────────────
//  EXCEL READER
//  Expected columns (case-insensitive): phone, name, company, context
// ─────────────────────────────────────────────────────────────────────────────

function loadContacts() {
  if (!fs.existsSync(EXCEL_FILE)) {
    throw new Error(`contacts.xlsx not found — please place it at: ${EXCEL_FILE}`);
  }

  const wb      = xlsx.readFile(EXCEL_FILE);
  const sheet   = wb.Sheets[wb.SheetNames[0]];
  const rawRows = xlsx.utils.sheet_to_json(sheet, { defval: '' });

  // normalise column names to lowercase
  const contacts = rawRows.map((row, i) => {
    const r = {};
    Object.keys(row).forEach(k => r[k.toLowerCase().trim()] = String(row[k]).trim());

    const phone = (r['phone'] || r['mobile'] || r['number'] || '').replace(/\D/g, '');

    return {
      index:   i + 1,
      phone,
      name:    r['name']    || r['contact'] || 'there',
      company: r['company'] || r['org']     || '',
      context: r['context'] || r['note']    || r['notes'] || ''
    };
  }).filter(c => c.phone.length >= 10);   // skip rows without a valid number

  return contacts;
}

// ─────────────────────────────────────────────────────────────────────────────
//  LLM PERSONALISER  (Haiku · max 150 tokens)
// ─────────────────────────────────────────────────────────────────────────────

async function generateMessage(contact, hint) {
  const prompt = [
    `Write a short WhatsApp message (2–3 sentences max) to the person below.`,
    `Sound like a real person texting — warm, direct, not salesy or corporate.`,
    `Do NOT use "I hope this message finds you well" or similar openers.`,
    ``,
    `Name: ${contact.name}`,
    contact.company ? `Company: ${contact.company}` : '',
    contact.context ? `Context: ${contact.context}` : '',
    `Outreach hint: ${hint}`,
    ``,
    `Output only the message text. No quotes, no labels.`
  ].filter(Boolean).join('\n');

  const res = await anthropic.messages.create({
    model:      'claude-haiku-4-5-20251001',
    max_tokens: 150,
    messages:   [{ role: 'user', content: prompt }]
  });

  return res.content[0].text.trim();
}

// ─────────────────────────────────────────────────────────────────────────────
//  WHATSAPP CLIENT
// ─────────────────────────────────────────────────────────────────────────────

function initWhatsApp() {
  if (waClient) return;   // already initialised

  log('info', 'Initialising WhatsApp client…');

  waClient = new Client({
    authStrategy: new LocalAuth({ dataPath: path.join(__dirname, '.wwebjs_auth') }),
    puppeteer: {
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    }
  });

  waClient.on('qr', async (qr) => {
    qrDataUrl = await qrcode.toDataURL(qr);
    waReady   = false;
    log('qr', 'QR code ready — scan in the dashboard');
    broadcast('qr', { qr: qrDataUrl });
  });

  waClient.on('authenticated', () => {
    log('info', 'WhatsApp authenticated ✓');
    broadcast('status', { waReady: false, authenticated: true });
  });

  waClient.on('ready', () => {
    waReady   = true;
    qrDataUrl = null;
    log('success', 'WhatsApp is ready ✓');
    broadcast('status', { waReady: true });
  });

  waClient.on('disconnected', (reason) => {
    waReady = false;
    waClient = null;
    log('warn', `WhatsApp disconnected: ${reason}`);
    broadcast('status', { waReady: false, disconnected: true });
  });

  waClient.initialize().catch(err => {
    log('error', `WhatsApp init failed: ${err.message}`);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  SEND LOOP
// ─────────────────────────────────────────────────────────────────────────────

async function runSendLoop(template) {
  if (runActive) return;
  runActive     = true;
  stopRequested = false;
  sessionLogs   = [];

  let contacts;
  try {
    contacts = loadContacts().slice(0, template.limit);
  } catch (e) {
    log('error', e.message);
    runActive = false;
    broadcast('done', { success: false });
    return;
  }

  log('info', `Loaded ${contacts.length} contacts from Excel`);
  broadcast('status', { runActive: true, total: contacts.length });

  let sent = 0, failed = 0;

  for (const contact of contacts) {
    if (stopRequested) {
      log('warn', 'Run stopped by user');
      break;
    }

    // ── generate message ──
    let message;
    try {
      message = await generateMessage(contact, template.hint);
      log('info', `✍ Generated for ${contact.name}`, { preview: message.substring(0, 60) + '…' });
    } catch (e) {
      log('error', `LLM failed for ${contact.name}: ${e.message}`);
      failed++;
      continue;
    }

    // ── send ──
    try {
      const chatId = `${contact.phone}@c.us`;
      await waClient.sendMessage(chatId, message);
      sent++;
      log('success', `✓ Sent to ${contact.name} (${contact.phone})`, {
        contact: contact.name,
        phone:   contact.phone,
        message,
        index:   contact.index
      });
    } catch (e) {
      failed++;
      log('error', `✗ Failed → ${contact.name} (${contact.phone}): ${e.message}`, {
        phone: contact.phone
      });
    }

    // ── delay ──
    if (contact !== contacts[contacts.length - 1]) {
      const delay = randomDelay(template.delay, template.jitter);
      const secs  = (delay / 1000).toFixed(1);
      log('info', `Waiting ${secs}s before next message…`);
      await sleep(delay);
    }
  }

  log('success', `Run complete — ${sent} sent, ${failed} failed`);
  runActive = false;
  broadcast('done', { success: true, sent, failed });
  broadcast('status', { runActive: false });

  // persist log
  fs.writeFileSync(LOG_FILE, JSON.stringify(sessionLogs, null, 2));
}

// ─────────────────────────────────────────────────────────────────────────────
//  API ROUTES
// ─────────────────────────────────────────────────────────────────────────────

// Server-Sent Events stream
app.get('/api/logs/stream', (req, res) => {
  res.setHeader('Content-Type',  'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection',    'keep-alive');
  res.flushHeaders();

  sseClients.push(res);

  // send current state immediately on connect
  res.write(`event: init\ndata: ${JSON.stringify({
    waReady,
    runActive,
    qr:   qrDataUrl,
    logs: sessionLogs.slice(-100)
  })}\n\n`);

  req.on('close', () => {
    sseClients = sseClients.filter(c => c !== res);
  });
});

// WhatsApp — init / status
app.post('/api/wa/init', (req, res) => {
  initWhatsApp();
  res.json({ ok: true, message: 'WhatsApp client starting…' });
});

app.get('/api/wa/status', (req, res) => {
  res.json({ waReady, runActive, hasQr: !!qrDataUrl });
});

// Template — get / save
app.get('/api/template', (req, res) => {
  res.json(readTemplate());
});

app.post('/api/template', (req, res) => {
  const { hint, delay, jitter, limit } = req.body;
  const current = readTemplate();
  const updated = {
    hint:   hint  !== undefined ? hint  : current.hint,
    delay:  delay !== undefined ? Number(delay)  : current.delay,
    jitter: jitter!== undefined ? Number(jitter) : current.jitter,
    limit:  limit !== undefined ? Number(limit)  : current.limit
  };
  saveTemplate(updated);
  res.json({ ok: true, template: updated });
});

// Contacts — preview
app.get('/api/contacts/preview', (req, res) => {
  try {
    const contacts = loadContacts();
    res.json({ count: contacts.length, sample: contacts.slice(0, 5) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Run — start / stop
app.post('/api/run/start', (req, res) => {
  if (!waReady)   return res.status(400).json({ error: 'WhatsApp not ready yet.' });
  if (runActive)  return res.status(400).json({ error: 'A run is already in progress.' });

  const template = readTemplate();
  res.json({ ok: true, message: 'Run started', template });
  runSendLoop(template);   // async — don't await here
});

app.post('/api/run/stop', (req, res) => {
  if (!runActive) return res.status(400).json({ error: 'No active run.' });
  stopRequested = true;
  res.json({ ok: true, message: 'Stop requested — will halt after current message.' });
});

// Logs — download
app.get('/api/logs/download', (req, res) => {
  if (!fs.existsSync(LOG_FILE)) return res.status(404).json({ error: 'No log file yet.' });
  res.download(LOG_FILE, 'outreach_log.json');
});

// ─────────────────────────────────────────────────────────────────────────────
//  START SERVER
// ─────────────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n  ┌──────────────────────────────────────────────┐`);
  console.log(`  │  WhatsApp Outreach Dashboard                 │`);
  console.log(`  │  http://localhost:${PORT}                       │`);
  console.log(`  └──────────────────────────────────────────────┘\n`);
  console.log(`  1. Open http://localhost:${PORT} in your browser`);
  console.log(`  2. Click "Connect WhatsApp" and scan the QR code`);
  console.log(`  3. Place your contacts.xlsx in this folder`);
  console.log(`  4. Edit the message hint, then click Run\n`);
});
