// src/modules/chatReply.js
import { getMessageSpan, isServerWhisper, watchChatLines } from "./chatCore.js";

const styles = `
/* Garante que a mensagem seja a referência para o botão absoluto */
div[class*="chat-msg-"] {
    position: relative !important;
}

/* Botão de Reply (Posicionamento Absoluto) */
.reply-btn {
    position: absolute;
    top: 2px;      /* Distância do topo */
    right: 5px;    /* Distância da direita (fixa, independente da scrollbar) */
    cursor: pointer;
    font-size: 1.1em;
    color: #888;
    opacity: 0;
    transition: opacity 0.2s, color 0.2s;
    user-select: none;
    z-index: 10;   /* Garante que fique acima de tudo */
}

/* Mostra ao passar o mouse na mensagem */
div[class*="chat-msg-"]:hover .reply-btn {
    opacity: 1;
}

.reply-btn:hover {
    color: #ffcc00;
    opacity: 1 !important;
    text-shadow: 0 0 3px rgba(0,0,0,0.5);
}

/* Caixa de Resposta */
.reply-box {
    /* clear: both não é mais necessário com absolute, mas mal não faz */
    clear: both;
    position: relative;
    display: flex;
    flex-direction: column;
    background-color: rgba(60, 60, 60, 0.4);
    border-left: 4px solid #627b83;
    border-radius: 4px;
    padding: 4px 8px;
    margin: 4px 0 6px 0;
    width: fit-content;
    max-width: 90%; /* Deixa espaço para o botão não sobrepor texto longo */
    font-size: 0.85em;
    cursor: pointer;
    transition: background-color 0.2s;
}
.reply-box:hover { background-color: rgba(80, 80, 80, 0.5); border-left-color: #8aaeb8; }
.reply-header { font-weight: bold; color: #aaa; font-size: 0.9em; margin-bottom: 2px; }
.reply-msg { color: #ddd; font-style: italic; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* Animação */
.highlight-anim { animation: reply-flash 1.5s ease-out; }
@keyframes reply-flash { 0% { background-color: rgba(255, 255, 0, 0.3); } 100% { background-color: transparent; } }
`;

function injectStyles() {
    if (!document.getElementById('chat-reply-css')) {
        const styleSheet = document.createElement("style");
        styleSheet.id = 'chat-reply-css';
        styleSheet.innerText = styles;
        document.head.appendChild(styleSheet);
    }
}

const ID_PATTERN = /^\d{1,10}$/;
const PREVIEW_MAX = 60;

function findMessage(id) {
    if (!ID_PATTERN.test(String(id))) return null;
    return document.querySelector(`#messagebuffer [data-msg-id="${id}"]`);
}

function replyToId(id) {
    const chatline = document.getElementById("chatline");
    if (!chatline || !ID_PATTERN.test(String(id))) return;

    const currentText = chatline.value.replace(/^\.reply\s+\S+\s*/, "");
    chatline.value = `.reply ${id} ${currentText}`;
    chatline.focus();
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
    // Emotes viram o nome do emote em vez de sumirem
    clone.querySelectorAll("img").forEach(img => {
        img.replaceWith(document.createTextNode(img.title || img.alt || "[imagem]"));
    });

    let text = clone.textContent.replace(/\s+/g, " ").trim();
    if (text.length > PREVIEW_MAX) text = text.substring(0, PREVIEW_MAX) + "...";
    return text;
}

/**
 * Monta a caixa "Respondendo a ...".
 * Tudo e criado com textContent: o texto citado vem do chat e NUNCA pode virar HTML.
 */
function buildReplyBox(targetId) {
    const targetMsg = findMessage(targetId);
    let username = "Desconhecido";
    let text = "Mensagem antiga ou apagada";

    if (targetMsg) {
        username = getAuthor(targetMsg);
        text = getPreviewText(targetMsg);
    }

    const box = document.createElement("div");
    box.className = "reply-box";
    box.dataset.replyTo = targetId;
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

    // Posicao absoluta: fica no canto direito da mensagem
    node.appendChild(btn);
}

/** Troca o prefixo ".reply 123456" pela caixa de resposta. */
function renderReply(node) {
    if (node.dataset.replyRendered) return;

    const span = getMessageSpan(node);
    const first = span && span.firstChild;
    if (!first || first.nodeType !== Node.TEXT_NODE) return;

    const match = first.nodeValue.match(/^\s*\.reply\s+(\d{1,10})\s*/i);
    if (!match) return;

    node.dataset.replyRendered = "true";
    first.nodeValue = first.nodeValue.substring(match[0].length);
    node.insertBefore(buildReplyBox(match[1]), span);
}

function processLine(node) {
    if (isServerWhisper(node)) return;
    addReplyButton(node);
    renderReply(node);
}

function init() {
    console.log("[ChatReply] Inicializando...");
    injectStyles();

    window.replyToMessage = replyToId;
    window.scrollToMessage = scrollToMessage;

    // Precisa rodar DEPOIS do ChatId.init(), que gera os IDs
    watchChatLines(processLine);
}

export default { init };
