// src/modules/chatExtras.js
//
// Melhorias gerais do chat:
// - Contador de nao lidas no titulo da aba enquanto voce esta em outra aba:
//   "(5) canal", ou "(@5) canal" se alguem te mencionou ou respondeu.
// - Linha "novas mensagens" onde comecam as mensagens que chegaram enquanto
//   voce estava fora. (O botao de descer ao fim do chat ja existe no CyTube.)
// - Video novo enquanto voce esta fora (outra aba ou AFK): "▶" no titulo da aba e
//   uma linha destacada no chat com o nome do video, para dar uma olhada ao voltar.
// - Clicar no nome de alguem no chat escreve "@nome " na caixa de texto.
// - ||texto|| vira spoiler: fica escondido ate clicar.
import { getMessageSpan, isServerWhisper, watchChatLines, myName, injectStyle, insertIntoChatline, keepChatAtBottom, USERNAME } from "./chatCore.js";
import { getSetting, onSettingsChange } from "./settingsStore.js";

const styles = `
.tch-spoiler {
    background: var(--tch-text-2, #3a3a3a); color: transparent; border-radius: 3px; padding: 0 3px;
    cursor: pointer; user-select: none; transition: color 0.15s, background 0.15s;
}
.tch-spoiler * { visibility: hidden; }
.tch-spoiler:hover { background: var(--tch-text, #4a4a4a); }
.tch-spoiler.revealed { background: var(--tch-panel-2, rgba(255,255,255,0.08)); color: inherit; cursor: text; user-select: text; }
.tch-spoiler.revealed * { visibility: visible; }
.tch-unread-divider {
    display: flex; align-items: center; gap: 8px; margin: 6px 0; color: var(--tch-redtext, #e0675f);
    font-size: 0.8em; text-transform: uppercase; letter-spacing: 0.05em;
}
.tch-unread-divider::before, .tch-unread-divider::after { content: ""; flex: 1; border-top: 1px solid currentColor; opacity: 0.6; }
#messagebuffer .username { cursor: pointer; }
.tch-media-note {
    margin: 4px 0; padding: 3px 8px; border-left: 3px solid var(--tch-control, var(--tch-accent, palevioletred));
    background: color-mix(in srgb, var(--tch-control, palevioletred) 14%, transparent);
    color: var(--tch-text, inherit); font-size: 0.9em; border-radius: 0 3px 3px 0;
}
.tch-media-note b { color: var(--tch-accent, inherit); }
`;

// ---------- nao lidas ----------

const unread = { count: 0, mention: false, dividerPlaced: false, media: false };
let watching = false; // false enquanto processa o historico que ja estava na tela

function isFocused() {
    if (typeof window.FOCUSED === "boolean") return window.FOCUSED;
    return document.hasFocus();
}

/** Voce marcado como AFK na lista de usuarios (/afk ou inatividade). */
function amAfk() {
    try {
        const me = myName();
        const item = me && typeof window.findUserlistItem === "function" ? window.findUserlistItem(me) : null;
        if (!item) return false;
        if (item.data && item.data("afk") === true) return true;
        return !!(item.hasClass && item.hasClass("userlist_afk"));
    } catch (e) {
        return false;
    }
}

const TITLE_PREFIX = /^\((?:@?\d+)?\s?▶?\)\s*/;

function baseTitle() {
    return String(window.PAGETITLE || document.title || "").replace(TITLE_PREFIX, "");
}

function showCount() {
    const base = baseTitle();
    const count = unread.count > 0 ? `${unread.mention ? "@" : ""}${unread.count}` : "";
    const mark = count && unread.media ? `${count} ▶` : (count || (unread.media ? "▶" : ""));
    const title = mark ? `(${mark}) ${base}` : base;
    window.PAGETITLE = title;
    // O CyTube pisca "*Chat*" no titulo; nao interrompe a piscada
    if (document.title !== "*Chat*") document.title = title;
}

function clearUnread() {
    unread.count = 0;
    unread.mention = false;
    unread.dividerPlaced = false;
    unread.media = false;
    showCount();
}

// ---------- video novo enquanto voce esta fora ----------

const MEDIA_GRACE_MS = 5000; // o video que ja estava tocando quando voce entrou nao conta
let initAt = 0;
let lastMediaKey = null;

function onChangeMedia(data) {
    if (!data || typeof data !== "object") return;
    const key = `${data.type || ""}:${data.id || ""}`;
    const first = lastMediaKey === null;
    const same = key === lastMediaKey;
    lastMediaKey = key;
    if (first && Date.now() - initAt < MEDIA_GRACE_MS) return;
    if (same || !getSetting("mediaAlert")) return;
    if (isFocused() && !amAfk()) return;

    const buffer = document.getElementById("messagebuffer");
    if (buffer) {
        const note = document.createElement("div");
        note.className = "tch-media-note tch-ui";
        const title = String(data.title || "(sem titulo)").slice(0, 200);
        note.append("▶ Novo video: ", Object.assign(document.createElement("b"), { textContent: title })); // texto puro
        buffer.appendChild(note);
        keepChatAtBottom();
    }
    if (!isFocused()) {
        unread.media = true;
        showCount();
    }
}

function placeDivider(node) {
    document.querySelectorAll("#messagebuffer .tch-unread-divider").forEach(d => d.remove());
    const divider = document.createElement("div");
    divider.className = "tch-unread-divider";
    divider.textContent = "novas mensagens";
    node.parentNode.insertBefore(divider, node);
}

// Linhas que outros modulos escondem (+1 da pausa, correcao de edicao, .pausar-fim)
const HIDDEN_LINE = ".tch-pause-dup, .tch-pause-end, .tch-edit-source";

function countUnread(node) {
    if (!watching || isFocused() || isServerWhisper(node)) return;
    if (!getSetting("notify")) return; // desligado no menu de configuracoes
    const me = myName().toLowerCase();
    if (me && (node.dataset.msgUser || "").toLowerCase() === me) return; // suas proprias mensagens
    // a pausa e a edicao marcam a linha depois deste modulo: confere logo em seguida
    setTimeout(() => countLine(node), 0);
}

function countLine(node) {
    if (!node.isConnected || node.matches(HIDDEN_LINE) || isFocused()) return;

    if (!unread.dividerPlaced) {
        placeDivider(node);
        unread.dividerPlaced = true;
    }
    unread.count++;
    if (node.classList.contains("nick-highlight")) unread.mention = true;
    showCount();
}

// ---------- spoilers ----------

const SPOILER = /\|\|([^|\n]{1,500}?)\|\|/g;

function renderSpoilers(node) {
    if (node.dataset.spoilersDone) return;
    node.dataset.spoilersDone = "true";
    const span = getMessageSpan(node);
    if (!span) return;

    const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT, {
        acceptNode: t => (t.parentElement && t.parentElement.closest("a, .tch-spoiler"))
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    });
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);

    for (const t of texts) {
        const value = t.nodeValue;
        SPOILER.lastIndex = 0;
        if (!SPOILER.test(value)) continue;
        SPOILER.lastIndex = 0;

        const frag = document.createDocumentFragment();
        let last = 0, m;
        while ((m = SPOILER.exec(value)) !== null) {
            if (m.index > last) frag.appendChild(document.createTextNode(value.slice(last, m.index)));
            const s = document.createElement("span");
            s.className = "tch-spoiler";
            s.title = "Spoiler: clique para ver";
            s.textContent = m[1]; // texto puro: nunca vira HTML
            frag.appendChild(s);
            last = m.index + m[0].length;
        }
        if (last < value.length) frag.appendChild(document.createTextNode(value.slice(last)));
        t.replaceWith(frag);
    }
}

function onSpoilerClick(ev) {
    const s = ev.target && ev.target.closest ? ev.target.closest(".tch-spoiler") : null;
    if (s && !s.classList.contains("revealed")) {
        s.classList.add("revealed");
        s.title = "";
    }
}

// ---------- clicar no nome ----------

function onNameClick(ev) {
    const el = ev.target && ev.target.closest ? ev.target.closest("#messagebuffer .username") : null;
    if (!el) return;
    const name = el.textContent.replace(/:\s*$/, "").trim();
    if (!USERNAME.test(name) || el.closest(".server-whisper")) return;
    insertIntoChatline(`@${name} `);
}

function processLine(node) {
    renderSpoilers(node);
    countUnread(node);
}

function init() {
    injectStyle("tch-extras-css", styles);
    watchChatLines(processLine);
    watching = true; // a partir daqui, so mensagens novas contam como nao lidas

    // Mesmo criterio do CyTube (window focus): depois do handler dele, que restaura o titulo
    window.addEventListener("focus", () => setTimeout(clearUnread, 0));
    onSettingsChange(s => { if ((!s.notify && unread.count) || (!s.mediaAlert && unread.media)) clearUnread(); });

    initAt = Date.now();
    const socket = window.socket;
    if (socket && typeof socket.on === "function") socket.on("changeMedia", d => { try { onChangeMedia(d); } catch (e) { console.error("[ChatExtras]", e); } });

    const buffer = document.getElementById("messagebuffer");
    if (buffer) {
        buffer.addEventListener("click", onSpoilerClick);
        buffer.addEventListener("click", onNameClick);
    }
}

export default { init };
export const _unreadForTests = unread;
export function _mediaForTests(d) { initAt = 0; onChangeMedia(d); }
