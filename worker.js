// ============================================================
// NnlGharPro Backend — Cloudflare Worker (Final Updated)
// Secrets required:
//   GOOGLE_MAPS_API_KEY
//   RAZORPAY_KEY_ID
//   RAZORPAY_KEY_SECRET
// KV binding: MAPS_CACHE
// ============================================================

const ALLOWED_ORIGINS = [
  'https://www.nnlgharpro.in',
  'https://nnlgharpro.in',
  'http://localhost:5500',
  'http://127.0.0.1:5500',
  'http://localhost:3000'
];

function getCorsOrigin(request) {
  const origin = request.headers.get('Origin') || '';
  if (ALLOWED_ORIGINS.includes(origin)) return origin;
  // Agar kisi aur domain se test kar rahe hain to fallback (testing ke liye)
  return ALLOWED_ORIGINS[0];
}

const CATEGORY_MAP = {
  'Grocery': 'grocery store',
  'Fashion': 'clothing store',
  'Electronics': 'electronics store',
  'Home Decor': 'home decor store',
  'Beauty & Personal Care': 'beauty salon',
  'Health & Wellness': 'hospital',
  'Gift Cards': 'gift shop',
  'Food & Restaurant': 'restaurant',
  'Mobility & Taxi': 'taxi service',
  'Financial Services': 'bank',
  'Cinema': 'cinema hall',
  'Mobile Deals': 'mobile phone shop',
  'Lab': 'diagnostic lab',
  'School': 'school',
  'Hotel': 'hotel',
  'Immigration': 'immigration consultant',
  'Services': 'local service',
  'ONEST': 'coaching institute',
  'Toys & Games': 'toy store',
  'Pharma': 'pharmacy'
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

async function rateLimit(env, ip, limit = 30, windowSec = 60) {
  const key = `rl_${ip}`;
  const raw = await env.MAPS_CACHE.get(key);
  let count = raw ? parseInt(raw, 10) : 0;
  if (count >= limit) return false;
  await env.MAPS_CACHE.put(key, String(count + 1), { expirationTtl: windowSec });
  return true;
}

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
      'X-Goog-FieldMask':
        'places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount,places.nationalPhoneNumber,places.websiteUri'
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
    address: p.formattedAddress || '',
    lat: p.location?.latitude,
    lng: p.location?.longitude,
    rating: p.rating || null,
    reviews: p.userRatingCount || 0,
    phone: p.nationalPhoneNumber || '',
    website: p.websiteUri || ''
  }));

  await env.MAPS_CACHE.put(cacheKey, JSON.stringify({ places }), { expirationTtl: 86400 });
  return { data: { places }, cache: 'MISS' };
}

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

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders(request) });
    }

    const url = new URL(request.url);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';

    try {
      if (!(await rateLimit(env, ip, 30, 60))) {
        return json({ success: false, error: 'Too many requests. Thodi der baad try karein.' }, 429, request);
      }

      if (url.pathname === '/health') {
        return json({ success: true, service: 'NnlGharPro backend', time: Date.now() }, 200, request);
      }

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
