// src/modules/chatEmbeds.js
// ".embed <link de imagem>" no chat vira a imagem inline.
// A imagem e carregada pelo proxy wsrv.nl (ver imageProxy.js), nunca direto do
// link original, para que quem postou nao descubra o IP de quem viu.
//
// - ".embed! <link>" e spoiler/NSFW: a imagem fica borrada ate clicar.
// - Cada pessoa escolhe como ver imagens (comando .imagens): mostrar (padrao),
//   ou Modo SFW (nada e carregado antes do clique).
// - Clicar numa imagem abre ela grande por cima da pagina (lightbox).
// - Moderadores tem o botao "ocultar": manda ".ocultar <id>" no chat e a imagem
//   daquela mensagem some para todos que tem o script. ".mostrar <id>" desfaz.
//   SEGURANCA: cada pessoa confere, no proprio navegador, se quem mandou a linha e
//   moderador (rank >= 2) na lista de usuarios (dados do servidor). Esconder botoes
//   para quem nao e moderador e so comodidade: quem digitar o comando sem ser
//   moderador so manda um texto comum, que ninguem obedece.
// - Guarda as imagens recentes e as acoes de moderacao para o painel de moderacao (modPanel.js).
import { getMessageSpan, watchChatLines, injectStyle, emitChat, userRank } from "./chatCore.js";
import { proxiedImageUrl } from "./imageProxy.js";

const DISPLAY_SIZE = { w: 800, h: 400 };   // o CSS mostra no maximo 400x200 (800x400 para telas retina)
const FULL_SIZE = { w: 2000, h: 2000 };    // tamanho no lightbox / nova aba
export const MOD_RANK = 2;
const MOD_LINE = /^\s*\.(ocultar|mostrar)\s+(\d{6})\s*$/i;
const USER_LINE = /^\s*\.ocultar-imagens\s+([\w-]{1,20})\s*$/i;
const MODE_KEY = "tch-image-mode";
export const IMAGE_MODES = { mostrar: "show", sfw: "click", clicar: "click" };

const styles = `
.chat-embed-container { position: relative; display: inline-block; margin-top: 5px; max-width: 100%; vertical-align: top; }
/* nunca mais larga que o chat (antes, no chat estreito, a imagem era cortada a direita) */
.chat-embed-image { max-width: min(400px, 100%); max-height: 200px; border-radius: 4px; display: block; cursor: zoom-in; }
.chat-embed-container.tch-blurred { overflow: hidden; border-radius: 4px; } /* o borrado nao vaza para fora da imagem */
.chat-embed-container.tch-blurred .chat-embed-image { filter: blur(18px); cursor: pointer; }
.chat-embed-container.tch-blurred::after {
    content: "spoiler / NSFW: clique para ver"; position: absolute; inset: 0; display: flex;
    align-items: center; justify-content: center; color: #fff; font-size: 0.85em;
    text-shadow: 0 0 4px #000; pointer-events: none;
}
.tch-embed-placeholder, .tch-embed-hidden {
    display: inline-block; margin-top: 5px; padding: 4px 10px; border-radius: 4px;
    background: var(--tch-panel-2, rgba(255,255,255,0.08)); color: var(--tch-text-2, #bbb); font-size: 0.85em;
}
button.tch-embed-placeholder { border: 1px dashed var(--tch-border, #666); cursor: pointer; }
button.tch-embed-placeholder:hover { color: var(--tch-accent-hover, #fff); border-color: var(--tch-accent, #999); }
.tch-embed-hide {
    position: absolute; top: 4px; right: 4px; display: none; padding: 1px 6px; font-size: 0.75em;
    background: rgba(0,0,0,0.7); color: #fff; border: 1px solid #888; border-radius: 3px; cursor: pointer;
}
.chat-embed-container:hover .tch-embed-hide { display: block; }
@media (hover: none) { .tch-embed-hide { display: block; } }
.tch-embed-hide.confirm { background: #a33; border-color: #f66; display: block; }
.tch-mod-note { color: var(--tch-text-2, #999); font-style: italic; }
#tch-lightbox {
    position: fixed; inset: 0; z-index: 100000; background: rgba(0,0,0,0.85);
    display: flex; flex-direction: column; align-items: center; justify-content: center; cursor: zoom-out;
}
#tch-lightbox img { max-width: 92vw; max-height: 85vh; border-radius: 4px; box-shadow: 0 0 20px #000; cursor: default; }
#tch-lightbox .tch-lightbox-bar { margin-top: 8px; display: flex; gap: 16px; font-size: 0.9em; }
#tch-lightbox a, #tch-lightbox button { color: #ddd; background: none; border: none; cursor: pointer; text-decoration: underline; }
`;

// ---------- preferencia de cada pessoa ----------

export function getImageMode() {
    try {
        const v = localStorage.getItem(MODE_KEY);
        return v === "click" || v === "never" ? "click" : "show"; // "never" (opcao antiga) vira Modo SFW
    } catch (e) {
        return "show";
    }
}

export function setImageMode(mode) {
    if (!["show", "click"].includes(mode)) return false;
    try { localStorage.setItem(MODE_KEY, mode); } catch (e) { return false; }
    try { refreshImageMode(); } catch (e) { console.error("[ChatEmbeds]", e); }
    return true;
}

// ---------- lightbox ----------

function closeLightbox() {
    const box = document.getElementById("tch-lightbox");
    if (box) box.remove();
}

function openLightbox(fullUrl) {
    closeLightbox();
    const box = document.createElement("div");
    box.id = "tch-lightbox";
    box.addEventListener("click", ev => { if (ev.target === box) closeLightbox(); });

    const img = document.createElement("img");
    img.referrerPolicy = "no-referrer";
    img.alt = "[imagem]";
    img.src = fullUrl;

    const bar = document.createElement("div");
    bar.className = "tch-lightbox-bar";
    const open = document.createElement("a");
    open.href = fullUrl;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    open.referrerPolicy = "no-referrer";
    open.textContent = "abrir em nova aba";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "fechar (Esc)";
    close.addEventListener("click", closeLightbox);
    bar.append(open, close);

    box.append(img, bar);
    document.body.appendChild(box);
}

// ---------- imagem ----------

function createImage(originalUrl, { blurred = false } = {}) {
    const src = proxiedImageUrl(originalUrl, DISPLAY_SIZE);
    const full = proxiedImageUrl(originalUrl, FULL_SIZE);
    if (!src || !full) return null;

    const container = document.createElement("div");
    container.className = "chat-embed-container" + (blurred ? " tch-blurred" : "");
    container.dataset.src = src; // so para depuracao

    // O link tambem aponta para o wsrv: clicar nao abre o servidor original
    const link = document.createElement("a");
    link.href = full;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.referrerPolicy = "no-referrer";
    link.addEventListener("click", ev => {
        if (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return; // nova aba continua funcionando
        ev.preventDefault();
        if (container.classList.contains("tch-blurred")) {
            container.classList.remove("tch-blurred"); // primeiro clique so tira o borrado
            return;
        }
        openLightbox(full);
    });

    const img = document.createElement("img");
    img.className = "chat-embed-image";
    img.alt = "[imagem]";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("load", () => {
        if (window.SCROLLCHAT && typeof window.scrollChat === "function") window.scrollChat();
    });
    // Se o wsrv nao conseguir a imagem, mostra um aviso (nunca tenta o link original)
    img.addEventListener("error", () => {
        const failed = document.createElement("span");
        failed.className = "chat-embed-failed";
        failed.textContent = "[imagem indisponivel]";
        container.replaceChildren(failed);
    });
    img.src = src;

    link.appendChild(img);
    container.appendChild(link);
    return container;
}

function addHideButton(container, msgId) {
    if (!msgId || !window.CLIENT || !(window.CLIENT.rank >= MOD_RANK)) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tch-embed-hide";
    btn.textContent = "ocultar";
    btn.title = "Ocultar esta imagem para todos (moderador)";
    let armed = null;
    btn.addEventListener("click", ev => {
        ev.preventDefault();
        ev.stopPropagation();
        if (!armed) {
            btn.classList.add("confirm");
            btn.textContent = "confirmar?";
            armed = setTimeout(() => { armed = null; btn.classList.remove("confirm"); btn.textContent = "ocultar"; }, 4000);
            return;
        }
        clearTimeout(armed);
        armed = null;
        emitChat(`.ocultar ${msgId}`);
        btn.remove();
    });
    container.appendChild(btn);
}

// De onde veio cada imagem/botao no chat, para trocar o modo sem recarregar a pagina
const embedMeta = new WeakMap(); // elemento -> { url, blurred, msgId }

/** O que vai no lugar do link: a imagem, um botao "mostrar imagem" ou um aviso. */
function createEmbed(url, { blurred, msgId }) {
    if (!proxiedImageUrl(url, DISPLAY_SIZE)) return null; // link que nao e http(s): fica como esta
    const mode = getImageMode();
    const meta = { url, blurred, msgId };

    const make = (blur) => {
        const img = createImage(url, { blurred: blur });
        if (img) {
            img.dataset.embedOf = msgId || "";
            addHideButton(img, msgId);
            embedMeta.set(img, meta);
        }
        return img;
    };
    if (mode === "click") {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tch-embed-placeholder";
        btn.textContent = blurred ? "⚠ spoiler / NSFW: clique para ver" : "🖼 clique para ver a imagem";
        btn.dataset.embedOf = msgId || "";
        btn.addEventListener("click", () => {
            const img = make(false); // quem escolheu clicar ja decidiu ver
            if (img) btn.replaceWith(img);
        });
        embedMeta.set(btn, meta);
        return btn;
    }
    return make(blurred);
}

/**
 * Aplica o modo atual as imagens que ja estao no chat: no Modo SFW elas somem
 * na hora (viram "clique para ver"); em "Mostrar" os botoes viram imagens.
 */
export function refreshImageMode() {
    const sfw = getImageMode() === "click";
    const sel = sfw ? "#messagebuffer .chat-embed-container" : "#messagebuffer button.tch-embed-placeholder";
    let changedAny = false;
    document.querySelectorAll(sel).forEach(old => {
        const meta = embedMeta.get(old);
        if (!meta || (meta.msgId && hiddenIds.has(meta.msgId))) return;
        const fresh = createEmbed(meta.url, meta);
        if (fresh) { old.replaceWith(fresh); changedAny = true; }
    });
    if (changedAny && window.SCROLLCHAT && typeof window.scrollChat === "function") window.scrollChat();
}

// ---------- registro (para o painel de moderacao) ----------

const hiddenIds = new Set();
const embedSources = new Map();   // msgId -> [{ url, blurred }] na ordem em que aparecem na mensagem
const recentEmbeds = [];          // [{ msgId, user, time, url, blurred }], mais novas no fim
const modLog = [];                // [{ action: "ocultar" | "mostrar", by, msgId, time }]
const RECENT_MAX = 30;
const LOG_MAX = 50;
const listeners = [];

function changed() { listeners.forEach(fn => { try { fn(); } catch (e) { console.error("[ChatEmbeds]", e); } }); }

/** Para o painel: imagens recentes (mais novas primeiro), com o estado atual. */
export function getRecentEmbeds() {
    return recentEmbeds.slice().reverse().map(e => Object.assign({ hidden: hiddenIds.has(e.msgId) }, e));
}
/** Para o painel: acoes de moderacao vistas nesta sessao (mais novas primeiro). */
export function getModLog() { return modLog.slice().reverse(); }
export function onEmbedsChange(fn) { listeners.push(fn); }
export function isHidden(msgId) { return hiddenIds.has(msgId); }

function rememberEmbed(node, msgId, url, blurred) {
    if (!msgId) return;
    const list = embedSources.get(msgId) || [];
    list.push({ url, blurred });
    embedSources.set(msgId, list);
    recentEmbeds.push({ msgId, user: node.dataset.msgUser || "", time: Number(node.dataset.utcSecond) || null, url, blurred });
    if (recentEmbeds.length > RECENT_MAX) recentEmbeds.shift();
    changed();
}

// ---------- moderacao ----------

function hiddenNote(msgId) {
    const note = document.createElement("span");
    note.className = "tch-embed-hidden";
    note.textContent = "[imagem ocultada por um moderador]";
    note.dataset.embedOf = msgId;
    return note;
}

function hideEmbedsOf(msgId) {
    hiddenIds.add(msgId);
    document.querySelectorAll(`#messagebuffer [data-msg-id="${msgId}"] .chat-embed-container,
        #messagebuffer [data-msg-id="${msgId}"] button.tch-embed-placeholder`).forEach(el => {
        el.replaceWith(hiddenNote(msgId));
    });
}

function showEmbedsOf(msgId) {
    if (!hiddenIds.delete(msgId)) return;
    const sources = embedSources.get(msgId) || [];
    document.querySelectorAll(`#messagebuffer [data-msg-id="${msgId}"] .tch-embed-hidden`).forEach((note, i) => {
        const src = sources[i];
        const embed = src && createEmbed(src.url, { blurred: src.blurred, msgId });
        if (embed) note.replaceWith(embed);
    });
}

/**
 * Linha ".ocultar 123456" ou ".mostrar 123456" de um moderador.
 * Ao entrar na sala, o historico do chat pode chegar antes da lista de usuarios;
 * se quem mandou ainda nao aparece na lista, tenta de novo por alguns segundos.
 */
const HIDE_RETRIES = 8;
const HIDE_RETRY_MS = 1000;

function handleModLine(node, attempt = 0) {
    if (node.dataset.hideDone) return true;
    const span = getMessageSpan(node);
    if (!span) return false;
    const text = span.textContent;
    let m = text.match(MOD_LINE);
    const um = m ? null : text.match(USER_LINE);
    if (!m && !um) return false;
    const by = node.dataset.msgUser || "";
    const rank = userRank(by);
    if (rank === null && attempt < HIDE_RETRIES) {
        setTimeout(() => { if (node.isConnected) handleModLine(node, attempt + 1); }, HIDE_RETRY_MS);
        return false;
    }
    if (rank === null || rank < MOD_RANK) return false; // nao e moderador (ou saiu da sala): fica como texto normal
    node.dataset.hideDone = "true";
    if (um) {
        // todas as imagens daquela pessoa que estao no chat agora
        const target = um[1];
        const ids = new Set();
        document.querySelectorAll("#messagebuffer > div[data-msg-id]").forEach(line => {
            if (line.dataset.msgUser === target && line !== node && line.querySelector(".chat-embed-container, button.tch-embed-placeholder")) ids.add(line.dataset.msgId);
        });
        ids.forEach(hideEmbedsOf);
        modLog.push({ action: "ocultar-imagens", by, target, count: ids.size, time: Number(node.dataset.utcSecond) || null });
        if (modLog.length > LOG_MAX) modLog.shift();
        span.replaceChildren(Object.assign(document.createElement("span"), {
            className: "tch-mod-note", textContent: `(moderador) ocultou ${ids.size} imagem(ns) de ${target}.`
        }));
        changed();
        return true;
    }
    const action = m[1].toLowerCase();
    if (action === "ocultar") hideEmbedsOf(m[2]);
    else showEmbedsOf(m[2]);
    modLog.push({ action, by, msgId: m[2], time: Number(node.dataset.utcSecond) || null });
    if (modLog.length > LOG_MAX) modLog.shift();
    span.replaceChildren(Object.assign(document.createElement("span"), {
        className: "tch-mod-note",
        textContent: action === "ocultar" ? "(moderador) ocultou uma imagem." : "(moderador) mostrou de novo uma imagem."
    }));
    changed();
    return true;
}

/** Esconde todas as imagens de uma pessoa (menu da lista de usuarios, so moderadores). */
export function sendHideUserImages(name) {
    if (!/^[\w-]{1,20}$/.test(String(name))) return false;
    if (!window.CLIENT || !(window.CLIENT.rank >= MOD_RANK)) return false;
    emitChat(`.ocultar-imagens ${name}`);
    return true;
}

/** Usado pelo painel: manda o comando (os outros conferem se voce e moderador). */
export function sendModAction(action, msgId) {
    if (!/^\d{6}$/.test(String(msgId)) || !["ocultar", "mostrar"].includes(action)) return false;
    if (!window.CLIENT || !(window.CLIENT.rank >= MOD_RANK)) return false;
    emitChat(`.${action} ${msgId}`);
    return true;
}

/**
 * Procura, dentro do texto da mensagem, um link precedido de ".embed" ou ".embed!".
 * Mexe so nesses nos (nao reescreve o innerHTML da linha inteira, que
 * apagava o handler do botao de reply).
 */
function embedImages(node) {
    if (node.dataset.embedProcessed) return;
    if (handleModLine(node)) { node.dataset.embedProcessed = "true"; return; }
    // Respeita a opcao do usuario "remover imagens do chat"
    if (window.USEROPTS && window.USEROPTS.strip_image) return;

    const span = getMessageSpan(node);
    if (!span) return;
    const msgId = node.dataset.msgId || "";

    for (const anchor of Array.from(span.querySelectorAll("a[href]"))) {
        const prev = anchor.previousSibling;
        if (!prev || prev.nodeType !== Node.TEXT_NODE) continue;

        const match = prev.nodeValue.match(/(^|\s)\.embed(!?)\s*$/i);
        if (!match) continue;

        const blurred = match[2] === "!";
        let embed;
        if (msgId && hiddenIds.has(msgId)) {
            embed = proxiedImageUrl(anchor.href, DISPLAY_SIZE) ? hiddenNote(msgId) : null;
        } else {
            embed = createEmbed(anchor.href, { blurred, msgId });
        }
        if (!embed) continue;
        rememberEmbed(node, msgId, anchor.href, blurred);

        prev.nodeValue = prev.nodeValue.substring(0, prev.nodeValue.length - match[0].length + match[1].length);
        anchor.replaceWith(embed);
        node.dataset.embedProcessed = "true";
    }
}

function init() {
    injectStyle("tch-embeds-css", styles);
    document.addEventListener("keydown", ev => { if (ev.key === "Escape") closeLightbox(); });
    watchChatLines(embedImages);
    console.log("[ChatEmbeds] Observador de imagens iniciado.");
}

export default { init };
