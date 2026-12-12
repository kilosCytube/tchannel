// src/modules/chatCore.js
// Funcoes de chat compartilhadas pelos outros modulos:
// envio (com a mesma logica do CyTube), mensagens locais e utilitarios de DOM.

/** Escapa texto para poder ser usado com seguranca em innerHTML. */
export function escapeHtml(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/** true enquanto o cooldown anti-flood do CyTube estiver ativo. */
export function isThrottled() {
    return window.CHATTHROTTLE === true;
}

/**
 * Envia uma mensagem ao chat replicando o handler original do CyTube (ui.js):
 * chapeu de admin (/a), "Name Color" (meta.modflair) e o atalho /m.
 */
export function emitChat(msg) {
    const client = window.CLIENT || {};
    const opts = window.USEROPTS || {};
    const modRank = (window.Rank && window.Rank.Moderator) || 2;
    const meta = {};

    if (opts.adminhat && client.rank >= 255) {
        msg = "/a " + msg;
    } else if (opts.modhat && client.rank >= modRank) {
        meta.modflair = client.rank;
    }

    // O comando /m nao existe mais no servidor; o CyTube emula no cliente
    if (client.rank >= 2 && msg.indexOf("/m ") === 0) {
        meta.modflair = client.rank;
        msg = msg.substring(3);
    }

    window.socket.emit("chatMsg", { msg: msg, meta: meta });
}

/**
 * Mostra uma mensagem so para voce (sussurro "[server]").
 * O texto e escapado; quebras de linha viram <br>.
 */
export function localMessage(text) {
    if (typeof window.addChatMessage !== "function") return;

    try {
        // O CyTube descarta mensagens com horario menor que LASTCHAT.time.
        // O relogio local pode estar atrasado em relacao ao servidor, entao usamos
        // pelo menos LASTCHAT.time e depois restauramos o valor original.
        const last = window.LASTCHAT;
        const prevTime = last ? last.time : undefined;
        const base = typeof prevTime === "number" && isFinite(prevTime) ? prevTime : 0;

        window.addChatMessage({
            username: "[server]",
            msg: escapeHtml(text).replace(/\n/g, "<br>"),
            meta: { addClass: "server-whisper", addClassToNameAndTimestamp: true },
            time: Math.max(Date.now(), base)
        });

        if (last) last.time = prevTime;
    } catch (e) {
        console.error("[ChatCore] Erro ao mostrar mensagem local:", e);
    }
}

/** true se o elemento e uma linha de mensagem de usuario (div.chat-msg-*). */
export function isChatLine(node) {
    return !!node && node.nodeType === 1 &&
        typeof node.className === "string" && /(^|\s)chat-msg-/.test(node.className);
}

/** true se a linha e um sussurro local (mensagens "[server]" geradas no cliente). */
export function isServerWhisper(node) {
    return !!node.querySelector(".server-whisper");
}

/** Usuario "seguro" usado pelo CyTube na classe chat-msg-<usuario>. */
export function safeUsername(name) {
    return String(name).replace(/[^\w-]/g, "\\$");
}

/** Le o usuario da classe chat-msg-<usuario> da linha. */
export function userFromClass(node) {
    const cls = node.className.split(/\s+/).find(c => c.indexOf("chat-msg-") === 0);
    return cls ? cls.substring("chat-msg-".length) : null;
}

/**
 * O <span> com o texto da mensagem (o ultimo span filho, ignorando timestamp,
 * botao de reply e controles nossos com a classe "tch-ui").
 */
export function getMessageSpan(node) {
    const spans = Array.from(node.children).filter(el =>
        el.tagName === "SPAN" &&
        !el.classList.contains("timestamp") &&
        !el.classList.contains("reply-btn") &&
        !el.classList.contains("tch-ui"));
    return spans.length ? spans[spans.length - 1] : null;
}

/** Seu nome no CyTube (vazio se nao estiver logado). */
export function myName() {
    return (window.CLIENT && window.CLIENT.name) || "";
}

/** Rank de quem esta na lista de usuarios agora, ou null se nao estiver. */
export function userRank(name) {
    try {
        if (typeof window.findUserlistItem !== "function") return null;
        const item = window.findUserlistItem(String(name));
        if (!item) return null;
        const rank = Number(item.data("rank"));
        return isFinite(rank) ? rank : null;
    } catch (e) {
        return null;
    }
}

/** Nomes validos no CyTube. */
export const USERNAME = /^[\w-]{1,20}$/;

/** Adiciona um <style> uma vez. */
export function injectStyle(id, css) {
    if (document.getElementById(id)) return;
    const style = document.createElement("style");
    style.id = id;
    style.textContent = css;
    document.head.appendChild(style);
}

/** Coloca um elemento logo acima da caixa de texto do chat. */
export function insertAboveChatInput(el) {
    const chatline = document.getElementById("chatline");
    if (!chatline) return false;
    const anchor = chatline.closest("form") || chatline;
    anchor.parentNode.insertBefore(el, anchor);
    return true;
}

/** Insere texto na posicao do cursor da caixa do chat. */
export function insertIntoChatline(text) {
    const cl = document.getElementById("chatline");
    if (!cl || cl.disabled) return;
    const start = typeof cl.selectionStart === "number" ? cl.selectionStart : cl.value.length;
    const end = typeof cl.selectionEnd === "number" ? cl.selectionEnd : cl.value.length;
    const before = cl.value.substring(0, start);
    const pad = before && !/\s$/.test(before) ? " " : "";
    cl.value = before + pad + text + cl.value.substring(end);
    const caret = (before + pad + text).length;
    cl.focus();
    try { cl.setSelectionRange(caret, caret); } catch (e) { /* input sem selecao */ }
}

/** Posiciona um painel fixo perto do botao: abaixo se couber, senao acima, senao no topo. */
export function placeNear(panel, button) {
    const r = button.getBoundingClientRect();
    const w = panel.offsetWidth, h = panel.offsetHeight;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = r.top - h - 6;
    if (top < 8) top = 8;
    panel.style.left = left + "px";
    panel.style.top = top + "px";
}

/** Segundo do dia em UTC (data-utc-second das linhas) -> "HH:MM" no horario de quem ve. */
export function localClock(utcSecond) {
    if (typeof utcSecond !== "number" || !isFinite(utcSecond)) return "--:--";
    let s = (utcSecond - new Date().getTimezoneOffset() * 60) % 86400;
    if (s < 0) s += 86400;
    return String(Math.floor(s / 3600)).padStart(2, "0") + ":" + String(Math.floor(s / 60) % 60).padStart(2, "0");
}

/** Se a pessoa estava no fim do chat, continua no fim (mesma regra do CyTube). */
export function keepChatAtBottom() {
    try {
        if (window.SCROLLCHAT && typeof window.scrollChat === "function") window.scrollChat();
    } catch (e) { /* opcional */ }
}

/**
 * Processa as linhas que ja estao no chat e observa as novas.
 * Os callbacks rodam na ordem em que os modulos chamam esta funcao.
 */
export function watchChatLines(callback) {
    const buffer = document.getElementById("messagebuffer");
    if (!buffer) return null;

    const run = node => {
        if (!isChatLine(node)) return;
        try {
            callback(node);
        } catch (e) {
            console.error("[ChatCore] Erro ao processar mensagem:", e);
        }
    };

    Array.from(buffer.children).forEach(run);
    keepChatAtBottom();

    const observer = new MutationObserver(mutations => {
        for (const mutation of mutations) {
            mutation.addedNodes.forEach(run);
        }
        // O CyTube rola o chat ANTES de nos mexermos na linha (caixa de resposta,
        // divisoria etc. deixam a linha mais alta); rola de novo para nao cortar a mensagem.
        keepChatAtBottom();
    });
    observer.observe(buffer, { childList: true });
    return observer;
}
