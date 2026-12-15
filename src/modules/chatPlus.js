// src/modules/chatPlus.js
//
// Mais coisas do chat:
// - Editar: nas suas mensagens dos ultimos 3 minutos aparece um ✎. A correcao vai
//   como ".editar <id> texto novo" e o script de cada um troca o texto da mensagem
//   original, mas SO se quem mandou a correcao for quem mandou a original
//   (mesmo nome na linha, que vem do servidor) e dentro dos 3 minutos.
// - Previa da formatacao enquanto voce digita, com os filtros de chat do tchannel
//   (`codigo`, _italico_, ~~riscado~~, ||spoiler||, **spoiler**,
//   ==vermelho==, %%colorido%%, ##grande##, [code]bloco[/code], >verde, <rosa).
//   Tudo montado como texto, sem HTML. Se os filtros do canal mudarem, mude RULES.
// - Mensagens longas ficam recolhidas com "mostrar mais".
// - Contador de mensagens novas quando voce rolou o chat para cima.
// - Contagem regressiva quando o anti-flood do canal segura sua mensagem.
import { getMessageSpan, watchChatLines, injectStyle, myName, isServerWhisper, insertAboveChatInput, keepChatAtBottom } from "./chatCore.js";
import { getSetting } from "./settingsStore.js";
import ChatReply from "./chatReply.js";

export const EDIT_WINDOW_S = 180;
const EDIT_LINE = /^\s*\.editar\s+(\d{6})\s+/i;
const LONG_CHARS = 500;
const LONG_PX = 150;

const styles = `
#messagebuffer .tch-edit-btn {
    display: none; margin-left: 4px; padding: 0 4px; font-size: 0.85em; cursor: pointer;
    background: none; border: none; color: var(--tch-text-2, #999);
}
#messagebuffer > div:hover .tch-edit-btn { display: inline; }
@media (hover: none) { #messagebuffer .tch-edit-btn { display: inline; } }
#messagebuffer .tch-edit-btn:hover { color: var(--tch-accent-hover, #fff); }
.tch-edited { margin-left: 4px; font-size: 0.8em; color: var(--tch-text-2, #999); font-style: italic; }
#messagebuffer > div.tch-edit-source { display: none; }
#tch-editbar, #tch-preview, #tch-cooldown {
    display: flex; align-items: center; gap: 6px; margin: 2px 0; padding: 2px 8px; border-radius: 3px; font-size: 0.85em;
    background: var(--tch-panel-2, rgba(255,255,255,0.06)); color: var(--tch-text-2, #aaa);
    border-left: 3px solid var(--tch-control, var(--tch-accent, palevioletred));
}
#tch-editbar[hidden], #tch-preview[hidden], #tch-cooldown[hidden] { display: none; }
#tch-editbar span { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
#tch-editbar button { background: none; border: none; color: inherit; cursor: pointer; font-size: 1.1em; padding: 0 4px; }
#tch-preview { color: var(--tch-text, #ddd); white-space: pre-wrap; word-break: break-word; max-height: 80px; overflow-y: auto; }
#tch-preview::before { content: "previa: "; color: var(--tch-text-2, #999); }
#tch-preview code { background: var(--tch-code-bg, #000); color: var(--tch-code-text, #fcc); padding: 0 3px; border-radius: 2px; }
#tch-preview .tch-pv-big { font-size: 1.4em; font-weight: bold; }
#tch-preview .tch-pv-spoiler { background: var(--tch-text-2, #555); color: transparent; border-radius: 2px; }
#tch-cooldown { border-left-color: var(--tch-redtext, #d42617); }
#messagebuffer .tch-long { position: relative; display: inline-block; max-height: ${LONG_PX}px; overflow: hidden; vertical-align: top;
    -webkit-mask-image: linear-gradient(#000 70%, transparent); mask-image: linear-gradient(#000 70%, transparent); }
#messagebuffer .tch-more { display: block; margin: 2px 0 0; padding: 0; background: none; border: none; cursor: pointer;
    font-size: 0.85em; color: var(--tch-accent, palevioletred); }
#tch-newmsgs {
    position: absolute; right: 18px; bottom: 8px; z-index: 5; padding: 3px 12px; border-radius: 12px; cursor: pointer; font-size: 0.85em;
    background: var(--tch-control, palevioletred); color: var(--tch-panel-2, #fff); border: none; box-shadow: 0 2px 6px rgba(0,0,0,0.4);
}
#tch-newmsgs[hidden] { display: none; }
`;

function el(tag, props = {}, children = []) {
    const e = Object.assign(document.createElement(tag), props);
    children.forEach(c => e.appendChild(typeof c === "string" ? document.createTextNode(c) : c));
    return e;
}

function nowUtcSecond() { return Math.floor(Date.now() / 1000) % 86400; }
function secDiff(later, earlier) { let d = later - earlier; if (d < -3600) d += 86400; return d; }

// ---------- editar ----------

let editing = null; // { id, node }

function editBar() { return document.getElementById("tch-editbar"); }

export function cancelEdit() {
    editing = null;
    const bar = editBar();
    if (bar) bar.hidden = true;
}

function startEdit(node) {
    const span = getMessageSpan(node);
    if (!span || !node.dataset.msgId) return;
    try { ChatReply.cancelReply(); } catch (e) { /* sem reply */ }
    editing = { id: node.dataset.msgId, node };
    const cl = document.getElementById("chatline");
    if (cl) {
        cl.value = span.textContent.trim();
        cl.focus();
        cl.dispatchEvent(new Event("input"));
    }
    const bar = editBar();
    if (bar) {
        bar.querySelector("span").textContent = "✎ Editando sua mensagem (Esc cancela)";
        bar.hidden = false;
    }
}

/** Chamado antes do envio: transforma o texto na correcao. */
function beforeSubmit(text) {
    if (!editing) return text;
    const id = editing.id;
    const fresh = editing.node.isConnected && secDiff(nowUtcSecond(), Number(editing.node.dataset.utcSecond)) <= EDIT_WINDOW_S;
    cancelEdit();
    if (!fresh || /^\s*[./]/.test(text)) return text; // passou do tempo, ou virou comando: vai como mensagem normal
    return `.editar ${id} ${text.replace(/\s*\n\s*/g, " ").trim()}`;
}

/** Mensagem comum (nao /me, nao comando, nao nota do script): so essas podem ser editadas. */
function editableSpan(span) {
    return !span.classList.contains("action") && !span.closest(".tch-pause-line") &&
        !/^\s*\./.test(span.textContent) && !span.querySelector(".tch-mod-note");
}

function addEditButton(node) {
    const me = myName();
    if (!me || node.dataset.msgUser !== me || !node.dataset.msgId || node.querySelector(".tch-edit-btn")) return;
    const sec = Number(node.dataset.utcSecond);
    const left = EDIT_WINDOW_S - secDiff(nowUtcSecond(), sec);
    if (!isFinite(sec) || left <= 5) return;
    const span = getMessageSpan(node);
    // comandos (.pausar, .ocultar...) viram notas e /me (resultado de .roll etc.) nao pode ser trocado
    if (!span || !editableSpan(span)) return;
    const btn = el("button", { type: "button", className: "tch-edit-btn tch-ui", textContent: "✎", title: "Editar (por 3 minutos)" });
    btn.addEventListener("click", ev => { ev.stopPropagation(); startEdit(node); });
    span.insertAdjacentElement("afterend", btn);
    setTimeout(() => btn.remove(), left * 1000);
}

/** Linha ".editar 123456 texto": troca o texto da original, se for do mesmo autor e recente. */
function handleEditLine(node) {
    if (node.dataset.editDone) return true;
    const span = getMessageSpan(node);
    if (!span) return false;
    const m = span.textContent.match(EDIT_LINE);
    if (!m) return false;
    const target = document.querySelector(`#messagebuffer [data-msg-id="${m[1]}"]`);
    const author = node.dataset.msgUser || "";
    const ok = target && target !== node && author && target.dataset.msgUser === author &&
        secDiff(Number(node.dataset.utcSecond), Number(target.dataset.utcSecond)) <= EDIT_WINDOW_S &&
        secDiff(Number(node.dataset.utcSecond), Number(target.dataset.utcSecond)) >= 0;
    const targetSpan = ok ? getMessageSpan(target) : null;
    // /me (dados, .roll), pedidos de pausa e notas de moderacao nao podem ser trocados
    if (!targetSpan || !editableSpan(targetSpan)) return false; // fica como texto normal
    node.dataset.editDone = "true";
    // tira o prefixo ".editar 123456 " do inicio (o resto ja veio formatado e escapado pelo servidor)
    let remove = m[0].length;
    const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
    while (remove > 0 && walker.nextNode()) {
        const t = walker.currentNode;
        const cut = Math.min(remove, t.nodeValue.length);
        t.nodeValue = t.nodeValue.slice(cut);
        remove -= cut;
    }
    targetSpan.replaceChildren(...Array.from(span.childNodes));
    if (!target.querySelector(".tch-edited")) targetSpan.insertAdjacentElement("afterend", el("span", { className: "tch-edited tch-ui", textContent: "(editado)" }));
    // recolher de novo do zero (sem botao "mostrar mais" repetido)
    target.querySelectorAll(":scope > .tch-more").forEach(b => b.remove());
    targetSpan.classList.remove("tch-long");
    delete targetSpan.dataset.longDone;
    collapseLong(target);
    node.classList.add("tch-edit-source");
    keepChatAtBottom();
    return true;
}

// ---------- previa ----------

// Os mesmos filtros de chat do canal tchannel (Configuracoes do canal > Chat Filters)
const withClass = cls => t => el("span", { className: cls, textContent: t });
const spoiler = t => el("span", { className: "tch-pv-spoiler", textContent: t, title: "spoiler" });
const RULES = [
    { re: /`(.+?)`/, wrap: t => el("code", { textContent: t }) },
    { re: /_(.+?)_/, wrap: t => el("em", { textContent: t }) },
    { re: /~~(.+?)~~/, wrap: t => el("s", { textContent: t }) },
    { re: /\|\|(.+?)\|\|/, wrap: spoiler },
    { re: /\*\*(.+?)\*\*/, wrap: spoiler },
    { re: /==(.+?)==/, wrap: withClass("redtext") },
    { re: /%%(.+?)%%/, wrap: withClass("rainbowtext") },
    { re: /\[code\](.+?)\[\/code\]/, wrap: withClass("codeblock") },
    { re: /##(.+?)##/, wrap: withClass("tch-pv-big") },
    // "<texto" fica rosa ate o proximo caractere que o servidor escapa
    { re: /<([^&<>"'()]*)/, wrap: t => el("span", { className: "pinktext", textContent: "<" + t }) }
];

function hasFormat(text) {
    return /^\s*>/.test(text) || RULES.some(r => r.re.test(text));
}

/** Texto -> nos DOM com a formatacao (sem nunca interpretar HTML). */
export function renderPreview(text) {
    const str = String(text);
    // ">texto" no comeco: a mensagem inteira fica verde
    if (/^\s*>/.test(str)) return [el("span", { className: "greentext" }, renderInline(str))];
    return renderInline(str);
}

function renderInline(text) {
    const out = [];
    let rest = String(text);
    while (rest) {
        let best = null;
        for (const r of RULES) {
            const m = r.re.exec(rest);
            if (m && (!best || m.index < best.m.index)) best = { m, r };
        }
        if (!best) { out.push(document.createTextNode(rest)); break; }
        if (best.m.index > 0) out.push(document.createTextNode(rest.slice(0, best.m.index)));
        out.push(best.r.wrap(best.m[1]));
        rest = rest.slice(best.m.index + best.m[0].length);
    }
    return out;
}

function updatePreview() {
    const cl = document.getElementById("chatline");
    const box = document.getElementById("tch-preview");
    if (!cl || !box) return;
    const text = cl.value;
    const show = hasFormat(text) && !/^\s*\//.test(text);
    box.hidden = !show;
    if (show) box.replaceChildren(...renderPreview(text.slice(0, 1000)));
}

// ---------- mensagens longas ----------

function collapseLong(node) {
    if (!getSetting("collapseLong") || isServerWhisper(node)) return;
    const span = getMessageSpan(node);
    if (!span || span.dataset.longDone) return;
    span.dataset.longDone = "true";
    // O CyTube corta mensagens em 320 caracteres: no chat estreito (ou celular) elas
    // ja ficam altas, entao vale a altura na tela, nao so a contagem de letras
    const long = span.textContent.length > LONG_CHARS || span.querySelectorAll("br").length >= 6 ||
        span.getBoundingClientRect().height > LONG_PX + 30;
    if (!long || span.querySelector(".chat-embed-container, img")) return;
    span.classList.add("tch-long");
    const more = el("button", { type: "button", className: "tch-more tch-ui", textContent: "mostrar mais ▾" });
    more.addEventListener("click", ev => {
        ev.stopPropagation();
        const open = span.classList.toggle("tch-long");
        more.textContent = open ? "mostrar mais ▾" : "mostrar menos ▴";
    });
    span.insertAdjacentElement("afterend", more);
}

// ---------- mensagens novas abaixo ----------

let below = 0;
let watching = false;

function atBottom(buf) { return buf.scrollHeight - buf.scrollTop - buf.clientHeight < 40; }

function newMsgsButton() { return document.getElementById("tch-newmsgs"); }

function countBelow(node) {
    if (!watching) return;
    const buf = document.getElementById("messagebuffer");
    if (!buf || window.SCROLLCHAT !== false || atBottom(buf)) return;
    if (node.dataset.msgUser && node.dataset.msgUser === myName()) return;
    if (node.matches(".tch-pause-dup, .tch-pause-end, .tch-edit-source")) return; // linhas escondidas
    below++;
    const b = newMsgsButton();
    if (b) { b.hidden = false; b.textContent = `↓ ${below} nova${below > 1 ? "s" : ""}`; }
}

function clearBelow() {
    below = 0;
    const b = newMsgsButton();
    if (b) b.hidden = true;
}

function addNewMsgsButton() {
    const buf = document.getElementById("messagebuffer");
    if (!buf || newMsgsButton()) return;
    const parent = buf.parentNode;
    if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
    const b = el("button", { type: "button", id: "tch-newmsgs", className: "tch-ui", hidden: true });
    b.addEventListener("click", () => {
        buf.scrollTop = buf.scrollHeight;
        window.SCROLLCHAT = true;
        clearBelow();
    });
    parent.appendChild(b);
    buf.addEventListener("scroll", () => { if (atBottom(buf)) clearBelow(); });
    // o aviso "New Messages Below" do CyTube fica redundante
    const style = document.createElement("style");
    style.textContent = "#newmessages-indicator { display: none !important; }";
    document.head.appendChild(style);
}

// ---------- anti-flood ----------

let cooldownTimer = null;

export function showCooldown(ms) {
    const box = document.getElementById("tch-cooldown");
    if (!box) return;
    clearInterval(cooldownTimer);
    const end = Date.now() + Math.max(0, Number(ms) || 0) + 200;
    const tick = () => {
        const left = Math.ceil((end - Date.now()) / 1000);
        if (left <= 0) { box.hidden = true; clearInterval(cooldownTimer); return; }
        box.hidden = false;
        box.textContent = `⏳ Anti-flood: espere ${left}s para mandar outra mensagem.`;
    };
    tick();
    cooldownTimer = setInterval(tick, 250);
}

// ---------- nome de volta depois de linhas escondidas ----------
// O CyTube so escreve o nome na primeira de varias mensagens seguidas da mesma
// pessoa. Se essa primeira linha some (+1 da pausa, correcao de edicao, .pausar-fim)
// ou vira a linha cinza "Fulano pediu uma pausa.", as seguintes ficavam sem nome e
// sem foto. Aqui a primeira linha visivel de cada sequencia ganha o nome de volta.

const HIDDEN_LINE = ".tch-pause-dup, .tch-pause-end, .tch-edit-source";

function nameShown(line) {
    const strong = line.querySelector(".username");
    if (!strong) return false;
    const holder = strong.parentNode === line ? strong : strong.parentNode;
    return holder.style.display !== "none";
}

export function fillNames() {
    const buf = document.getElementById("messagebuffer");
    if (!buf) return;
    let prev = null; // dono da ultima linha visivel com nome
    for (const line of buf.children) {
        if (line.matches(HIDDEN_LINE) || line.style.display === "none") continue;
        const user = line.dataset.msgUser;
        // /me ("Fulano rolou...") ja traz o nome no proprio texto
        if (!user || line.classList.contains("tch-pause-line") || isServerWhisper(line) ||
            line.querySelector(":scope > .action")) { prev = null; continue; }
        if (nameShown(line)) { prev = user; continue; }
        if (user !== prev && !line.querySelector(".tch-name-fill")) {
            const strong = el("strong", { className: "username", textContent: user + ": " });
            const holder = el("span", { className: "tch-name-fill" }, [strong]);
            const ts = line.querySelector(":scope > .timestamp");
            if (ts) ts.insertAdjacentElement("afterend", holder); else line.insertBefore(holder, line.firstChild);
            // avisa quem coloca a foto de perfil (settings.js)
            document.dispatchEvent(new CustomEvent("tch-name-filled", { detail: line }));
        }
        prev = user;
    }
}

let fillTimer = null;
function scheduleFill() {
    clearTimeout(fillTimer);
    fillTimer = setTimeout(fillNames, 30);
}

// ---------- ligar ----------

function processLine(node) {
    scheduleFill();
    if (handleEditLine(node)) return;
    addEditButton(node);
    collapseLong(node);
    countBelow(node);
}

function addBars() {
    if (!document.getElementById("tch-editbar")) {
        const cancel = el("button", { type: "button", textContent: "✕", title: "Cancelar edicao" });
        cancel.addEventListener("click", () => {
            cancelEdit();
            const cl = document.getElementById("chatline");
            if (cl) { cl.value = ""; cl.dispatchEvent(new Event("input")); }
        });
        insertAboveChatInput(el("div", { id: "tch-editbar", className: "tch-ui", hidden: true }, [el("span"), cancel]));
    }
    if (!document.getElementById("tch-preview")) insertAboveChatInput(el("div", { id: "tch-preview", className: "tch-ui", hidden: true }));
    if (!document.getElementById("tch-cooldown")) insertAboveChatInput(el("div", { id: "tch-cooldown", className: "tch-ui", hidden: true }));
}

function init() {
    injectStyle("tch-chatplus-css", styles);
    addBars();
    addNewMsgsButton();
    watchChatLines(processLine);
    watching = true;
    // a caixa de texto pode ser trocada (multilinha): ouvir no documento
    document.addEventListener("input", ev => { if (ev.target && ev.target.id === "chatline") updatePreview(); });
    document.addEventListener("keydown", ev => {
        if (ev.target && ev.target.id === "chatline" && ev.key === "Escape" && editing) {
            cancelEdit();
            ev.target.value = "";
            updatePreview();
        }
    });
    // depois de enviar, a caixa fica vazia sem evento "input"
    document.addEventListener("keyup", ev => { if (ev.target && ev.target.id === "chatline") updatePreview(); });
    const socket = window.socket;
    if (socket && typeof socket.on === "function") socket.on("cooldown", t => showCooldown(t));
}

export default { init, beforeSubmit };
