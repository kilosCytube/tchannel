// src/modules/chatExtras.js
//
// Melhorias gerais do chat:
// - Contador de nao lidas no titulo da aba enquanto voce esta em outra aba:
//   "(5) canal", ou "(@5) canal" se alguem te mencionou ou respondeu.
// - Linha "novas mensagens" onde comecam as mensagens que chegaram enquanto
//   voce estava fora. (O botao de descer ao fim do chat ja existe no CyTube.)
// - Clicar no nome de alguem no chat escreve "@nome " na caixa de texto.
// - ||texto|| vira spoiler: fica escondido ate clicar.
import { getMessageSpan, isServerWhisper, watchChatLines, myName, injectStyle, insertIntoChatline, USERNAME } from "./chatCore.js";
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
`;

// ---------- nao lidas ----------

const unread = { count: 0, mention: false, dividerPlaced: false };
let watching = false; // false enquanto processa o historico que ja estava na tela

function isFocused() {
    if (typeof window.FOCUSED === "boolean") return window.FOCUSED;
    return document.hasFocus();
}

function baseTitle() {
    return String(window.PAGETITLE || document.title || "").replace(/^\(@?\d+\)\s*/, "");
}

function showCount() {
    const base = baseTitle();
    const title = unread.count > 0 ? `(${unread.mention ? "@" : ""}${unread.count}) ${base}` : base;
    window.PAGETITLE = title;
    // O CyTube pisca "*Chat*" no titulo; nao interrompe a piscada
    if (document.title !== "*Chat*") document.title = title;
}

function clearUnread() {
    unread.count = 0;
    unread.mention = false;
    unread.dividerPlaced = false;
    showCount();
}

function placeDivider(node) {
    document.querySelectorAll("#messagebuffer .tch-unread-divider").forEach(d => d.remove());
    const divider = document.createElement("div");
    divider.className = "tch-unread-divider";
    divider.textContent = "novas mensagens";
    node.parentNode.insertBefore(divider, node);
}

function countUnread(node) {
    if (!watching || isFocused() || isServerWhisper(node)) return;
    if (!getSetting("notify")) return; // desligado no menu de configuracoes
    const me = myName().toLowerCase();
    if (me && (node.dataset.msgUser || "").toLowerCase() === me) return; // suas proprias mensagens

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
    onSettingsChange(s => { if (!s.notify && unread.count) clearUnread(); });

    const buffer = document.getElementById("messagebuffer");
    if (buffer) {
        buffer.addEventListener("click", onSpoilerClick);
        buffer.addEventListener("click", onNameClick);
    }
}

export default { init };
export const _unreadForTests = unread;
