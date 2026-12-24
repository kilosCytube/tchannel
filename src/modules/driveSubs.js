// src/modules/driveSubs.js
// Legendas que estao dentro dos MKV do Google Drive.
//
// O navegador toca o video do MKV mas ignora as legendas. O indice do arquivo
// (Cues) diz em que byte esta cada linha, entao buscamos so esses pedacinhos
// pelo proxy (/drive/<id>/parts/...), em blocos de 2 minutos um pouco antes de
// serem necessarios, e os colocamos numa faixa de legenda normal do player:
// o botao de legendas (CC) escolhe a faixa ou desliga.
//
// O texto vem de um arquivo de terceiros: vira so texto (VTTCue escapado).

import { getSetting, updateSettings } from "./settingsStore.js";

const MANIFEST = /^(https:\/\/img-upload\.tchannel-tv\.workers\.dev\/drive\/[A-Za-z0-9_-]{25,64})\.json$/;
const HEAD_BYTES = 64 * 1024;
const HEAD_RETRY_BYTES = 1024 * 1024;
const MAX_INDEX_BYTES = 2 * 1024 * 1024; // limite do proxy por pedido
const MAX_PARTS = 40;                    // idem
const TAIL = 2048;                       // folga para a ultima linha de cada trecho
const MAX_BLOCK = 64 * 1024;
const WINDOW_S = 120;
const TICK_MS = 1500;

// ---------- EBML (formato do MKV) ----------

function vint(b, at, keepMarker) {
    const first = b[at];
    if (!first) return null;
    let len = 1;
    while (!(first & (0x80 >> (len - 1)))) len++;
    if (at + len > b.length) return null;
    let v = keepMarker ? first : first & (0xff >> len);
    for (let k = 1; k < len; k++) v = v * 256 + b[at + k];
    return { v, next: at + len };
}

/** Elementos filhos entre `at` e `end`; `end` de um filho pode passar do que foi baixado. */
function* children(b, at, end) {
    while (at < end) {
        const id = vint(b, at, true);
        const size = id && vint(b, id.next, false);
        if (!size) return;
        yield { id: id.v, at: size.next, end: size.next + size.v };
        at = size.next + size.v;
    }
}

function uint(b, e) {
    let v = 0;
    for (let i = e.at; i < e.end; i++) v = v * 256 + b[i];
    return v;
}
const utf8 = u8 => new TextDecoder().decode(u8);
const text = (b, e) => utf8(b.subarray(e.at, e.end)).replace(/\0+$/, "");

/** Como o conteudo da faixa foi comprimido: null, { algo, strip } ou undefined (nao da para ler). */
function parseEncoding(b, e) {
    let found = null, count = 0;
    for (const enc of children(b, e.at, e.end)) {
        if (enc.id !== 0x6240) continue;
        count++;
        found = { algo: 0, strip: new Uint8Array(0) };
        for (const f of children(b, enc.at, enc.end)) {
            if (f.id === 0x5033 && uint(b, f) !== 0) return undefined; // criptografado
            if (f.id !== 0x5034) continue;
            for (const c of children(b, f.at, f.end)) {
                if (c.id === 0x4254) found.algo = uint(b, c);
                if (c.id === 0x4255) found.strip = b.slice(c.at, c.end);
            }
        }
    }
    if (count > 1 || (found && found.algo !== 0 && found.algo !== 3)) return undefined;
    return found;
}

/** Cabecalho do MKV: { segment, scale, cuesAt, tracks } (so faixas de legenda em texto), ou null. */
export function parseHead(b) {
    const ebml = vint(b, 0, true), size = ebml && vint(b, ebml.next, false);
    if (!size || ebml.v !== 0x1a45dfa3) return null;
    const seg = vint(b, size.next + size.v, true), segSize = seg && vint(b, seg.next, false);
    if (!segSize || seg.v !== 0x18538067) return null;
    const out = { segment: segSize.next, scale: 1000000, cuesAt: null, tracks: null };
    for (const el of children(b, segSize.next, b.length)) {
        if (el.id === 0x1f43b675 || el.end > b.length) break;
        if (el.id === 0x114d9b74) {                          // SeekHead: onde esta o indice
            for (const s of children(b, el.at, el.end)) {
                let id = 0, pos = null;
                for (const f of children(b, s.at, s.end)) {
                    if (f.id === 0x53ab) id = uint(b, f);
                    if (f.id === 0x53ac) pos = uint(b, f);
                }
                if (id === 0x1c53bb6b && pos !== null) out.cuesAt = segSize.next + pos;
            }
        } else if (el.id === 0x1549a966) {
            for (const f of children(b, el.at, el.end)) if (f.id === 0x2ad7b1) out.scale = uint(b, f) || out.scale;
        } else if (el.id === 0x1654ae6b) {
            out.tracks = [];
            for (const entry of children(b, el.at, el.end)) {
                if (entry.id !== 0xae) continue;
                const t = { number: 0, type: 0, codec: "", lang: "", name: "", isDefault: true, forced: false, setup: "", encoding: null };
                for (const f of children(b, entry.at, entry.end)) {
                    if (f.id === 0xd7) t.number = uint(b, f);
                    else if (f.id === 0x83) t.type = uint(b, f);
                    else if (f.id === 0x86) t.codec = text(b, f);
                    else if (f.id === 0x22b59d) t.lang = text(b, f);
                    else if (f.id === 0x22b59c) t.lang = t.lang || text(b, f);
                    else if (f.id === 0x536e) t.name = text(b, f);
                    else if (f.id === 0x88) t.isDefault = uint(b, f) === 1;
                    else if (f.id === 0x55aa) t.forced = uint(b, f) === 1;
                    else if (f.id === 0x63a2) t.setup = b.slice(f.at, f.end);
                    else if (f.id === 0x6d80) t.encoding = parseEncoding(b, f);
                }
                if (t.type === 17 && /^S_TEXT\/(ASS|SSA|UTF8)$/.test(t.codec) && t.encoding !== undefined) {
                    t.setup = t.codec === "S_TEXT/UTF8" ? "" : utf8(t.setup || new Uint8Array(0));
                    out.tracks.push(t);
                }
            }
        }
    }
    return out;
}

/** Indice: Map(faixa -> [{ time, cluster, rel, dur }]) com tempos em segundos. */
export function parseCues(b, scale) {
    const byTrack = new Map();
    const sec = scale / 1e9;
    for (const point of children(b, 0, b.length)) {
        if (point.id !== 0xbb || point.end > b.length) continue;
        let time = 0;
        for (const f of children(b, point.at, point.end)) {
            if (f.id === 0xb3) time = uint(b, f);
            if (f.id !== 0xb7) continue;
            const c = {};
            for (const p of children(b, f.at, f.end)) c[p.id] = uint(b, p);
            if (c[0xf7] === undefined || c[0xf1] === undefined || c[0xf0] === undefined) continue; // sem posicao exata
            if (!byTrack.has(c[0xf7])) byTrack.set(c[0xf7], []);
            byTrack.get(c[0xf7]).push({ time: time * sec, cluster: c[0xf1], rel: c[0xf0], dur: c[0xb2] === undefined ? null : c[0xb2] * sec, rawDur: c[0xb2] });
        }
    }
    return byTrack;
}

/** Trechos do arquivo que cobrem estas linhas: [{ start, end, first, items }]. */
export function planRanges(items, segment) {
    const out = [];
    const sorted = items.slice().sort((a, b) => a.cluster - b.cluster || a.rel - b.rel);
    let cur = null;
    for (const it of sorted) {
        // O cabecalho do cluster tem de 5 a 12 bytes; o tamanho exato se descobre no readRange
        if (!cur || cur.cluster !== it.cluster || it.rel - cur.last > 16 * 1024) {
            cur = { cluster: it.cluster, first: it.rel, last: it.rel, items: [] };
            out.push(cur);
        }
        cur.items.push(it);
        cur.last = it.rel;
    }
    for (const r of out) {
        r.start = segment + r.cluster + 5 + r.first;
        r.end = segment + r.cluster + 12 + r.last + TAIL;    // exclusivo
    }
    return out;
}

/** Um bloco de legenda em `at`: { data, dur } | { need: bytes que faltam ate o fim } | null. */
export function readBlock(b, at, track, rawDur) {
    const id = vint(b, at, true), size = id && vint(b, id.next, false);
    if (!size || (id.v !== 0xa0 && id.v !== 0xa3) || size.v > MAX_BLOCK) return null;
    const end = size.next + size.v;
    let from = size.next, to = end, dur = null;
    if (id.v === 0xa0) {
        const inner = vint(b, size.next, true), innerSize = inner && vint(b, inner.next, false);
        if (!innerSize || inner.v !== 0xa1 || innerSize.next + innerSize.v > end) return null;
        from = innerSize.next;
        to = from + innerSize.v;
    }
    const num = vint(b, from, false);
    if (!num || num.v !== track || (b[num.next + 2] & 0x06)) return null; // outra faixa, ou "lacing"
    if (end > b.length) return { need: end - at };
    if (id.v === 0xa0) {
        for (const f of children(b, size.next, end)) if (f.id === 0x9b) dur = uint(b, f);
        if (rawDur !== undefined && dur !== null && dur !== rawDur) return null;
    }
    return { data: b.slice(num.next + 3, to), dur };
}

/** Le as linhas de um trecho baixado. Linhas cortadas voltam em `missing`. */
export function readRange(range, bytes, track) {
    for (let header = 0; header < 8; header++) {
        const got = range.items.map(it => ({ it, at: header + it.rel - range.first, block: readBlock(bytes, header + it.rel - range.first, track, it.rawDur) }));
        if (!got[0].block) continue;
        return {
            found: got.filter(g => g.block && g.block.data).map(g => ({ it: g.it, data: g.block.data, dur: g.block.dur })),
            missing: got.filter(g => g.block && g.block.need).map(g => ({ start: range.start + g.at, end: range.start + g.at + g.block.need, it: g.it }))
        };
    }
    return { found: [], missing: [] };
}

async function decode(data, encoding) {
    if (!encoding) return data;
    if (encoding.algo === 3) {
        const out = new Uint8Array(encoding.strip.length + data.length);
        out.set(encoding.strip); out.set(data, encoding.strip.length);
        return out;
    }
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

// ---------- texto das legendas (ASS/SSA/SRT) ----------

/** Do cabecalho ASS: altura do quadro e, por estilo, italico e alinhamento. */
export function parseStyles(setup) {
    const styles = new Map();
    let format = null, height = 288;
    for (const line of String(setup || "").split(/\r?\n/)) {
        let m;
        if ((m = /^PlayResY:\s*(\d+)/i.exec(line))) height = Number(m[1]) || height;
        else if (/^\[Events\]/i.test(line)) break;
        else if ((m = /^Format:\s*(.*)$/i.exec(line))) format = m[1].split(",").map(x => x.trim().toLowerCase());
        else if (format && (m = /^Style:\s*(.*)$/i.exec(line))) {
            const v = m[1].split(",");
            const get = k => (v[format.indexOf(k)] || "").trim();
            styles.set(get("name").replace(/^\*/, ""), { italic: Number(get("italic")) !== 0, top: Number(get("alignment")) >= 7 });
        }
    }
    return { styles, height };
}

const escapeCue = t => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Texto ASS -> { text (VTT, escapado), plain, top, sign } ou null se nao ha o que mostrar. */
export function assText(raw, style, height) {
    const base = !!(style && style.italic);
    let italic = base, hidden = false, drawing = false, top = !!(style && style.top), sign = false;
    let vtt = "", plain = "";
    for (const part of raw.split(/(\{[^}]*\})/)) {
        if (part[0] === "{" && part.endsWith("}")) {
            let m;
            for (const tag of part.slice(1, -1).split("\\").slice(1)) {
                if ((m = /^i([01])$/.exec(tag.trim()))) italic = m[1] === "1";
                else if (/^r/.test(tag)) { italic = base; hidden = false; }
                else if ((m = /^p(\d+)$/.exec(tag.trim()))) drawing = m[1] !== "0";
                else if ((m = /^alpha&?H?([0-9a-f]{1,2})/i.exec(tag))) hidden = m[1].toUpperCase() === "FF";
                else if ((m = /^an([1-9])/.exec(tag))) top = Number(m[1]) >= 7;
                else if ((m = /^a(\d+)$/.exec(tag.trim()))) top = Number(m[1]) >= 5 && Number(m[1]) <= 7;
                else if ((m = /^(?:pos|move)\(\s*[-\d.]+\s*,\s*([-\d.]+)/.exec(tag))) { sign = true; top = Number(m[1]) < height * 0.75; }
            }
            continue;
        }
        if (!part || hidden || drawing) continue;
        const t = part.replace(/\\N/g, "\n").replace(/\\n/g, " ").replace(/\\h/g, "\u00a0");
        plain += t;
        vtt += italic && t.trim() ? "<i>" + escapeCue(t) + "</i>" : escapeCue(t);
    }
    plain = plain.replace(/[ \t]*\n[ \t]*/g, "\n").replace(/\n{2,}/g, "\n").trim();
    if (!plain) return null;
    return { text: vtt.replace(/\n{2,}/g, "\n").trim(), plain, top, sign };
}

/** Linha do MKV (ASS sem os tempos, ou SRT puro) -> como em assText. */
export function lineText(raw, codec, ass) {
    if (codec === "S_TEXT/UTF8") {
        const t = raw.replace(/\r/g, "").replace(/<(\/?)i>/gi, (_, end) => (end ? "{\\i0}" : "{\\i1}")).replace(/<\/?[a-z][^>]*>/gi, "");
        return assText(t, null, 288);
    }
    // ReadOrder, Layer, Style, Name, MarginL, MarginR, MarginV, Effect, Text
    const m = /^(?:[^,]*,){2}([^,]*),(?:[^,]*,){5}([\s\S]*)$/.exec(raw);
    return m ? assText(m[2], ass.styles.get(m[1].replace(/^\*/, "")), ass.height) : null;
}

/**
 * Junta repeticoes: camadas da mesma fala e placas animadas quadro a quadro
 * viram uma linha so; pedacos muito curtos de animacao saem.
 */
export function tidy(lines) {
    const out = [], last = new Map();
    for (const l of lines.slice().sort((a, b) => a.start - b.start || a.end - b.end)) {
        const prev = last.get(l.plain);
        if (prev && l.start <= prev.end + 0.1) {
            prev.end = Math.max(prev.end, l.end);
            continue;
        }
        const copy = Object.assign({}, l);
        out.push(copy);
        last.set(l.plain, copy);
    }
    return out.filter(l => l.end > l.start && (!l.sign || (l.end - l.start >= 0.7 && l.plain.length >= 3)));
}

// ---------- downloads ----------

/** Baixa os trechos [{start, end}] num pedido so; devolve um Uint8Array por trecho. */
async function fetchParts(base, ranges) {
    const res = await fetch(base + "/parts/" + ranges.map(r => r.start + "-" + (r.end - 1)).join(","), { credentials: "omit" });
    if (!res.ok) throw new Error("parts " + res.status);
    const all = new Uint8Array(await res.arrayBuffer());
    if (ranges.length === 1) return [all];
    let at = 0;
    return ranges.map(r => all.subarray(at, (at += r.end - r.start)));
}

async function fetchMany(base, ranges) {
    const out = [];
    for (let i = 0; i < ranges.length; i += MAX_PARTS) out.push(...await fetchParts(base, ranges.slice(i, i + MAX_PARTS)));
    return out;
}

/** Abre o arquivo: faixas de legenda que tem indice. */
export async function openFile(base) {
    let [bytes] = await fetchParts(base, [{ start: 0, end: HEAD_BYTES }]);
    let head = parseHead(bytes);
    if (head && !head.tracks) {
        [bytes] = await fetchParts(base, [{ start: 0, end: HEAD_RETRY_BYTES }]);
        head = parseHead(bytes);
    }
    if (!head || !head.tracks || !head.tracks.length || head.cuesAt === null) return null;
    const [cueHead] = await fetchParts(base, [{ start: head.cuesAt, end: head.cuesAt + 12 }]);
    const id = vint(cueHead, 0, true), size = id && vint(cueHead, id.next, false);
    if (!size || id.v !== 0x1c53bb6b || !size.v || size.v > MAX_INDEX_BYTES) return null;
    const from = head.cuesAt + size.next;
    const [cues] = await fetchParts(base, [{ start: from, end: from + size.v }]);
    const index = parseCues(cues, head.scale);
    const tracks = head.tracks.filter(t => index.has(t.number)).map(t => {
        const windows = new Map();
        for (const it of index.get(t.number)) {
            const w = Math.floor(it.time / WINDOW_S);
            if (!windows.has(w)) windows.set(w, []);
            windows.get(w).push(it);
        }
        return Object.assign(t, { windows, ass: parseStyles(t.setup) });
    });
    return tracks.length ? { base, segment: head.segment, scale: head.scale, tracks } : null;
}

/** Linhas prontas de um bloco de 2 minutos. */
export async function loadWindow(file, track, w) {
    const items = track.windows.get(w);
    if (!items) return [];
    const ranges = planRanges(items, file.segment);
    const found = [], missing = [];
    (await fetchMany(file.base, ranges)).forEach((bytes, i) => {
        const r = readRange(ranges[i], bytes, track.number);
        found.push(...r.found);
        missing.push(...r.missing);
    });
    if (missing.length) {
        (await fetchMany(file.base, missing)).forEach((bytes, i) => {
            const block = readBlock(bytes, 0, track.number, missing[i].it.rawDur);
            if (block && block.data) found.push({ it: missing[i].it, data: block.data, dur: block.dur });
        });
    }
    const lines = [];
    for (const f of found) {
        const dur = f.dur !== null ? f.dur * file.scale / 1e9 : f.it.dur;
        if (!dur) continue;
        let raw;
        try { raw = utf8(await decode(f.data, track.encoding)); } catch (e) { continue; }
        const t = lineText(raw, track.codec, track.ass);
        if (t) lines.push(Object.assign(t, { start: f.it.time, end: f.it.time + dur }));
    }
    return tidy(lines);
}

// ---------- player ----------

function trackLabel(t) {
    let lang = "";
    try { lang = t.lang && t.lang !== "und" ? new Intl.DisplayNames(["pt-BR"], { type: "language" }).of(t.lang) : ""; } catch (e) { lang = t.lang; }
    lang = lang ? lang[0].toUpperCase() + lang.slice(1) : "";
    return (t.name && lang ? `${t.name} (${lang})` : t.name || lang || "Legenda " + t.number).slice(0, 60);
}

let current = null; // { player, file, tracks: [{ info, tt, done, tries }] }

function addTrack(player, info) {
    const video = player.el().querySelector("video");
    const native = player.tech_ && player.tech_.featuresNativeTextTracks;
    return native && video ? video.addTextTrack("subtitles", trackLabel(info), info.lang) : player.addTextTrack("subtitles", trackLabel(info), info.lang);
}

async function attach(player, base) {
    const me = current = { player, file: null, tracks: [], busy: false };
    let file = null;
    try { file = await openFile(base); }
    catch (e) { console.warn("[DriveSubs] Sem legendas:", e); if (current === me) me.retryAt = Date.now() + 30000; return; }
    if (!file || current !== me || !window.PLAYER || window.PLAYER.player !== player) return;
    me.file = file;
    me.tracks = file.tracks.map(info => ({ info, tt: addTrack(player, info), done: new Set(), tries: new Map() }));
    me.tracks.forEach(t => { t.tt.mode = "disabled"; });
    if (getSetting("videoSubs")) {
        const pick = me.tracks.find(t => t.info.isDefault && !t.info.forced) || me.tracks.find(t => !t.info.forced) || me.tracks[0];
        pick.tt.mode = "showing";
    }
    // Ligar/desligar no botao CC vale para os proximos videos tambem
    const list = player.textTracks();
    setTimeout(() => {
        list.addEventListener("change", () => {
            if (current !== me || !window.PLAYER || window.PLAYER.player !== player) return;
            const on = me.tracks.some(t => t.tt.mode === "showing");
            if (on !== getSetting("videoSubs")) updateSettings({ videoSubs: on });
            tick();
        });
    }, 500);
    tick();
}

async function fill(me, time) {
    const t = me.tracks.find(x => x.tt.mode === "showing");
    if (!t || me.busy) return;
    const now = Math.floor(time / WINDOW_S);
    // O bloco anterior tambem: uma fala pode comecar nele e continuar neste
    const order = time % WINDOW_S < 15 ? [now, now - 1, now + 1] : [now, now + 1];
    const w = order.find(x => t.info.windows.has(x) && !t.done.has(x) && (t.tries.get(x) || 0) <= Date.now());
    if (w === undefined) return;
    me.busy = true;
    // O video.js recria cues do navegador e perde a posicao (line); com a classe dele, nao
    const own = !(me.player.tech_ && me.player.tech_.featuresNativeTextTracks) && window.vttjs && window.vttjs.VTTCue;
    const Cue = own || window.VTTCue;
    try {
        for (const l of await loadWindow(me.file, t.info, w)) {
            const cue = new Cue(l.start, l.end, l.text);
            if (l.top) cue.line = 0;
            t.tt.addCue(cue);
        }
        t.done.add(w);
    } catch (e) {
        console.warn("[DriveSubs] Trecho falhou, tentando de novo em 10 s:", e);
        t.tries.set(w, Date.now() + 10000);
    } finally {
        me.busy = false;
    }
    if (current === me && t.done.has(w)) tick();
}

function tick() {
    const P = window.PLAYER;
    const m = P && P.mediaType === "cm" && MANIFEST.exec(String(P.mediaId || ""));
    const player = m && P.player;
    if (!player || !player.el || !player.el()) { current = null; return; }
    if (!current || current.player !== player || (current.retryAt && Date.now() > current.retryAt)) {
        if (!(P.sources || []).some(s => s.type === "video/webm")) return; // MP4: nada para ler
        attach(player, m[1]);
        return;
    }
    if (current.file) fill(current, player.currentTime() || 0);
}

function init() {
    setInterval(() => { try { tick(); } catch (e) { console.error("[DriveSubs]", e); } }, TICK_MS);
}

export default { init };
