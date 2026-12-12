// src/modules/chatReply.js
//
// Respostas no chat.
// - O botao ↩ numa mensagem mostra a barra "Respondendo a Fulano" acima da
//   caixa de texto (Esc ou ✕ cancela). Ao enviar, a mensagem sai como
//   ".reply <id> @Fulano texto".
// - O "@Fulano" faz o proprio CyTube destacar e avisar (som/titulo) quem foi
//   respondido, e deixa claro a quem era a resposta para quem nao tem o
//   script ou quando a mensagem original ja saiu da tela.
// - Quem tem o script ve a caixa "↪ Respondendo a Fulano: <trecho>" no lugar do prefixo.
// - Respostas a voce sao destacadas mesmo sem o @ (formato antigo).
import { getMessageSpan, isServerWhisper, watchChatLines, myName, USERNAME, injectStyle, insertAboveChatInput } from "./chatCore.js";
import { isCommand } from "./chatCommands.js";
import { getSetting } from "./settingsStore.js";

const styles = `
/* Garante que a mensagem seja a referência para o botão absoluto */
div[class*="chat-msg-"] {
    position: relative !important;
}

/* Botão de Reply (Posicionamento Absoluto) */
.reply-btn {
    position: absolute;
    top: 2px;
    right: 5px;
    cursor: pointer;
    font-size: 1.1em;
    color: var(--tch-border, #888);
    opacity: 0;
    transition: opacity 0.2s, color 0.2s;
    user-select: none;
    z-index: 10;
}
div[class*="chat-msg-"]:hover .reply-btn { opacity: 1; }
.reply-btn:hover { color: var(--tch-accent, #ffcc00); opacity: 1 !important; text-shadow: 0 0 4px var(--tch-accent, rgba(0,0,0,0.5)); }
/* Telas de toque nao tem "passar o mouse": o botao fica sempre meio visivel */
@media (hover: none) { div[class*="chat-msg-"] .reply-btn { opacity: 0.55; } }

/* Caixa de Resposta (as cores vem do tema: css/tchannel.css) */
.reply-box {
    clear: both;
    position: relative;
    display: flex;
    flex-direction: column;
    background-color: var(--tch-panel-2, rgba(60, 60, 60, 0.4));
    border-left: 4px solid var(--tch-border, #627b83);
    border-radius: 4px;
    padding: 4px 8px;
    margin: 4px 0 6px 0;
    width: fit-content;
    max-width: 90%;
    font-size: 0.85em;
    cursor: pointer;
    transition: background-color 0.2s;
}
.reply-box:hover { background-color: var(--tch-panel-3, rgba(80, 80, 80, 0.5)); border-left-color: var(--tch-accent, #8aaeb8); }
.reply-header { font-weight: bold; color: var(--tch-pinktext, #aaa); font-size: 0.9em; margin-bottom: 2px; }
.reply-msg { color: var(--tch-text-2, #ddd); font-style: italic; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.reply-box.tch-reply-me { border-left-color: var(--tch-highlight-border, #ffcc00); }

/* Barra "Respondendo a" acima da caixa de texto */
#tch-replybar {
    display: flex; align-items: center; gap: 6px;
    background: var(--tch-panel, rgba(60, 60, 60, 0.6)); border-left: 4px solid var(--tch-accent, #8aaeb8); border-radius: 4px;
    padding: 3px 6px; margin: 2px 0; font-size: 0.85em;
}
#tch-replybar .tch-replybar-text { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--tch-text, #ddd); }
#tch-replybar .tch-replybar-text b { color: var(--tch-name, #fff); }
#tch-replybar button { background: none; border: none; color: var(--tch-text-2, #aaa); cursor: pointer; font-size: 1.1em; padding: 0 4px; }
#tch-replybar button:hover { color: var(--tch-accent-hover, #fff); }

/* Animação */
.highlight-anim { animation: reply-flash 1.5s ease-out; }
@keyframes reply-flash { 0% { background-color: color-mix(in srgb, var(--tch-accent, #ff0) 30%, transparent); } 100% { background-color: transparent; } }
`;

const ID_PATTERN = /^\d{1,10}$/;
const PREVIEW_MAX = 60;
const PREFIX = /^\s*\.reply\s+(\d{1,10})\s*(?:@([\w-]{1,20})(?=\s|$)\s*)?/i;

/** Resposta sendo escrita: { id, author } ou null. */
let pending = null;

function findMessage(id) {
    if (!ID_PATTERN.test(String(id))) return null;
    return document.querySelector(`#messagebuffer [data-msg-id="${id}"]`);
}

function scrollToMessage(id) {
    const target = findMessage(id);
    if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.classList.remove("highlight-anim");
        void target.offsetWidth;
        target.classList.add("highlight-anim");
    } else {
        console.warn("[ChatReply] Mensagem original não encontrada.");
    }
}

/** Nome exibido do autor de uma linha do chat. */
function getAuthor(node) {
    const strong = node.querySelector(".username");
    if (strong) return strong.textContent.replace(/:\s*$/, "").trim();
    // Mensagens seguidas do mesmo usuario nao mostram o nome; usa o que o ChatId guardou
    return node.dataset.msgUser || "Desconhecido";
}

/** Texto puro (sem HTML) da mensagem, para o preview. */
function getPreviewText(node) {
    const span = getMessageSpan(node);
    if (!span) return "";

    const clone = span.cloneNode(true);
    // Emotes viram o nome do emote; imagens do chat viram "[imagem]"
    clone.querySelectorAll(".chat-embed-container, .tch-embed-placeholder").forEach(el => el.replaceWith(document.createTextNode("[imagem]")));
    clone.querySelectorAll("img").forEach(img => {
        img.replaceWith(document.createTextNode(img.title || img.alt || "[imagem]"));
    });
    // Spoilers nao aparecem no preview
    clone.querySelectorAll(".tch-spoiler").forEach(el => el.replaceWith(document.createTextNode("[spoiler]")));

    let text = clone.textContent.replace(/\s+/g, " ").trim();
    if (text.length > PREVIEW_MAX) text = text.substring(0, PREVIEW_MAX) + "...";
    return text;
}

// ---------- barra "Respondendo a" ----------

function hideBar() {
    const bar = document.getElementById("tch-replybar");
    if (bar) bar.remove();
}

function cancelReply() {
    pending = null;
    hideBar();
}

function showBar(author, preview) {
    hideBar();
    const bar = document.createElement("div");
    bar.id = "tch-replybar";

    const text = document.createElement("span");
    text.className = "tch-replybar-text";
    const who = document.createElement("b");
    who.textContent = author;
    text.append("↪ Respondendo a ", who, preview ? ": " + preview : "");

    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "✕";
    close.title = "Cancelar resposta (Esc)";
    close.addEventListener("click", () => {
        cancelReply();
        const cl = document.getElementById("chatline");
        if (cl) cl.focus();
    });

    bar.append(text, close);
    insertAboveChatInput(bar);
}

/** Comeca uma resposta a mensagem com esse ID. */
function replyToId(id) {
    if (!ID_PATTERN.test(String(id))) return;
    const node = findMessage(id);
    const author = node ? getAuthor(node) : "";
    pending = { id: String(id), author: USERNAME.test(author) ? author : "" };
    showBar(pending.author || "mensagem", node ? getPreviewText(node) : "");

    // Tira um ".reply 123" digitado a mao, se houver (o prefixo vai no envio)
    const chatline = document.getElementById("chatline");
    if (chatline) {
        chatline.value = chatline.value.replace(/^\.reply\s+\S+\s*/, "");
        chatline.focus();
    }
}

/**
 * Chamado pelo UITweaks antes de enviar: coloca ".reply <id> @autor" na frente.
 * Comandos (/me, .roll...) saem sem prefixo e a resposta continua pendente.
 */
function beforeSubmit(text) {
    if (!pending) return text;
    const trimmed = text.trim();
    if (trimmed.startsWith("/") || isCommand(trimmed)) return text;
    if (/^\.reply\s/i.test(trimmed)) { cancelReply(); return text; }

    const prefix = `.reply ${pending.id} ` + (pending.author ? `@${pending.author} ` : "");
    cancelReply();
    return prefix + text.replace(/^\s+/, "");
}

// ---------- mostrar respostas no chat ----------

/** Monta a caixa "Respondendo a ...". Tudo com textContent: o texto citado vem do chat e NUNCA pode virar HTML. */
function buildReplyBox(targetId, fallbackAuthor) {
    const targetMsg = findMessage(targetId);
    let username = fallbackAuthor || "Desconhecido";
    let text = "Mensagem antiga ou apagada";

    if (targetMsg) {
        username = getAuthor(targetMsg);
        text = getPreviewText(targetMsg);
    }

    const box = document.createElement("div");
    box.className = "reply-box";
    box.dataset.replyTo = targetId;
    box.dataset.replyAuthor = username;
    box.addEventListener("click", () => scrollToMessage(targetId));

    const header = document.createElement("span");
    header.className = "reply-header";
    header.textContent = `↪ Respondendo a ${username}:`;

    const msg = document.createElement("span");
    msg.className = "reply-msg";
    msg.textContent = text;

    box.append(header, " ", msg);
    return box;
}

function addReplyButton(node) {
    if (node.querySelector(".reply-btn") || !node.dataset.msgId) return;

    const btn = document.createElement("span");
    btn.className = "reply-btn";
    btn.textContent = "↩";
    btn.title = "Responder";
    btn.addEventListener("click", () => replyToId(node.dataset.msgId));
    node.appendChild(btn);
}

/** Avisa quem foi respondido quando o CyTube nao avisou (resposta sem @nome). */
function markReplyToMe(node, box) {
    const me = myName();
    if (!me || box.dataset.replyAuthor.toLowerCase() !== me.toLowerCase()) return;
    if ((node.dataset.msgUser || "").toLowerCase() === me.toLowerCase()) return; // respondeu a si mesmo
    box.classList.add("tch-reply-me");
    if (node.classList.contains("nick-highlight")) return; // o CyTube ja destacou e avisou (tinha @nome)
    node.classList.add("nick-highlight");
    if (!getSetting("notify")) return; // aviso desligado no menu de configuracoes
    try {
        if (typeof window.pingMessage === "function") window.pingMessage(true, node.dataset.msgUser || "", "respondeu a voce");
    } catch (e) { /* aviso e opcional */ }
}

/** Troca o prefixo ".reply 123456 @nome" pela caixa de resposta. */
function renderReply(node) {
    if (node.dataset.replyRendered) return;

    const span = getMessageSpan(node);
    const first = span && span.firstChild;
    if (!first || first.nodeType !== Node.TEXT_NODE) return;

    const match = first.nodeValue.match(PREFIX);
    if (!match) return;

    const id = match[1];
    const mention = match[2] || "";
    const target = findMessage(id);
    const targetAuthor = target ? getAuthor(target) : "";
    // O @nome logo apos o ID so some do texto se for o autor da mensagem respondida
    // (ou se ela nao estiver mais na tela); um @ escrito para outra pessoa fica.
    const dropMention = mention && (!target || targetAuthor.toLowerCase() === mention.toLowerCase());
    const cut = dropMention ? match[0].length : first.nodeValue.match(/^\s*\.reply\s+\d{1,10}\s*/i)[0].length;

    node.dataset.replyRendered = "true";
    first.nodeValue = first.nodeValue.substring(cut);
    const box = buildReplyBox(id, dropMention ? mention : "");
    node.insertBefore(box, span);
    markReplyToMe(node, box);
}

/**
 * O aviso do navegador do CyTube (pingMessage) mostra o texto cru da mensagem;
 * troca ".reply 123456 @nome texto" por "↪ texto".
 */
export function cleanReplyText(text) {
    return String(text).replace(/^\s*\.reply\s+\d{1,10}\s*(?:@[\w-]{1,20}(?=\s|$)\s*)?/i, "↪ ");
}

function cleanNotifications() {
    const original = window.pingMessage;
    if (typeof original !== "function" || original.__tchClean) return;
    const wrapped = function (isHighlight, title, body) {
        return original.call(this, isHighlight, title, typeof body === "string" ? cleanReplyText(body) : body);
    };
    wrapped.__tchClean = true;
    window.pingMessage = wrapped;
}

function processLine(node) {
    if (isServerWhisper(node)) return;
    addReplyButton(node);
    renderReply(node);
}

function init() {
    console.log("[ChatReply] Inicializando...");
    injectStyle("chat-reply-css", styles);

    window.replyToMessage = replyToId;
    window.scrollToMessage = scrollToMessage;
    cleanNotifications();

    // Esc na caixa de texto cancela a resposta
    document.addEventListener("keydown", (ev) => {
        if (pending && ev.key === "Escape" && ev.target && ev.target.id === "chatline") {
            ev.preventDefault();
            cancelReply();
        }
    }, true);

    // Precisa rodar DEPOIS do ChatId.init(), que gera os IDs
    watchChatLines(processLine);
}

export default { init, beforeSubmit, cancelReply };
