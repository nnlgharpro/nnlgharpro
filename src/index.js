export default {
  async fetch(request, env, ctx) {
    // CORS headers taaki frontend se call kar sakein
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };

    // OPTIONS request handle karein (CORS preflight)
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    const url = new URL(request.url);

    // 1. Endpoint: /nearby-places
    if (url.pathname === '/nearby-places' && request.method === 'POST') {
      try {
        const { lat, lng, radius = 5000, type = 'restaurant' } = await request.json();

        if (!lat || !lng) {
          return new Response(JSON.stringify({ error: 'Latitude and Longitude required' }), {
            status: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }

        // Google Places API (New) call
        const googleRes = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': env.GOOGLE_PLACES_API_KEY, // API Key Cloudflare dashboard se aayegi
            'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress' // Sirf zaroori fields
          },
          body: JSON.stringify({
            includedTypes: [type],
            maxResultCount: 20,
            locationRestriction: {
              circle: {
                center: { latitude: lat, longitude: lng },
                radius: radius
              }
            }
          })
        });

        const data = await googleRes.json();

        if (!googleRes.ok) {
          return new Response(JSON.stringify({ error: data.error?.message || 'Google API Error' }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }

        // Data clean karein
        const places = data.places || [];
        const cleanPlaces = places.map(place => ({
          placeId: place.id,
          name: place.displayName?.text || 'Unknown',
          address: place.formattedAddress || 'Address not available'
        }));

        return new Response(JSON.stringify({ success: true, places: cleanPlaces }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });

      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // 2. Endpoint: /register-provider (Provider ko register karne ke liye)
    if (url.pathname === '/register-provider' && request.method === 'POST') {
      try {
        const { placeId, name, address, phone, items } = await request.json();

        // Yahan aapko Firestore mein save karna hoga (Firebase Admin SDK use karke)
        // Abhi ke liye hum sirf success return kar rahe hain
        
        return new Response(JSON.stringify({ success: true, message: 'Provider registered (Firestore logic add karein)' }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });

      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // Default response
    return new Response('Not Found', { status: 404, headers: corsHeaders });
  }
};
