// tchannel upload proxy (Cloudflare Worker)
//
// Receives an image pasted in the tchannel chat and forwards it to
// imgbb (temporary, deleted after 24h, the default) or catbox (permanent).
//
// It exists because browsers can't upload to those hosts directly and read
// the link back (no CORS), and because the imgbb key must stay secret.
// Security rules, from the 2026-12-12 audits:
// - Upload only. Viewers never load anything from here (they load via wsrv.nl).
// - Every upload needs a Cloudflare Turnstile token from a real visitor on
//   cytu.be (the Origin header alone can be faked by scripts).
// - Accept images only, identified by their bytes (PNG, JPEG, GIF, WebP).
//   No SVG. Client filename and type are ignored.
// - Photo metadata (EXIF/GPS, XMP, text chunks) is removed before upload.
// - Size cap and per-person rate limit (hashed IP, salt changes daily).
// - Nothing is logged. The client's headers are never forwarded upstream.
// - Secrets (env.IMGBB_KEY, env.TURNSTILE_SECRET) are Worker secrets, never
//   in this file, and are never sent back to the client.
// - Upstream replies are only passed on if they look exactly like an image
//   file link on the expected host; anything else becomes a generic error.
//   imgbb's delete link is never passed on.

const ALLOWED_ORIGINS = ["https://cytu.be"];
const TURNSTILE_HOSTNAME = "cytu.be";
const TURNSTILE_ACTION = "upload";
const MAX_BYTES = 8 * 1024 * 1024;          // 8 MB
const RATE_LIMIT = { max: 10, windowMs: 10 * 60 * 1000 }; // 10 uploads / 10 min / person
const UPSTREAM_TIMEOUT_MS = 25000;
const TEMP_SECONDS = 24 * 60 * 60;          // imgbb deletes temporary uploads after this

const IMGBB_URL = /^https:\/\/i\.ibb\.co\/[A-Za-z0-9]{4,16}\/[A-Za-z0-9._-]{1,64}\.(png|jpe?g|gif|webp)$/i;
const CATBOX_URL = /^https:\/\/files\.catbox\.moe\/[a-z0-9]{4,16}\.(png|jpe?g|gif|webp)$/i;
// Upstream error text is only passed on if it is short plain words (e.g. "No file!"), for diagnosis
const SAFE_NOTE = /^[A-Za-z0-9 .,!?'()-]{1,60}$/;

const HOSTS = {
    temp: {
        url: "https://api.imgbb.com/1/upload",
        expires: "24h",
        needs: "IMGBB_KEY",
        fields: env => ({ key: env.IMGBB_KEY, expiration: String(TEMP_SECONDS), name: "image" }),
        fileField: "image",
        parse(status, text) {
            let j = null;
            try { j = JSON.parse(text); } catch (e) { /* not JSON */ }
            const url = j && j.data && j.data.url;
            if (status === 200 && typeof url === "string" && IMGBB_URL.test(url)) return { url };
            const msg = j && j.error && j.error.message;
            return { note: typeof msg === "string" && SAFE_NOTE.test(msg) ? msg : null };
        }
    },
    perm: {
        url: "https://catbox.moe/user/api.php",
        expires: null,
        needs: null,
        // Anonymous catbox upload: the docs say to leave userhash out entirely
        fields: () => ({ reqtype: "fileupload" }),
        fileField: "fileToUpload",
        parse(status, text) {
            const t = text.trim();
            if (status === 200 && CATBOX_URL.test(t)) return { url: t };
            return { note: SAFE_NOTE.test(t) ? t : null };
        }
    }
};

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

// ---------- metadata removal (returns null if the file is malformed) ----------

function concat(parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}

/** JPEG: drop APP1 (EXIF/GPS, XMP), APP3-APP13, APP15 and comments. Keeps JFIF, ICC colour (APP2), Adobe (APP14). */
function stripJpeg(b) {
    const parts = [b.subarray(0, 2)];
    let i = 2;
    while (i + 1 < b.length) {
        if (b[i] !== 0xff) return null;
        const marker = b[i + 1];
        if (marker === 0xff) { i++; continue; }                      // fill byte
        if (marker === 0xda) { parts.push(b.subarray(i)); return concat(parts); } // image data: copy the rest
        if (marker === 0xd9) { parts.push(b.subarray(i, i + 2)); return concat(parts); }
        if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { parts.push(b.subarray(i, i + 2)); i += 2; continue; }
        if (i + 3 >= b.length) return null;
        const len = (b[i + 2] << 8) | b[i + 3];
        if (len < 2 || i + 2 + len > b.length) return null;
        const drop = marker === 0xe1 || (marker >= 0xe3 && marker <= 0xef && marker !== 0xee) || marker === 0xfe;
        if (!drop) parts.push(b.subarray(i, i + 2 + len));
        i += 2 + len;
    }
    return null;
}

/** PNG: drop eXIf and text/time chunks. */
function stripPng(b) {
    const DROP = ["eXIf", "tEXt", "zTXt", "iTXt", "tIME"];
    const parts = [b.subarray(0, 8)];
    let i = 8;
    while (i + 12 <= b.length) {
        const len = ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
        const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
        const end = i + 12 + len;
        if (end > b.length) return null;
        if (!DROP.includes(type)) parts.push(b.subarray(i, end));
        i = end;
        if (type === "IEND") return concat(parts);
    }
    return null;
}

/** WebP: drop EXIF and XMP chunks and clear their flags. */
function stripWebp(b) {
    const parts = [];
    let i = 12;
    while (i + 8 <= b.length) {
        const type = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
        const size = (b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24)) >>> 0;
        const end = i + 8 + size + (size & 1);
        if (end > b.length) return null;
        if (type !== "EXIF" && type !== "XMP ") {
            const chunk = b.slice(i, end);
            if (type === "VP8X" && size >= 1) chunk[8] &= ~0x0c; // clear EXIF (0x08) and XMP (0x04) flags
            parts.push(chunk);
        }
        i = end;
    }
    if (i !== b.length || parts.length === 0) return null;
    const body = concat(parts);
    const out = new Uint8Array(12 + body.length);
    out.set(b.subarray(0, 12));
    const riff = out.length - 8;
    out[4] = riff & 0xff; out[5] = (riff >> 8) & 0xff; out[6] = (riff >> 16) & 0xff; out[7] = (riff >>> 24) & 0xff;
    out.set(body, 12);
    return out;
}

/** The image without metadata, or null if it can't be parsed. GIFs carry no photo metadata. */
export function stripMetadata(bytes, kind) {
    try {
        if (kind.ext === "jpg") return stripJpeg(bytes);
        if (kind.ext === "png") return stripPng(bytes);
        if (kind.ext === "webp") return stripWebp(bytes);
        return bytes;
    } catch (e) {
        return null;
    }
}

// ---------- rate limit ----------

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

// ---------- bot check ----------

/** True only if Cloudflare confirms the token came from a visitor on cytu.be, for an upload. */
async function verifyHuman(token, env) {
    if (typeof token !== "string" || !token || token.length > 2048) return false;
    const body = new FormData();
    body.append("secret", env.TURNSTILE_SECRET);
    body.append("response", token);
    try {
        const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
            method: "POST",
            body,
            signal: AbortSignal.timeout(10000)
        });
        const j = await res.json();
        return j.success === true && j.hostname === TURNSTILE_HOSTNAME && j.action === TURNSTILE_ACTION;
    } catch (e) {
        return false;
    }
}

// ---------- responses ----------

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

// ---------- upload ----------

/** multipart/form-data body built by hand, so it is sent with an exact Content-Length (no chunking). */
export function buildMultipart(fields, fileField, fileName, fileType, bytes) {
    const boundary = "----tchannel" + crypto.randomUUID().replace(/-/g, "");
    const enc = new TextEncoder();
    const parts = [];
    for (const [k, v] of Object.entries(fields)) {
        parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    }
    parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${fileName}"\r\nContent-Type: ${fileType}\r\n\r\n`));
    parts.push(bytes);
    parts.push(enc.encode(`\r\n--${boundary}--\r\n`));
    return { body: concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function upload(bytes, kind, mode, env) {
    const host = HOSTS[mode];
    const { body, contentType } = buildMultipart(host.fields(env), host.fileField, "image." + kind.ext, kind.type, bytes);

    // A fresh request: none of the uploader's headers (IP, cookies, browser) go upstream
    const res = await fetch(host.url, {
        method: "POST",
        body,
        headers: {
            "User-Agent": "tchannel-upload-proxy/1.0",
            "Content-Type": contentType,
            "Content-Length": String(body.length)
        },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });
    const result = host.parse(res.status, await res.text());
    if (!result.url) return { failed: true, status: res.status, note: result.note || null };
    return { url: result.url, expires: host.expires };
}

async function handleUpload(request, env, origin) {
    if (!ALLOWED_ORIGINS.includes(origin)) return json(403, { error: "origin" }, origin);

    const length = Number(request.headers.get("Content-Length"));
    if (!length) return json(411, { error: "length" }, origin);
    if (length > MAX_BYTES + 64 * 1024) return json(413, { error: "too_large" }, origin);

    if (!env.TURNSTILE_SECRET) return json(503, { error: "not_configured" }, origin);

    if (!(await withinLimit(request, env, Date.now()))) return json(429, { error: "rate_limited" }, origin);

    let form;
    try {
        form = await request.formData();
    } catch (e) {
        return json(400, { error: "bad_form" }, origin);
    }

    if (!(await verifyHuman(form.get("cf-turnstile-response"), env))) return json(403, { error: "bot_check" }, origin);

    const file = form.get("file");
    if (!file || typeof file === "string") return json(400, { error: "no_file" }, origin);
    if (file.size > MAX_BYTES) return json(413, { error: "too_large" }, origin);

    const raw = new Uint8Array(await file.arrayBuffer());
    const kind = sniffImage(raw);
    if (!kind) return json(415, { error: "not_image" }, origin);
    const bytes = stripMetadata(raw, kind);
    if (!bytes) return json(415, { error: "not_image" }, origin); // malformed: refuse rather than upload with metadata

    const mode = form.get("mode") === "perm" ? "perm" : "temp";
    const needs = HOSTS[mode].needs;
    if (needs && !env[needs]) return json(503, { error: "not_configured" }, origin);

    let result;
    try {
        result = await upload(bytes, kind, mode, env);
    } catch (e) {
        result = { failed: true, status: 0 }; // network error or timeout
    }
    // Only the upstream's status code and a short plain-words note are passed on, for diagnosis
    if (result.failed) return json(502, { error: "upstream", mode, upstreamStatus: Number(result.status) || 0, upstreamNote: result.note || null }, origin);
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
