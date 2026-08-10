const express = require('express');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const Stripe = require('stripe');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const OPENAI_IMAGE_MODEL = process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2';
const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY;
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET;
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`;
const PACK_PRICE_CENTS = 499;
const PACK_CREDITS = 5;

const dataDir = path.join(__dirname, 'data');
const uploadsDir = path.join(__dirname, 'uploads');
const generatedDir = path.join(__dirname, 'generated');
for (const d of [dataDir, uploadsDir, generatedDir]) fs.mkdirSync(d, { recursive: true });

const dbFile = path.join(dataDir, 'petstar.json');
function readDb() {
  try { return JSON.parse(fs.readFileSync(dbFile, 'utf8')); }
  catch { return { users: {}, processedEvents: {} }; }
}
const db = readDb();
function saveDb() {
  const tmp = dbFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, dbFile);
}
function getUser(req) {
  const id = String(req.headers['x-user-id'] || 'demo-user').slice(0, 100);
  if (!db.users[id]) db.users[id] = { credits: 0, createdAt: new Date().toISOString() };
  return { id, user: db.users[id] };
}
function cleanup(file) { if (file) fs.promises.unlink(file).catch(() => {}); }

const upload = multer({
  dest: uploadsDir,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) =>
    cb(null, /^(image\/jpeg|image\/png|image\/webp)$/.test(file.mimetype))
});

// Stripe webhook MUST receive the raw body, before express.json().
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  if (!STRIPE_SECRET_KEY || !STRIPE_WEBHOOK_SECRET) return res.sendStatus(204);
  const stripe = new Stripe(STRIPE_SECRET_KEY);
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }
  if (db.processedEvents[event.id]) return res.json({ received: true });

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    if (session.payment_status === 'paid' && session.metadata?.user_id) {
      const userId = String(session.metadata.user_id);
      const credits = Number(session.metadata.credits || PACK_CREDITS);
      if (credits === PACK_CREDITS && Number(session.amount_total) === PACK_PRICE_CENTS) {
        if (!db.users[userId]) db.users[userId] = { credits: 0, createdAt: new Date().toISOString() };
        db.users[userId].credits += PACK_CREDITS;
        db.users[userId].lastPayment = { sessionId: session.id, at: new Date().toISOString(), credits };
      }
    }
  }
  db.processedEvents[event.id] = new Date().toISOString();
  saveDb();
  res.json({ received: true });
});

app.use(express.json({ limit: '1mb' }));
app.use(express.static(__dirname));
app.use('/uploads', express.static(uploadsDir));
app.use('/generated', express.static(generatedDir));

app.get('/api/config', (req, res) => res.json({
  price: PACK_PRICE_CENTS / 100,
  creditsPerPack: PACK_CREDITS,
  aiReady: Boolean(OPENAI_API_KEY),
  paymentsReady: Boolean(STRIPE_SECRET_KEY && STRIPE_WEBHOOK_SECRET),
  demoPurchases: process.env.DEMO_PURCHASES === 'true'
}));

app.get('/api/me/credits', (req, res) => {
  const { user } = getUser(req);
  res.json({ credits: user.credits });
});

// Test-only purchase. Disable in production by setting DEMO_PURCHASES=false.
app.post('/api/purchase/demo', (req, res) => {
  if (process.env.DEMO_PURCHASES !== 'true') return res.status(404).end();
  const { user } = getUser(req);
  user.credits += PACK_CREDITS;
  saveDb();
  res.json({ ok: true, credits: user.credits, mode: 'demo' });
});

app.post('/api/purchase/checkout', async (req, res) => {
  if (!STRIPE_SECRET_KEY) return res.status(503).json({ error: 'Pagamenti non configurati.' });
  const { id } = getUser(req);
  const stripe = new Stripe(STRIPE_SECRET_KEY);
  try {
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: 'eur',
          product_data: { name: 'Petstar — 5 trasformazioni' },
          unit_amount: PACK_PRICE_CENTS
        },
        quantity: 1
      }],
      success_url: `${PUBLIC_BASE_URL}/?payment=success`,
      cancel_url: `${PUBLIC_BASE_URL}/?payment=cancelled`,
      metadata: { user_id: id, credits: String(PACK_CREDITS) }
    });
    res.json({ url: session.url, sessionId: session.id });
  } catch (e) {
    res.status(502).json({ error: e.message || 'Impossibile creare il pagamento.' });
  }
});

function stylePrompt(style, petName) {
  const map = {
    'Astronauta': 'a premium cinematic astronaut portrait',
    'Principe/Principessa': 'an elegant royal prince or princess portrait',
    'Supereroe': 'a cinematic superhero portrait',
    'Mago/Maga': 'a magical fantasy wizard portrait',
    'Re/Regina': 'a majestic king or queen portrait',
    'Cavaliere': 'an epic medieval knight portrait'
  };
  return `${map[style] || 'a premium artistic portrait'} of the same pet from the supplied photo. Preserve species, face, fur pattern, eye color, distinctive markings, proportions and recognizable identity. Pet name: ${petName || 'the pet'}. Photorealistic animal, natural anatomy, detailed fur, premium composition, polished professional lighting. Do not add extra animals or change the animal's identity.`;
}

app.post('/api/transform', upload.single('photo'), async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'Foto non valida. Usa JPG, PNG o WEBP.' });
  const { user } = getUser(req);
  if (user.credits < 1) {
    await cleanup(file.path);
    return res.status(402).json({ error: 'Nessun credito disponibile. Acquista il pacchetto da €4,99.' });
  }

  // Reserve exactly one credit. Every failure path releases it.
  user.credits -= 1;
  saveDb();
  const jobId = crypto.randomUUID();

  try {
    if (!OPENAI_API_KEY) throw new Error('Generazione IA non configurata sul server.');
    const buffer = await fs.promises.readFile(file.path);
    const form = new FormData();
    form.append('model', OPENAI_IMAGE_MODEL);
    form.append('prompt', stylePrompt(req.body.style, req.body.petName));
    form.append('size', '1024x1024');
    form.append('quality', 'medium');
    form.append('image', new Blob([buffer], { type: file.mimetype }), file.originalname || 'pet.jpg');

    const response = await fetch('https://api.openai.com/v1/images/edits', {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
      body: form
    });
    const data = await response.json();
    if (!response.ok || !data.data?.[0]?.b64_json) {
      throw new Error(data.error?.message || 'Il servizio IA non ha restituito un’immagine.');
    }

    const outputPath = path.join(generatedDir, `${jobId}.png`);
    await fs.promises.writeFile(outputPath, Buffer.from(data.data[0].b64_json, 'base64'));
    await cleanup(file.path);
    saveDb();
    res.json({ id: jobId, imageUrl: `/generated/${jobId}.png`, credits: user.credits });
  } catch (e) {
    user.credits += 1;
    saveDb();
    await cleanup(file.path);
    res.status(502).json({ error: e.message || 'Generazione fallita.', credits: user.credits });
  }
});

app.get('/health', (req, res) => res.json({ ok: true, service: 'petstar', version: '0.6.0' }));
app.listen(PORT, () => console.log(`Petstar running at ${PUBLIC_BASE_URL}`));
