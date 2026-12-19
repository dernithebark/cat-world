// Vercel Serverless Function: /api/scores
// Používá Upstash Redis REST API (proměnné prostředí nastaví Vercel automaticky
// při propojení databáze přes Storage -> Upstash Redis).

const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const SCORES_KEY = 'kocici_svet_scores_v1';
const MAX_HISTORY = 200;
const ALLOWED_CATS = new Set(['mazak', 'gaucak', 'lovec', 'siamka']);

async function redisCommand(args) {
  if (!REDIS_URL || !REDIS_TOKEN) {
    throw new Error('Chybí proměnné prostředí pro Upstash Redis (KV_REST_API_URL / KV_REST_API_TOKEN).');
  }
  const res = await fetch(REDIS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${REDIS_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(args)
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Redis chyba (${res.status}): ${text}`);
  }
  const data = await res.json();
  return data.result;
}

function sanitizeName(raw) {
  return String(raw || '')
    .replace(/[<>&"'`]/g, '')
    .trim()
    .slice(0, 18) || 'Kočičí tulák';
}

function toSafeInt(val, max = 100000) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, max);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'GET') {
    try {
      const rawList = await redisCommand(['LRANGE', SCORES_KEY, 0, MAX_HISTORY - 1]);
      const history = (Array.isArray(rawList) ? rawList : [])
        .map((item) => {
          try {
            return typeof item === 'string' ? JSON.parse(item) : item;
          } catch (_) {
            return null;
          }
        })
        .filter(Boolean);

      const top = [...history]
        .sort((a, b) => (b.score - a.score) || (b.timeSec - a.timeSec))
        .slice(0, 20);

      return res.status(200).json({
        top,
        recent: history.slice(0, 20),
        total: history.length
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Chyba při čtení žebříčku.' });
    }
  }

  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const catId = ALLOWED_CATS.has(body.catId) ? body.catId : 'mazak';

      const entry = {
        name: sanitizeName(body.name),
        catId,
        score: toSafeInt(body.score, 5000),
        timeSec: toSafeInt(body.timeSec, 86400),
        mice: toSafeInt(body.mice, 500),
        bugs: toSafeInt(body.bugs, 1000),
        pets: toSafeInt(body.pets, 1000),
        createdAt: new Date().toISOString()
      };

      await redisCommand(['LPUSH', SCORES_KEY, JSON.stringify(entry)]);
      await redisCommand(['LTRIM', SCORES_KEY, 0, MAX_HISTORY - 1]);

      return res.status(201).json({ ok: true, entry });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Chyba při ukládání skóre.' });
    }
  }

  res.setHeader('Allow', 'GET, POST');
  return res.status(405).json({ error: 'Metoda není povolena.' });
}
