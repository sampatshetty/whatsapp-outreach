# WA Outreach — Local Dashboard

Personalised WhatsApp outreach from Excel, with a live dashboard.

## Setup (5 minutes)

### 1. Prerequisites
- Node.js 18+ installed
- Your WhatsApp account accessible on this machine

### 2. Install
```bash
cd whatsapp-outreach
npm install
```

### 3. Set your Anthropic API key
```bash
# Mac/Linux
export ANTHROPIC_API_KEY=sk-ant-...

# Windows PowerShell
$env:ANTHROPIC_API_KEY="sk-ant-..."
```

### 4. Prepare your Excel file
Place a file named `contacts.xlsx` in this folder.

**Required columns (column names are case-insensitive):**

| Column   | Required | Notes                                      |
|----------|----------|--------------------------------------------|
| phone    | ✅        | Include country code, e.g. 919876543210    |
| name     | ✅        | First name or full name                    |
| company  | Optional | Adds context to the generated message      |
| context  | Optional | Any note — last meeting, shared interest…  |

Example:
```
phone           name      company         context
919876543210    Rahul     Acme Corp       Met at SaaStr, discussed partnerships
6581234567      Priya     FintechSG       Warm intro from Shoubhik
```

### 5. Run
```bash
node server.js
```

Open `http://localhost:3000` in your browser.

---

## How it works

1. **Connect WhatsApp** — click the button, scan the QR code once. Session is saved; no re-scan on future runs.
2. **Edit hint** — give Claude a 1–2 sentence context about why you're reaching out. This shapes every message.
3. **Set delay** — 12s base + 5s jitter is recommended. Go higher for larger lists.
4. **Click Run** — messages are generated one-by-one (Haiku, max 150 tokens each) and sent with the configured delay.
5. **Live log** — watch every message as it's generated and sent. Export the full log as JSON when done.

---

## Excel columns cheat sheet

The more context columns you fill, the better the personalisation:

- **context**: "Met at Indonesia fintech summit", "Referred by Shoubhik", "Former client from 2023 engagement"
- **company**: Used to reference their org naturally in the message
- **name**: Used as the greeting — use first name for warmth

---

## Cost estimate (Anthropic Haiku)

~$0.001 per message. 50 contacts ≈ $0.05. 500 contacts ≈ $0.50.
