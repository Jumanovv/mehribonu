import { MongoClient } from 'mongodb';
import { createHash } from 'node:crypto';

const uri = process.env.MONGODB_URI;
const DB = process.env.MONGODB_DB || 'mehribonu';

// Ulanishni funksiya chaqiruvlari orasida qayta ishlatish
let clientPromise = globalThis._mongoClientPromise;
function getClient() {
  if (!uri) throw new Error('MONGODB_URI sozlanmagan');
  if (!clientPromise) {
    clientPromise = new MongoClient(uri, { maxPoolSize: 5 }).connect();
    globalThis._mongoClientPromise = clientPromise;
  }
  return clientPromise;
}

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);

const escapeHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function formatDate(d) {
  try {
    return d.toLocaleString('uz-UZ', { timeZone: 'Asia/Tashkent', dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  }
}

// Yangi tilakni Telegramga yuborish (sozlanmagan bo'lsa jim o'tkazib yuboriladi)
async function notifyTelegram({ name, text, createdAt }) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return;

  const message = [
    '💌 <b>Mehribonu uchun yangi tilak</b>',
    '',
    `<b>Kimdan:</b> ${escapeHtml(name)}`,
    '',
    escapeHtml(text),
    '',
    `🕒 ${escapeHtml(formatDate(createdAt))}`,
  ].join('\n').slice(0, 4000);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: message, parse_mode: 'HTML', disable_web_page_preview: true }),
      signal: controller.signal,
    });
    if (!r.ok) {
      const desc = await r.json().then(j => j?.description).catch(() => '');
      console.error(`Telegramga yuborib bo'lmadi: HTTP ${r.status}${desc ? ` - ${desc}` : ''}`);
    }
  } catch (e) {
    // Xato obyektida URL (token) bo'lishi mumkin, shuning uchun faqat nomi va xabari
    console.error(`Telegramga yuborib bo'lmadi: ${e?.name === 'AbortError' ? 'vaqt tugadi' : e?.name || 'xato'}`);
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  let col;
  try {
    col = (await getClient()).db(DB).collection('wishes');
  } catch (e) {
    console.error(e);
    return res.status(503).json({ error: "Ma'lumotlar bazasiga ulanib bo'lmadi" });
  }

  try {
    if (req.method === 'GET') {
      const docs = await col.find({}, { projection: { name: 1, text: 1, createdAt: 1 } })
        .sort({ createdAt: -1 }).limit(100).toArray();
      return res.status(200).json(docs.map(d => ({ id: String(d._id), name: d.name, text: d.text, createdAt: d.createdAt })));
    }

    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
      const name = clean(body?.name, 40) || "Do'st";
      const text = clean(body?.text, 400);
      if (text.length < 2) return res.status(400).json({ error: 'Tilak juda qisqa' });

      // Spamdan himoya: bitta manzildan 10 daqiqada 5 tadan ko'p emas
      const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
      const ipHash = createHash('sha256').update(ip + DB).digest('hex').slice(0, 32);
      const since = new Date(Date.now() - 10 * 60 * 1000);
      if (await col.countDocuments({ ipHash, createdAt: { $gt: since } }) >= 5) {
        return res.status(429).json({ error: "Juda ko'p tilak yuborildi, birozdan keyin urinib ko'ring" });
      }

      const doc = { name, text, createdAt: new Date(), ipHash };
      const r = await col.insertOne(doc);
      await notifyTelegram(doc);
      return res.status(201).json({ id: String(r.insertedId), name, text, createdAt: doc.createdAt });
    }

    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Ruxsat etilmagan' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server xatosi' });
  }
}
