const configuredOrigins = (Deno.env.get('SAFEZONE_ALLOWED_ORIGIN') || '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean);

// Keep local development available while still using an explicit allowlist.
const allowedOrigins = new Set([
    'http://127.0.0.1:5502',
    'http://localhost:5502',
    ...configuredOrigins
]);

function originForRequest(request?: Request) {
    const requestOrigin = request?.headers.get('Origin') || '';
    return allowedOrigins.has(requestOrigin) ? requestOrigin : '';
}

export function corsHeaders(request?: Request) {
    const headers = new Headers({
        'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, accept',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Max-Age': '86400',
        'Content-Type': 'application/json'
    });
    const origin = originForRequest(request);
    if (origin) {
        headers.set('Access-Control-Allow-Origin', origin);
        headers.set('Vary', 'Origin');
    }
    return headers;
}

export function json(body: unknown, status = 200, request?: Request) {
    return new Response(JSON.stringify(body), {
        status,
        headers: corsHeaders(request)
    });
}

export function errorJson(message: string, status = 400, request?: Request) {
    return json({ error: message }, status, request);
}

export function optionsResponse(request: Request) {
    return new Response(null, {
        status: 204,
        headers: corsHeaders(request)
    });
}
