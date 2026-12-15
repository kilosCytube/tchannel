// src/modules/playlistExtras.js
//
// Fila de videos e historico:
// - cada video da fila ganha miniatura (via wsrv.nl, nunca direto do site) e
//   uma etiqueta com quem adicionou
// - os seus videos ficam destacados; "Meus" mostra so eles e quando o
//   proximo seu deve comecar
// - historico do que tocou enquanto voce estava na sala (so no seu navegador)
import { injectStyle, myName, placeNear, keepChatAtBottom } from "./chatCore.js";
import { proxiedImageUrl } from "./imageProxy.js";
import { getSetting, onSettingsChange } from "./settingsStore.js";

const THUMB = { w: 120, h: 68 };
const HISTORY_KEY = "tch-watch-history";
const HISTORY_MAX = 100;

const styles = `
#queue .tch-qe-thumb {
    float: left; width: 60px; height: 34px; margin: 1px 8px 1px 0; border-radius: 2px; object-fit: cover;
    background: var(--tch-panel-2, #1e1415);
}
#queue .tch-qe-by {
    display: inline-block; margin-left: 6px; padding: 0 6px; border-radius: 8px; font-size: 0.8em; line-height: 1.5;
    background: var(--tch-panel-2, rgba(255,255,255,0.08)); color: var(--tch-text-2, #aaa); vertical-align: middle;
}
#queue li.tch-qe-mine { box-shadow: inset 3px 0 0 var(--tch-control, var(--tch-accent, palevioletred)); }
#queue li.tch-qe-mine .tch-qe-by { color: var(--tch-accent, palevioletred); font-weight: bold; }
html.tch-qe-only-mine #queue li.queue_entry:not(.tch-qe-mine):not(.queue_active) { display: none; }
#plmeta .tch-pl-tools { margin-left: 10px; }
#plmeta .tch-pl-tools button {
    margin-left: 4px; padding: 0 8px; font-size: 0.85em; border-radius: 3px; cursor: pointer;
    background: var(--tch-panel, #241c1e); color: var(--tch-text, #ddd); border: 1px solid var(--tch-border, #582d3d);
}
#plmeta .tch-pl-tools button:hover { background: var(--tch-panel-3, #2b1d1f); border-color: var(--tch-control, #999); }
#plmeta .tch-pl-tools button[aria-pressed="true"] { border-color: var(--tch-control, palevioletred); color: var(--tch-accent, inherit); }
#plmeta .tch-pl-eta { margin-left: 8px; color: var(--tch-text-2, #999); font-size: 0.85em; }
#tch-history {
    position: fixed; z-index: 10050; width: 380px; max-width: calc(100vw - 16px); max-height: min(480px, calc(100vh - 16px));
    overflow-y: auto; padding: 10px 12px; border-radius: 6px; font-size: 13px;
    background: var(--tch-panel-2, #1e1415); color: var(--tch-text, #ddd);
    border: 1px solid var(--tch-border, #582d3d); box-shadow: 0 4px 18px rgba(0,0,0,0.5);
}
#tch-history h4 { margin: 0 0 6px; font-size: 15px; font-weight: bold; color: var(--tch-accent, inherit); display: flex; justify-content: space-between; }
#tch-history h4 button { background: none; border: none; color: inherit; font-size: 18px; line-height: 1; cursor: pointer; }
#tch-history ul { list-style: none; margin: 0; padding: 0; }
#tch-history li { display: flex; gap: 8px; align-items: center; padding: 4px 0; border-bottom: 1px dashed color-mix(in srgb, var(--tch-border, #582d3d) 60%, transparent); }
#tch-history li img { width: 48px; height: 27px; object-fit: cover; border-radius: 2px; flex: 0 0 auto; background: var(--tch-panel, #241c1e); }
#tch-history li .tch-h-main { flex: 1; min-width: 0; }
#tch-history li a { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--tch-accent, inherit); }
#tch-history li .tch-h-meta { font-size: 11px; color: var(--tch-text-2, #999); }
#tch-history .tch-h-foot { margin-top: 8px; display: flex; justify-content: space-between; align-items: center; font-size: 11px; color: var(--tch-text-2, #999); }
#tch-history .tch-h-foot button {
    background: var(--tch-panel, #241c1e); color: var(--tch-text, #ddd); border: 1px solid var(--tch-border, #582d3d);
    border-radius: 3px; padding: 1px 6px; font-size: 11px; cursor: pointer;
}
`;

function el(tag, props = {}, children = []) {
    const e = Object.assign(document.createElement(tag), props);
    children.forEach(c => e.appendChild(typeof c === "string" ? document.createTextNode(c) : c));
    return e;
}

// ---------- miniaturas ----------

/** Miniatura de um video (sempre via wsrv.nl), ou "" se nao houver. */
export function thumbFor(media) {
    if (!media || typeof media !== "object") return "";
    if (media.type === "yt" && /^[\w-]{11}$/.test(String(media.id))) {
        return proxiedImageUrl(`https://i.ytimg.com/vi/${media.id}/mqdefault.jpg`, THUMB) || "";
    }
    const t = media.thumb && media.thumb.url;
    return t ? (proxiedImageUrl(t, THUMB) || "") : "";
}

/** Link do video para abrir fora (o mesmo do CyTube), so http(s). */
function mediaLink(media) {
    try {
        const url = typeof window.formatURL === "function" ? window.formatURL(media) : "";
        return /^https?:\/\//i.test(url) ? url : "";
    } catch (e) { return ""; }
}

function addedBy(li) {
    const m = /^Added by: (.+)$/.exec(li.getAttribute("title") || "");
    return m && m[1] !== "Unknown" ? m[1] : "";
}

// ---------- fila ----------

function decorate(li) {
    if (!li.classList || !li.classList.contains("queue_entry")) return;
    const media = window.jQuery ? window.jQuery(li).data("media") : null;
    const by = addedBy(li);
    li.classList.toggle("tch-qe-mine", !!by && by === myName());

    // o CyTube coloca <img> direto do site quando a midia tem thumb: troca pela nossa (proxy)
    li.querySelectorAll("img:not(.tch-qe-thumb)").forEach(img => img.remove());
    if (getSetting("queueThumbs") && !li.querySelector(".tch-qe-thumb")) {
        const src = thumbFor(media);
        if (src) {
            const img = el("img", { className: "tch-qe-thumb", alt: "", loading: "lazy", referrerPolicy: "no-referrer", src });
            img.addEventListener("error", () => { img.style.visibility = "hidden"; });
            li.insertBefore(img, li.firstChild);
        }
    } else if (!getSetting("queueThumbs")) {
        li.querySelectorAll(".tch-qe-thumb").forEach(img => img.remove());
    }

    let chip = li.querySelector(".tch-qe-by");
    if (by) {
        if (!chip) {
            chip = el("span", { className: "tch-qe-by tch-ui" });
            const title = li.querySelector(".qe_title");
            if (title) title.insertAdjacentElement("afterend", chip); else li.appendChild(chip);
        }
        chip.textContent = by === myName() ? "voce" : by;
        chip.title = "Adicionado por " + by;
    } else if (chip) chip.remove();
}

function decorateAll() {
    document.querySelectorAll("#queue > li.queue_entry").forEach(decorate);
    updateEta();
}

// tempo do video atual (do lider/servidor), para estimar quando o seu comeca
const now = { time: 0, at: 0, paused: false };

/** Segundos ate o seu proximo video, ou null. */
export function secondsUntilMine() {
    const items = Array.from(document.querySelectorAll("#queue > li.queue_entry"));
    const cur = items.findIndex(li => li.classList.contains("queue_active"));
    if (cur < 0) return null;
    const seconds = li => { const m = window.jQuery(li).data("media"); return m && isFinite(m.seconds) ? Number(m.seconds) : 0; };
    const elapsed = now.at ? now.time + (now.paused ? 0 : (Date.now() - now.at) / 1000) : 0;
    let total = Math.max(0, seconds(items[cur]) - elapsed);
    for (let i = cur + 1; i < items.length; i++) {
        if (items[i].classList.contains("tch-qe-mine")) return Math.round(total);
        total += seconds(items[i]);
    }
    return null;
}

function fmt(sec) {
    if (sec < 60) return "menos de 1 min";
    const m = Math.round(sec / 60);
    return m < 60 ? `~${m} min` : `~${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

function updateEta() {
    const eta = document.querySelector("#plmeta .tch-pl-eta");
    if (!eta) return;
    const active = document.querySelector("#queue > li.queue_active.tch-qe-mine");
    const s = secondsUntilMine();
    eta.textContent = active ? "▶ seu video esta tocando" : s === null ? "" : `seu proximo video comeca em ${fmt(s)}`;
}

function addTools() {
    const meta = document.getElementById("plmeta");
    if (!meta || meta.querySelector(".tch-pl-tools")) return;
    const mine = el("button", { type: "button", textContent: "Meus", title: "Mostrar so os videos que voce adicionou" });
    mine.setAttribute("aria-pressed", "false");
    mine.addEventListener("click", () => {
        const on = !document.documentElement.classList.contains("tch-qe-only-mine");
        document.documentElement.classList.toggle("tch-qe-only-mine", on);
        mine.setAttribute("aria-pressed", String(on));
    });
    const hist = el("button", { type: "button", id: "tch-history-btn", textContent: "Historico", title: "Videos que tocaram enquanto voce estava aqui" });
    hist.addEventListener("click", () => (document.getElementById("tch-history") ? closeHistory() : openHistory()));
    meta.append(el("span", { className: "tch-pl-tools tch-ui" }, [mine, hist]), el("span", { className: "tch-pl-eta tch-ui" }));
}

// ---------- historico ----------

export function getHistory() {
    try {
        const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
        return Array.isArray(raw) ? raw.filter(h => h && typeof h.title === "string" && h.media && typeof h.media === "object") : [];
    } catch (e) { return []; }
}

function saveHistory(list) {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, HISTORY_MAX))); } catch (e) { /* modo privado */ }
}

export function clearHistory() {
    try { localStorage.removeItem(HISTORY_KEY); } catch (e) { /* nada */ }
}

/** Guarda o video que comecou (o mais novo primeiro). Repetir o mesmo video seguido nao duplica. */
export function recordMedia(data) {
    if (!data || typeof data !== "object" || !data.id || !data.type) return;
    const list = getHistory();
    if (list[0] && list[0].media.id === data.id && list[0].media.type === data.type) return;
    const active = document.querySelector("#queue > li.queue_active");
    const entry = {
        title: String(data.title || "(sem titulo)").slice(0, 200),
        media: { id: String(data.id).slice(0, 200), type: String(data.type).slice(0, 10), thumb: data.thumb && data.thumb.url ? { url: String(data.thumb.url) } : undefined },
        by: active ? addedBy(active).slice(0, 20) : "",
        time: Date.now()
    };
    list.unshift(entry);
    saveHistory(list);
    const panel = document.getElementById("tch-history");
    if (panel) renderHistory(panel);
}

function renderHistory(panel) {
    const list = panel.querySelector("ul");
    list.replaceChildren();
    const items = getHistory();
    if (!items.length) list.appendChild(el("li", { textContent: "Nada ainda. Os videos aparecem aqui quando comecam a tocar." }));
    for (const h of items) {
        const thumb = getSetting("queueThumbs") ? thumbFor(h.media) : "";
        const link = mediaLink(h.media);
        const title = link
            ? el("a", { href: link, target: "_blank", rel: "noopener noreferrer", referrerPolicy: "no-referrer", textContent: h.title, title: h.title })
            : el("span", { textContent: h.title });
        const when = new Date(h.time);
        const meta = `${when.toLocaleDateString()} ${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}` + (h.by ? ` · ${h.by}` : "");
        list.appendChild(el("li", {}, [
            thumb ? el("img", { src: thumb, alt: "", loading: "lazy", referrerPolicy: "no-referrer" }) : el("span"),
            el("div", { className: "tch-h-main" }, [title, el("div", { className: "tch-h-meta", textContent: meta })])
        ]));
    }
}

function onOutside(ev) {
    const p = document.getElementById("tch-history");
    const b = document.getElementById("tch-history-btn");
    if (p && !p.contains(ev.target) && !(b && b.contains(ev.target))) closeHistory();
}
function onKey(ev) { if (ev.key === "Escape") closeHistory(); }

export function openHistory() {
    if (document.getElementById("tch-history")) return;
    const close = el("button", { type: "button", textContent: "✕", title: "Fechar (Esc)" });
    close.addEventListener("click", closeHistory);
    let armed = null;
    const clear = el("button", { type: "button", textContent: "Apagar historico" });
    clear.addEventListener("click", () => {
        if (!armed) { clear.textContent = "confirmar?"; armed = setTimeout(() => { armed = null; clear.textContent = "Apagar historico"; }, 4000); return; }
        clearTimeout(armed); armed = null; clear.textContent = "Apagar historico";
        clearHistory();
        renderHistory(panel);
    });
    const panel = el("div", { id: "tch-history", className: "tch-ui" }, [
        el("h4", {}, ["Historico de videos", close]),
        el("ul"),
        el("div", { className: "tch-h-foot" }, [el("span", { textContent: "Fica so no seu navegador." }), clear])
    ]);
    panel.setAttribute("role", "dialog");
    renderHistory(panel);
    document.body.appendChild(panel);
    const btn = document.getElementById("tch-history-btn");
    if (btn) placeNear(panel, btn);
    document.addEventListener("mousedown", onOutside, true);
    document.addEventListener("keydown", onKey);
}

export function closeHistory() {
    const p = document.getElementById("tch-history");
    if (p) p.remove();
    document.removeEventListener("mousedown", onOutside, true);
    document.removeEventListener("keydown", onKey);
}

function init() {
    injectStyle("tch-playlist-css", styles);
    addTools();
    const queue = document.getElementById("queue");
    if (queue) {
        // videos entrando/saindo e o "title" (quem adicionou) que o CyTube poe depois de criar o <li>
        let pending = false;
        const later = () => {
            if (pending) return;
            pending = true;
            setTimeout(() => { pending = false; decorateAll(); }, 0);
        };
        new MutationObserver(later).observe(queue, { childList: true });
        new MutationObserver(later).observe(queue, { attributes: true, subtree: true, attributeFilter: ["title"] });
    }
    decorateAll();

    const socket = window.socket;
    if (socket && typeof socket.on === "function") {
        socket.on("mediaUpdate", d => {
            if (d && isFinite(d.currentTime)) { now.time = Number(d.currentTime); now.at = Date.now(); now.paused = !!d.paused; }
        });
        socket.on("changeMedia", d => {
            now.time = Number(d && d.currentTime) || 0; now.at = Date.now(); now.paused = false;
            // depois do CyTube marcar o video ativo na fila
            setTimeout(() => { try { recordMedia(d); } catch (e) { console.error("[Playlist]", e); } updateEta(); }, 300);
        });
        socket.on("setCurrent", () => setTimeout(decorateAll, 0));
        socket.on("login", () => setTimeout(decorateAll, 0));
    }
    setInterval(updateEta, 30000);
    onSettingsChange(() => decorateAll());
    console.log("[Playlist] Fila com miniaturas e historico prontos.");
}

export default { init };
