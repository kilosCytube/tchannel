// tchannel upload proxy (Cloudflare Worker)
//
// Receives an image pasted in the tchannel chat and forwards it to
// Litterbox (temporary, default) or catbox (permanent).
//
// It exists because browsers can't upload to those hosts directly (no CORS /
// browser requests blocked). Security rules, from the 2026-12-12 audit:
// - Upload only. Viewers never load anything from here (they load via wsrv.nl).
// - Accept images only, identified by their bytes (PNG, JPEG, GIF, WebP).
//   No SVG. Client filename and type are ignored.
// - Size cap and per-person rate limit (hashed IP, salt changes daily).
// - Nothing is logged. The client's headers are never forwarded upstream.
// - Upstream replies are only passed on if they look exactly like a
//   catbox/litterbox file link; anything else becomes a generic error.

const ALLOWED_ORIGINS = ["https://cytu.be"];
const MAX_BYTES = 8 * 1024 * 1024;          // 8 MB
const RATE_LIMIT = { max: 10, windowMs: 10 * 60 * 1000 }; // 10 uploads / 10 min / person
const UPSTREAM_TIMEOUT_MS = 25000;

const HOSTS = {
    temp: { url: "https://litterbox.catbox.moe/resources/internals/api.php", fields: { reqtype: "fileupload", time: "24h" }, expires: "24h" },
    perm: { url: "https://catbox.moe/user/api.php", fields: { reqtype: "fileupload", userhash: "" }, expires: null }
};
const RESULT_URL = /^https:\/\/(files|litter)\.catbox\.moe\/[a-z0-9]{4,16}\.(png|jpe?g|gif|webp)$/i;

// ---------------------------------------------------------------------------

/** File type from its first bytes, or null. */
export function sniffImage(bytes) {
    const b = bytes;
    const ascii = (start, s) => s.split("").every((ch, i) => b[start + i] === ch.charCodeAt(0));
    if (b.length >= 8 && b[0] === 0x89 && ascii(1, "PNG") && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a)
        return { ext: "png", type: "image/png" };
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
        return { ext: "jpg", type: "image/jpeg" };
    if (b.length >= 6 && (ascii(0, "GIF87a") || ascii(0, "GIF89a")))
        return { ext: "gif", type: "image/gif" };
    if (b.length >= 12 && ascii(0, "RIFF") && ascii(8, "WEBP"))
        return { ext: "webp", type: "image/webp" };
    return null;
}

// Two limits, both must pass:
// - env.UPLOAD_LIMIT, Cloudflare's Rate Limiting binding (set in the dashboard:
//   3 uploads per 60 s), shared across Cloudflare's servers.
// - A local count of RATE_LIMIT per Worker instance (best effort: Cloudflare
//   runs many instances, and each keeps its own short-lived count).
const localHits = new Map();
function localLimit(key, now) {
    for (const [k, v] of localHits) if (now - v.start > RATE_LIMIT.windowMs) localHits.delete(k);
    const entry = localHits.get(key) || { start: now, count: 0 };
    entry.count++;
    localHits.set(key, entry);
    return entry.count <= RATE_LIMIT.max;
}

async function personKey(ip, env, now) {
    const day = new Date(now).toISOString().slice(0, 10); // salt changes every day
    const data = new TextEncoder().encode(`${env.RL_SECRET || "tchannel"}|${day}|${ip}`);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    return Array.from(hash.slice(0, 16), x => x.toString(16).padStart(2, "0")).join("");
}

async function withinLimit(request, env, now) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const key = await personKey(ip, env, now);
    if (env.UPLOAD_LIMIT && typeof env.UPLOAD_LIMIT.limit === "function") {
        try {
            const { success } = await env.UPLOAD_LIMIT.limit({ key });
            if (!success) return false;
        } catch (e) { /* binding unavailable: the local count still applies */ }
    }
    return localLimit(key, now);
}

function corsHeaders(origin) {
    const h = {
        "Vary": "Origin",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer"
    };
    if (ALLOWED_ORIGINS.includes(origin)) {
        h["Access-Control-Allow-Origin"] = origin;
        h["Access-Control-Allow-Methods"] = "POST, OPTIONS";
        h["Access-Control-Allow-Headers"] = "Content-Type";
        h["Access-Control-Max-Age"] = "86400";
    }
    return h;
}

function json(status, body, origin) {
    return new Response(JSON.stringify(body), {
        status,
        headers: Object.assign({ "Content-Type": "application/json; charset=utf-8" }, corsHeaders(origin))
    });
}

async function upload(bytes, kind, mode) {
    const host = HOSTS[mode];
    const form = new FormData();
    for (const [k, v] of Object.entries(host.fields)) form.append(k, v);
    form.append("fileToUpload", new File([bytes], "image." + kind.ext, { type: kind.type }));

    // A fresh request: none of the uploader's headers (IP, cookies, browser) go upstream
    const res = await fetch(host.url, {
        method: "POST",
        body: form,
        headers: { "User-Agent": "tchannel-upload-proxy/1.0" },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });
    const text = (await res.text()).trim();
    if (!res.ok || !RESULT_URL.test(text)) return { failed: true, status: res.status };
    return { url: text, expires: host.expires };
}

async function handleUpload(request, env, origin) {
    if (!ALLOWED_ORIGINS.includes(origin)) return json(403, { error: "origin" }, origin);

    const length = Number(request.headers.get("Content-Length"));
    if (!length) return json(411, { error: "length" }, origin);
    if (length > MAX_BYTES + 64 * 1024) return json(413, { error: "too_large" }, origin);

    if (!(await withinLimit(request, env, Date.now()))) return json(429, { error: "rate_limited" }, origin);

    let form;
    try {
        form = await request.formData();
    } catch (e) {
        return json(400, { error: "bad_form" }, origin);
    }
    const file = form.get("file");
    if (!file || typeof file === "string") return json(400, { error: "no_file" }, origin);
    if (file.size > MAX_BYTES) return json(413, { error: "too_large" }, origin);

    const bytes = new Uint8Array(await file.arrayBuffer());
    const kind = sniffImage(bytes);
    if (!kind) return json(415, { error: "not_image" }, origin);

    const mode = form.get("mode") === "perm" ? "perm" : "temp";
    let result;
    try {
        result = await upload(bytes, kind, mode);
    } catch (e) {
        result = { failed: true, status: 0 }; // network error or timeout
    }
    // Only the upstream's status code is passed on (a number, for diagnosis), never its text
    if (result.failed) return json(502, { error: "upstream", mode, upstreamStatus: Number(result.status) || 0 }, origin);
    return json(200, result, origin);
}

export default {
    async fetch(request, env = {}) {
        const origin = request.headers.get("Origin") || "";
        const path = new URL(request.url).pathname;

        if (request.method === "OPTIONS") {
            return new Response(null, { status: ALLOWED_ORIGINS.includes(origin) ? 204 : 403, headers: corsHeaders(origin) });
        }
        if (path === "/upload" && request.method === "POST") {
            return handleUpload(request, env, origin);
        }
        if (path === "/" && request.method === "GET") {
            return new Response("ok", { headers: Object.assign({ "Content-Type": "text/plain" }, corsHeaders(origin)) });
        }
        return json(404, { error: "not_found" }, origin);
    }
};
