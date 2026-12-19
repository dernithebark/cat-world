const REDIS_URL =
  process.env.KV_REST_API_URL ||
  process.env.UPSTASH_REDIS_REST_URL ||
  process.env.STORAGE_REST_API_URL;
const REDIS_TOKEN =
  process.env.KV_REST_API_TOKEN ||
  process.env.UPSTASH_REDIS_REST_TOKEN ||
  process.env.STORAGE_REST_API_TOKEN;
const SCORES_KEY = 'kocici_svet_scores_v1';
const MAX_TOP = 10;
const ALLOWED_CATS = new Set(['mazak', 'gaucak', 'lovec', 'siamka']);

async function redisCommand(args) {
  if (!REDIS_URL || !REDIS_TOKEN) {
    throw new Error('Chybí proměnné prostředí pro Upstash Redis (KV_REST_API_URL / UPSTASH_REDIS_REST_URL).');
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
      const rawList = await redisCommand(['LRANGE', SCORES_KEY, 0, MAX_TOP * 5]);
      const parsed = (Array.isArray(rawList) ? rawList : [])
        .map((item) => {
          try {
            return typeof item === 'string' ? JSON.parse(item) : item;
          } catch (_) {
            return null;
          }
        })
        .filter(Boolean);

      // Sloučit duplicitní jména a ponechat jen TOP 10
      const byName = new Map();
      for (const row of parsed) {
        const key = sanitizeName(row.name).toLowerCase();
        const prev = byName.get(key);
        if (!prev || (row.score > prev.score) || (row.score === prev.score && row.timeSec >= prev.timeSec)) {
          byName.set(key, row);
        }
      }
      const top = [...byName.values()]
        .sort((a, b) => (b.score - a.score) || (b.timeSec - a.timeSec))
        .slice(0, MAX_TOP);
      const recent = [...byName.values()]
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        .slice(0, MAX_TOP);

      return res.status(200).json({
        top,
        recent,
        total: top.length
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

      const rawList = await redisCommand(['LRANGE', SCORES_KEY, 0, MAX_TOP * 5]);
      const parsed = (Array.isArray(rawList) ? rawList : [])
        .map((item) => {
          try {
            return typeof item === 'string' ? JSON.parse(item) : item;
          } catch (_) {
            return null;
          }
        })
        .filter(Boolean);

      const byName = new Map();
      for (const row of parsed) {
        const key = sanitizeName(row.name).toLowerCase();
        const prev = byName.get(key);
        if (!prev || (row.score > prev.score) || (row.score === prev.score && row.timeSec >= prev.timeSec)) {
          byName.set(key, row);
        }
      }
      const myKey = entry.name.toLowerCase();
      const prevMine = byName.get(myKey);
      if (!prevMine || (entry.score > prevMine.score) || (entry.score === prevMine.score && entry.timeSec >= prevMine.timeSec)) {
        byName.set(myKey, entry);
      }

      const nextTop = [...byName.values()]
        .sort((a, b) => (b.score - a.score) || (b.timeSec - a.timeSec))
        .slice(0, MAX_TOP);

      await redisCommand(['DEL', SCORES_KEY]);
      for (let i = nextTop.length - 1; i >= 0; i--) {
        await redisCommand(['LPUSH', SCORES_KEY, JSON.stringify(nextTop[i])]);
      }

      return res.status(201).json({ ok: true, entry, top: nextTop });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Chyba při ukládání skóre.' });
    }
  }

  res.setHeader('Allow', 'GET, POST');
  return res.status(405).json({ error: 'Metoda není povolena.' });
}
