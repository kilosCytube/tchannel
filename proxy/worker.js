// tchannel proxy (Cloudflare Worker)
//
// 1. Receives an image pasted in the tchannel chat and forwards it to
//    imgbb (temporary, deleted after 24h, the default) or catbox (permanent).
// 2. Plays public Google Drive videos (see "Google Drive videos" below).
//
// It exists because browsers can't upload to those hosts directly and read
// the link back (no CORS), and because the imgbb key must stay secret.
// Security rules, from the 2026-12-12 audits:
// - Images: upload only. Viewers never load images from here (they load via
//   wsrv.nl). Drive videos are the one thing viewers load from here (below).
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

// ---------- Google Drive videos ----------
//
// GET /drive/<id>.json returns a CyTube custom-media manifest for a public
// Drive video, so CyTube plays it with its own player (no userscript).
// Google removed get_video_info (CyTube's and the userscripts' lookup), so:
// - The video comes from Drive's public download link (supports seeking,
//   needs no account), relayed through /drive/<id>/video below, because
//   Drive refuses to serve it to players on other sites.
// - Title comes from the download's filename header.
// - Duration is read from the file itself (MP4 "mvhd" or WebM/MKV "Info") with a
//   few small Range requests. Nothing is stored; replies are cached 1 hour.
// No Google account or key is used. Only CyTube's server calls this route.

const DRIVE_ID = /^[A-Za-z0-9_-]{25,64}$/;
const DRIVE_FIRST_BYTES = 64 * 1024;
const DRIVE_MAX_HOPS = 12;
const DRIVE_TIMEOUT_MS = 10000;
const DRIVE_TYPES = {
    "video/mp4": { kind: "mp4", contentType: "video/mp4" },
    "video/x-m4v": { kind: "mp4", contentType: "video/mp4" },
    "video/quicktime": { kind: "mp4", contentType: "video/mp4" },
    "video/webm": { kind: "webm", contentType: "video/webm" }
};
// MKV: Drive labels it x-matroska or just octet-stream, so for octet-stream the
// filename decides. The first video and audio tracks must use codecs browsers can
// play (checked in mkvPlayable). It is sent as video/webm, the same container
// family, because CyTube only knows that label. Subtitles inside are read by the channel script (/parts below).
const MKV_FORMAT = { kind: "mkv", contentType: "video/webm" };
const MKV_VIDEO = ["V_VP8", "V_VP9", "V_AV1", "V_MPEG4/ISO/AVC"];
const MKV_AUDIO = /^(A_OPUS|A_VORBIS|A_FLAC|A_MPEG\/L3|A_AAC.*)$/;
const MKV_RETRY_BYTES = 1024 * 1024;

/** Playable format of a Drive reply, from its headers, or null. */
function driveFormat(res) {
    const type = (res.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (Object.hasOwn(DRIVE_TYPES, type)) return DRIVE_TYPES[type];
    if (type === "video/x-matroska" || type === "video/matroska") return MKV_FORMAT;
    if (type === "application/octet-stream" && /\.mkv$/i.test(driveTitle(res.headers.get("Content-Disposition"), 1000))) return MKV_FORMAT;
    return null;
}
const DRIVE_LIMIT = { max: 60, windowMs: 10 * 60 * 1000 };
const driveHits = new Map();

export function driveSourceUrl(id) {
    return `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
}

/** Up to `max` bytes of a response body, then the rest is dropped (in case a Range is ignored). */
async function readUpTo(res, max) {
    if (!res.body) return new Uint8Array(0);
    const reader = res.body.getReader();
    const parts = [];
    let n = 0;
    while (n < max) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        n += value.length;
    }
    try { await reader.cancel(); } catch (e) { /* already closed */ }
    return concat(parts).subarray(0, max);
}

/** Bytes [start, start+len) of the file, or null. Sends no client data upstream. */
async function driveRange(id, start, len) {
    const res = await fetch(driveSourceUrl(id), {
        headers: { "Range": `bytes=${start}-${start + len - 1}`, "User-Agent": "tchannel-drive/1.0" },
        redirect: "follow",
        signal: AbortSignal.timeout(DRIVE_TIMEOUT_MS)
    });
    if (res.status !== 206 && !(res.status === 200 && start === 0)) {
        try { await res.body?.cancel(); } catch (e) { /* ignore */ }
        return { status: res.status, bytes: null, res };
    }
    const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(res.headers.get("Content-Range") || "");
    if (res.status === 206 && (!m || Number(m[1]) !== start)) return { status: 502, bytes: null, res };
    const total = m ? Number(m[3]) : Number(res.headers.get("Content-Length")) || 0;
    return { status: res.status, bytes: await readUpTo(res, len), total, res };
}

const u32 = (b, i) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const u64 = (b, i) => u32(b, i) * 4294967296 + u32(b, i + 4);

/** Duration in seconds from an "mvhd" box body (after its 8-byte header), or null. */
export function parseMvhd(b) {
    if (b.length < 20) return null;
    const v1 = b[0] === 1;
    if (v1 && b.length < 32) return null;
    const scale = v1 ? u32(b, 20) : u32(b, 12);
    const dur = v1 ? u64(b, 24) : u32(b, 16);
    if (!scale || !dur || dur === 0xffffffff) return null;
    return dur / scale;
}

/** MP4/MOV: walk top-level boxes to "moov", then its children to "mvhd". `read(start, len)` returns bytes or null. */
export async function mp4Duration(first, total, read) {
    let pos = 0, hops = 0;
    const header = async at => {
        let b = at + 16 <= first.length ? first.subarray(at, at + 16) : null;
        if (!b) { if (++hops > DRIVE_MAX_HOPS) return null; b = await read(at, 16); }
        if (!b || b.length < 8) return null;
        let size = u32(b, 0), head = 8;
        const type = String.fromCharCode(b[4], b[5], b[6], b[7]);
        if (size === 1) { if (b.length < 16) return null; size = u64(b, 8); head = 16; }
        else if (size === 0) size = total - at;
        if (size < head) return null;
        return { type, size, head };
    };
    while (pos + 8 <= total) {
        const box = await header(pos);
        if (!box) return null;
        if (box.type === "moov") {
            let child = pos + box.head;
            const end = Math.min(pos + box.size, total);
            while (child + 8 <= end) {
                const c = await header(child);
                if (!c) return null;
                if (c.type === "mvhd") {
                    const at = child + c.head;
                    let body = at + 32 <= first.length ? first.subarray(at, at + 32) : null;
                    if (!body) { if (++hops > DRIVE_MAX_HOPS) return null; body = await read(at, 32); }
                    return body ? parseMvhd(body) : null;
                }
                child += c.size;
            }
            return null;
        }
        pos += box.size;
    }
    return null;
}

/** WebM/Matroska: Duration from Segment > Info, within the first bytes. Null if not found. */
export function webmDuration(b) {
    let i = 0;
    const vint = (keepMarker) => {
        const first = b[i];
        if (first === undefined || first === 0) return null;
        let len = 1;
        while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
        if (len > 8 || i + len > b.length) return null;
        let v = keepMarker ? first : first & (0xff >> len);
        let unknown = !keepMarker && v === (0xff >> len);
        for (let k = 1; k < len; k++) { v = v * 256 + b[i + k]; if (b[i + k] !== 0xff) unknown = false; }
        i += len;
        return { v, unknown };
    };
    const readFloat = (at, len) => {
        const dv = new DataView(b.buffer, b.byteOffset + at, len);
        return len === 4 ? dv.getFloat32(0) : len === 8 ? dv.getFloat64(0) : NaN;
    };
    const readUint = (at, len) => { let v = 0; for (let k = 0; k < len; k++) v = v * 256 + b[at + k]; return v; };

    const ebml = vint(true), ebmlSize = vint(false);
    if (!ebml || ebml.v !== 0x1a45dfa3 || !ebmlSize || ebmlSize.unknown) return null;
    i += ebmlSize.v;
    const seg = vint(true), segSize = vint(false);
    if (!seg || seg.v !== 0x18538067 || !segSize) return null;
    while (i < b.length) {
        const id = vint(true), size = vint(false);
        if (!id || !size || size.unknown) return null;
        if (id.v === 0x1549a966) {                       // Info
            const end = Math.min(i + size.v, b.length);
            let scale = 1000000, duration = null;
            while (i < end) {
                const cid = vint(true), csize = vint(false);
                if (!cid || !csize || i + csize.v > b.length) return null;
                if (cid.v === 0x2ad7b1) scale = readUint(i, csize.v);
                if (cid.v === 0x4489) duration = readFloat(i, csize.v);
                i += csize.v;
            }
            if (!duration || !isFinite(duration) || !scale) return null;
            return duration * scale / 1e9;
        }
        if (id.v === 0x1f43b675) return null;            // first Cluster: Info should have come before
        i += size.v;
    }
    return null;
}

/**
 * Tracks of an MKV, from its first bytes: [{ type, codec, profile }], or null if
 * they aren't there. type 1 = video, 2 = audio; profile is the H.264 profile.
 * Entries cut off by the end of `b` are left out.
 */
export function mkvTracks(b) {
    const vint = (at, keepMarker) => {
        const first = b[at];
        if (!first) return null;
        let len = 1;
        while (!(first & (0x80 >> (len - 1)))) len++;
        if (at + len > b.length) return null;
        let v = keepMarker ? first : first & (0xff >> len);
        for (let k = 1; k < len; k++) v = v * 256 + b[at + k];
        return { v, next: at + len };
    };
    /** Children between `at` and `end`; stops at the first one that is cut off. */
    const children = function* (at, end) {
        while (at < end) {
            const id = vint(at, true);
            const size = id && vint(id.next, false);
            if (!size) return;
            yield { id: id.v, at: size.next, end: size.next + size.v };
            at = size.next + size.v;
        }
    };
    const ebml = vint(0, true), ebmlSize = ebml && vint(ebml.next, false);
    if (!ebmlSize || ebml.v !== 0x1a45dfa3) return null;
    const seg = vint(ebmlSize.next + ebmlSize.v, true), segSize = seg && vint(seg.next, false);
    if (!segSize || seg.v !== 0x18538067) return null;
    for (const el of children(segSize.next, b.length)) {
        if (el.id === 0x1f43b675) return null;           // first Cluster: Tracks should have come before
        if (el.id !== 0x1654ae6b) continue;
        const tracks = [];
        for (const entry of children(el.at, Math.min(el.end, b.length))) {
            if (entry.id !== 0xae || entry.end > b.length) continue;
            const t = { type: 0, codec: "", profile: 0 };
            for (const f of children(entry.at, entry.end)) {
                if (f.end > entry.end) break;
                if (f.id === 0x83) t.type = b[f.at];
                if (f.id === 0x86) t.codec = String.fromCharCode(...b.subarray(f.at, Math.min(f.end, f.at + 40))).replace(/\0+$/, "");
                if (f.id === 0x63a2 && f.end - f.at > 1) t.profile = b[f.at + 1]; // avcC: version, profile, ...
            }
            tracks.push(t);
        }
        return tracks;
    }
    return null;
}

/** Can browsers play these tracks? (No HEVC, no 10-bit H.264, no AC3/DTS.) */
export function mkvPlayable(tracks) {
    const video = tracks.find(t => t.type === 1), audio = tracks.find(t => t.type === 2);
    if (!video || !MKV_VIDEO.includes(video.codec)) return false;
    if (video.codec === "V_MPEG4/ISO/AVC" && ![66, 77, 88, 100].includes(video.profile)) return false;
    return !audio || MKV_AUDIO.test(audio.codec);
}

/** Filename from Content-Disposition, cleaned up for use as a title. */
export function driveTitle(disposition, max = 100) {
    const d = disposition || "";
    let name = null;
    const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(d);
    if (star) { try { name = decodeURIComponent(star[1].trim()); } catch (e) { name = null; } }
    if (!name) { const q = /filename\s*=\s*"([^"]*)"/i.exec(d) || /filename\s*=\s*([^;]+)/i.exec(d); if (q) name = q[1].trim(); }
    name = (name || "").replace(/[\u0000-\u001f\u007f<>"`]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
    return name || "Google Drive video";
}

function driveError(status, error) {
    return new Response(JSON.stringify({ error }), {
        status,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
    });
}

async function handleDrive(request, env, id, ctx) {
    if (!DRIVE_ID.test(id)) return driveError(400, "bad_id");

    const cache = typeof caches !== "undefined" ? caches.default : null;
    const cacheKey = new Request(`https://drive-manifest.internal/${id}`);
    if (cache) {
        const hit = await cache.match(cacheKey);
        if (hit) return hit;
    }

    const now = Date.now();
    const key = await personKey(request.headers.get("CF-Connecting-IP") || "unknown", env, now);
    for (const [k, v] of driveHits) if (now - v.start > DRIVE_LIMIT.windowMs) driveHits.delete(k);
    const entry = driveHits.get(key) || { start: now, count: 0 };
    if (++entry.count > DRIVE_LIMIT.max) return driveError(429, "rate_limited");
    driveHits.set(key, entry);

    let head;
    try {
        head = await driveRange(id, 0, DRIVE_FIRST_BYTES);
    } catch (e) {
        return driveError(502, "drive_unreachable");
    }
    if (!head.bytes) return driveError(head.status === 404 || head.status === 403 ? 404 : 502, "not_available");

    const type = (head.res.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    // Private files, quota pages and virus-scan pages come back as HTML
    if (type === "text/html") return driveError(404, "not_public_or_quota");
    const fmt = driveFormat(head.res);
    if (!fmt) return driveError(415, "unsupported_format");

    const read = async (start, len) => {
        try { const r = await driveRange(id, start, len); return r.status === 206 ? r.bytes : null; }
        catch (e) { return null; }
    };
    if (fmt.kind === "mkv") {
        let tracks = mkvTracks(head.bytes);
        if (!tracks || !tracks.some(t => t.type === 1)) { // large headers: look further once
            const more = await read(0, MKV_RETRY_BYTES);
            if (more) { head.bytes = more; tracks = mkvTracks(more); }
        }
        if (!tracks || !mkvPlayable(tracks)) return driveError(415, "unsupported_format");
    }
    let duration = null;
    try {
        duration = fmt.kind === "mp4"
            ? await mp4Duration(head.bytes, head.total || head.bytes.length, read)
            : webmDuration(head.bytes);
    } catch (e) {
        duration = null;
    }
    if (!duration || !isFinite(duration) || duration <= 0 || duration > 24 * 3600) return driveError(422, "no_duration");

    const manifest = {
        title: driveTitle(head.res.headers.get("Content-Disposition")),
        duration: Math.round(duration * 1000) / 1000,
        sources: [{ url: `${new URL(request.url).origin}/drive/${id}/video`, contentType: fmt.contentType, quality: 720 }]
    };
    const res = new Response(JSON.stringify(manifest), {
        status: 200,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=3600",
            "X-Content-Type-Options": "nosniff",
            "Access-Control-Allow-Origin": "*"
        }
    });
    if (cache) {
        const put = cache.put(cacheKey, res.clone());
        if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
    }
    return res;
}

// GET /drive/<id>/video relays the video bytes. Drive refuses to serve video
// to players on other sites (403 when the browser says "cross-site"), so the
// Worker fetches it and passes it on. Nothing is stored or cached.
// - Only for players on cytu.be (Referer check), so it isn't a free video host
//   for other sites.
// - Only the viewer's Range header is sent to Google; nothing else of theirs.
// - Only MP4/WebM/MKV video is passed on; anything else (HTML pages, other files) is refused.
const RELAY_REFERERS = ["https://cytu.be/"];
const RELAY_LIMIT = { max: 1200, windowMs: 10 * 60 * 1000 }; // video players make many range requests
const relayHits = new Map();

function relayError(status, error) {
    return new Response(JSON.stringify({ error }), {
        status,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
    });
}

/** Referer and per-viewer limit, for the relay and the parts below. Null if allowed. */
async function relayGuard(request, env) {
    const referer = request.headers.get("Referer") || "";
    if (!RELAY_REFERERS.some(r => referer.startsWith(r))) return relayError(403, "referer");

    const now = Date.now();
    const key = await personKey(request.headers.get("CF-Connecting-IP") || "unknown", env, now);
    for (const [k, v] of relayHits) if (now - v.start > RELAY_LIMIT.windowMs) relayHits.delete(k);
    const entry = relayHits.get(key) || { start: now, count: 0 };
    if (++entry.count > RELAY_LIMIT.max) return relayError(429, "rate_limited");
    relayHits.set(key, entry);
    return null;
}

// GET /drive/<id>/parts/<a>-<b>,<c>-<d>,... returns small pieces of an MKV/WebM
// joined together. The channel script uses it to read the subtitles stored inside
// (index first, then only the bytes of the lines about to be shown), because
// browsers ignore them. Same rules as the relay; the sizes are capped, and the
// pieces may be kept in Cloudflare's cache for 1 hour so viewers share them.
const PARTS_MAX = 40;                        // Worker requests may make 50 fetches
const PARTS_MAX_BYTES = 2 * 1024 * 1024;

async function handleParts(request, env, id, list, ctx) {
    if (!DRIVE_ID.test(id)) return relayError(400, "bad_id");
    const parts = list.split(",").map(p => { const m = /^(\d{1,13})-(\d{1,13})$/.exec(p); return m ? { start: Number(m[1]), len: Number(m[2]) - Number(m[1]) + 1 } : null; });
    if (parts.length > PARTS_MAX || parts.some(p => !p || p.len < 1) || parts.reduce((n, p) => n + p.len, 0) > PARTS_MAX_BYTES) return relayError(416, "bad_range");
    const refused = await relayGuard(request, env);
    if (refused) return refused;

    const cache = typeof caches !== "undefined" ? caches.default : null;
    const cacheKey = new Request(`https://drive-parts.internal/${id}/${list}`);
    const hit = cache && await cache.match(cacheKey);
    if (hit) return hit;

    const got = new Array(parts.length);
    let next = 0, failed = null;
    const work = async () => {
        while (next < parts.length && !failed) {
            const i = next++;
            try {
                const r = await driveRange(id, parts[i].start, parts[i].len);
                const fmt = r.bytes && driveFormat(r.res);
                if (!fmt || fmt.kind === "mp4") failed = r.status === 403 || r.status === 404 ? 404 : 502;
                // A single piece may end at the end of the file; with several, the lengths must match
                else if (parts.length > 1 && r.bytes.length !== parts[i].len) failed = 502;
                else got[i] = r.bytes;
            } catch (e) { failed = 502; }
        }
    };
    await Promise.all([1, 2, 3, 4, 5, 6].map(work)); // Workers allow 6 connections at a time
    if (failed) return relayError(failed, "not_available");

    const res = new Response(concat(got), {
        status: 200,
        headers: {
            "Content-Type": "application/octet-stream",
            "Cache-Control": "public, max-age=3600",
            "Access-Control-Allow-Origin": "https://cytu.be",
            "X-Content-Type-Options": "nosniff"
        }
    });
    if (cache) {
        const put = cache.put(cacheKey, res.clone());
        if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
    }
    return res;
}

async function handleRelay(request, env, id) {
    if (!DRIVE_ID.test(id)) return relayError(400, "bad_id");
    const refused = await relayGuard(request, env);
    if (refused) return refused;

    const range = request.headers.get("Range");
    const headers = { "User-Agent": "tchannel-drive/1.0" };
    if (range) {
        if (!/^bytes=\d*-\d*$/.test(range) || range === "bytes=-") return relayError(416, "bad_range");
        headers["Range"] = range;
    }
    let up;
    try {
        up = await fetch(driveSourceUrl(id), {
            method: request.method === "HEAD" ? "HEAD" : "GET",
            headers,
            redirect: "follow",
            signal: AbortSignal.timeout(DRIVE_TIMEOUT_MS)
        });
    } catch (e) {
        return relayError(502, "drive_unreachable");
    }
    const fmt = driveFormat(up);
    if ((up.status !== 200 && up.status !== 206 && up.status !== 416) || !fmt) {
        try { await up.body?.cancel(); } catch (e) { /* ignore */ }
        return relayError(up.status === 403 || up.status === 404 ? 404 : 502, "not_available");
    }
    const out = new Headers({
        "Content-Type": fmt.contentType,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Disposition": "inline"
    });
    for (const h of ["Content-Length", "Content-Range"]) {
        const v = up.headers.get(h);
        if (v) out.set(h, v);
    }
    return new Response(request.method === "HEAD" ? null : up.body, { status: up.status, headers: out });
}

export default {
    async fetch(request, env = {}, ctx) {
        const origin = request.headers.get("Origin") || "";
        const path = new URL(request.url).pathname;

        const drive = /^\/drive\/([^/]+)\.json$/.exec(path);
        if (drive && (request.method === "GET" || request.method === "HEAD")) {
            return handleDrive(request, env, drive[1], ctx);
        }
        const relay = /^\/drive\/([^/]+)\/video$/.exec(path);
        if (relay && (request.method === "GET" || request.method === "HEAD")) {
            return handleRelay(request, env, relay[1]);
        }
        const parts = /^\/drive\/([^/]+)\/parts\/([\d,-]{3,1200})$/.exec(path);
        if (parts && request.method === "GET") {
            return handleParts(request, env, parts[1], parts[2], ctx);
        }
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
