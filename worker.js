// ============================================================
// NnlGharPro Backend — Cloudflare Worker (Final + Pincode API)
// Secrets: GOOGLE_MAPS_API_KEY, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET
// KV Binding: MAPS_CACHE
// ============================================================

const ALLOWED_ORIGINS = [
  'https://www.nnlgharpro.in',
  'https://nnlgharpro.in',
  'http://localhost:5500'
];

function getCorsOrigin(request) {
  const origin = request.headers.get('Origin') || '';
  return ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
}

const CATEGORY_MAP = {
  'Grocery': 'grocery store',
  'Food & Restaurant': 'restaurant',
  'Pharma': 'pharmacy',
  'Electronics': 'electronics store',
  'Home Decor': 'home decor store',
  'Services': 'local service',
  'Financial Services': 'bank'
};

function corsHeaders(request) {
  return {
    'Access-Control-Allow-Origin': getCorsOrigin(request),
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Content-Type': 'application/json'
  };
}

function json(data, status = 200, request = null) {
  return new Response(JSON.stringify(data), { status, headers: corsHeaders(request) });
}

// ---------- Rate Limit ----------
async function rateLimit(env, ip, limit = 60, windowSec = 60) {
  const key = `rl_${ip}`;
  const raw = await env.MAPS_CACHE.get(key);
  let count = raw ? parseInt(raw, 10) : 0;
  if (count >= limit) return false;
  await env.MAPS_CACHE.put(key, String(count + 1), { expirationTtl: windowSec });
  return true;
}

// ---------- Pincode Lookup (KV Cache + Free API Fallback) ----------
async function lookupPincode(env, pincode) {
  // 1. KV cache check (fast, zero cost)
  const cached = await env.MAPS_CACHE.get(`pin_${pincode}`, {
    type: 'json',
    cacheTtl: 3600
  });
  if (cached) {
    return { success: true, ...cached, source: 'kv_cache' };
  }

  // 2. Fallback 1: api.dharun.dev (free, no key, CORS enabled)
  try {
    const res = await fetch(`https://api.dharun.dev/v1/pincode/${pincode}`);
    if (res.ok) {
      const data = await res.json();
      const d = data.data || {};
      const result = {
        district: d.district || '',
        state: d.state || '',
        name: d.offices?.[0]?.name || ''
      };
      await env.MAPS_CACHE.put(`pin_${pincode}`, JSON.stringify(result), {
        expirationTtl: 86400 * 30
      });
      return { success: true, ...result, source: 'dharun_api' };
    }
  } catch (e) {}

  // 3. Fallback 2: searchpincode.in (free, 19,586 pincodes, CORS enabled)
  try {
    const res = await fetch(`https://searchpincode.in/api/pincode/${pincode}`);
    if (res.ok) {
      const data = await res.json();
      const result = {
        district: data.district || data.District || '',
        state: data.state || data.State || '',
        name: data.post_office_name || data.Name || ''
      };
      await env.MAPS_CACHE.put(`pin_${pincode}`, JSON.stringify(result), {
        expirationTtl: 86400 * 30
      });
      return { success: true, ...result, source: 'searchpincode_api' };
    }
  } catch (e) {}

  // 4. Fallback 3: India Post API
  try {
    const res = await fetch(`https://api.postalpincode.in/pincode/${pincode}`);
    const data = await res.json();
    const payload = Array.isArray(data) ? data[0] : data;
    if (payload?.Status === 'Success' && payload.PostOffice?.length) {
      const po = payload.PostOffice[0];
      const result = { district: po.District || '', state: po.State || '', name: po.Name || '' };
      await env.MAPS_CACHE.put(`pin_${pincode}`, JSON.stringify(result), {
        expirationTtl: 86400 * 30
      });
      return { success: true, ...result, source: 'india_post' };
    }
  } catch (e) {}

  return { success: false, error: 'Pincode not found' };
}

// ---------- Google Places Search (Cost Optimized) ----------
async function searchPlaces(env, category, pincode) {
  const catQuery = CATEGORY_MAP[category] || category || 'store';
  const cacheKey = `places_${catQuery}_${pincode}`;

  const cached = await env.MAPS_CACHE.get(cacheKey, { type: 'text' });
  if (cached) return { data: JSON.parse(cached), cache: 'HIT' };

  const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': env.GOOGLE_MAPS_API_KEY,
      'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress'
    },
    body: JSON.stringify({
      textQuery: `${catQuery} in ${pincode} India`,
      languageCode: 'en',
      maxResultCount: 20
    })
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error('Google Places error: ' + err);
  }

  const data = await res.json();
  const places = (data.places || []).map(p => ({
    placeId: p.id,
    name: p.displayName?.text || '',
    address: p.formattedAddress || ''
  }));

  await env.MAPS_CACHE.put(cacheKey, JSON.stringify({ places }), { expirationTtl: 86400 * 7 });
  return { data: { places }, cache: 'MISS' };
}

// ---------- Razorpay Order ----------
async function createOrder(env, amountInRupees, receipt) {
  const amountPaise = Math.round(Number(amountInRupees) * 100);
  if (!Number.isFinite(amountPaise) || amountPaise < 100) {
    throw new Error('Invalid amount');
  }

  const auth = btoa(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`);
  const res = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Basic ${auth}`
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency: 'INR',
      receipt: receipt || 'nnl_' + Date.now(),
      payment_capture: 1
    })
  });

  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.description || 'Razorpay order failed');
  return data;
}

// ---------- Main Handler ----------
export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders(request) });
    }

    const url = new URL(request.url);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';

    try {
      if (!(await rateLimit(env, ip, 60, 60))) {
        return json({ success: false, error: 'Too many requests' }, 429, request);
      }

      if (url.pathname === '/health') {
        return json({ success: true, service: 'NnlGharPro backend', time: Date.now() }, 200, request);
      }

      // PINCODE LOOKUP
      if (url.pathname === '/pincode-check' && request.method === 'POST') {
        const body = await request.json();
        const { pincode } = body;

        if (!/^\d{6}$/.test(String(pincode || ''))) {
          return json({ success: false, error: 'Valid 6-digit pincode daalein' }, 400, request);
        }

        const result = await lookupPincode(env, pincode);
        return json(result, 200, request);
      }

      // NEARBY PLACES
      if (url.pathname === '/nearby-places' && request.method === 'POST') {
        const body = await request.json();
        const { category, pincode } = body;

        if (!/^\d{6}$/.test(String(pincode || ''))) {
          return json({ success: false, error: 'Valid 6-digit pincode daalein' }, 400, request);
        }
        if (!category) {
          return json({ success: false, error: 'Category zaroori hai' }, 400, request);
        }

        const { data, cache } = await searchPlaces(env, category, pincode);
        return json({ success: true, cache, places: data.places }, 200, request);
      }

      // CREATE ORDER
      if (url.pathname === '/create-order' && request.method === 'POST') {
        const body = await request.json();
        const { amount, receipt } = body;
        const order = await createOrder(env, amount, receipt);
        return json({
          success: true,
          order_id: order.id,
          amount: order.amount,
          currency: order.currency,
          key_id: env.RAZORPAY_KEY_ID
        }, 200, request);
      }

      return json({ success: false, error: 'Route not found' }, 404, request);
    } catch (e) {
      return json({ success: false, error: e.message || 'Server error' }, 500, request);
    }
  }
};
