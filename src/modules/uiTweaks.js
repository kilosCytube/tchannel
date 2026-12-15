// src/modules/uiTweaks.js
import { emitChat, isThrottled } from "./chatCore.js";

const LINE_DELAY_MS = 150;      // intervalo minimo entre linhas de uma mensagem multilinha
const THROTTLE_RETRY_MS = 250;  // espera enquanto o cooldown anti-flood estiver ativo

/** ---------------------------
 * Pipeline de envio
 * -------------------------- */

// Funcoes chamadas para cada linha antes do envio.
// Se uma delas retornar true, a linha foi tratada (ex: um comando) e nao vai ao chat.
const outgoingHandlers = [];

function onOutgoing(handler) {
    if (typeof handler === "function") outgoingHandlers.push(handler);
}

// Funcoes que podem reescrever o texto inteiro antes do envio (ex: o reply
// coloca ".reply <id> @nome" na frente). Recebem o texto e devolvem o novo texto.
const beforeSubmitHandlers = [];

function onBeforeSubmit(handler) {
    if (typeof handler === "function") beforeSubmitHandlers.push(handler);
}

function applyBeforeSubmit(text) {
    for (const handler of beforeSubmitHandlers) {
        try {
            const out = handler(text);
            if (typeof out === "string") text = out;
        } catch (e) {
            console.error("[UITweaks] Erro em handler antes do envio:", e);
        }
    }
    return text;
}

function sendLine(line) {
    for (const handler of outgoingHandlers) {
        try {
            if (handler(line) === true) return;
        } catch (e) {
            console.error("[UITweaks] Erro em handler de envio:", e);
        }
    }
    emitChat(line);
}

/**
 * Intervalo entre linhas. Para quem esta sujeito ao anti-flood do canal
 * (rank abaixo de moderador), respeita o ritmo configurado, senao o servidor
 * descarta as linhas excedentes.
 */
function lineDelay() {
    const opts = (window.CHANNEL && window.CHANNEL.opts) || {};
    const rank = (window.CLIENT && window.CLIENT.rank) || 0;
    const params = opts.chat_antiflood_params;

    if (opts.chat_antiflood && rank < 2 && params && params.sustained > 0) {
        return Math.max(LINE_DELAY_MS, Math.ceil(1000 / params.sustained) + 100);
    }
    return LINE_DELAY_MS;
}

function sendLines(lines) {
    const queue = lines.filter(line => line.trim() !== "");

    function sendNext() {
        if (queue.length === 0) return;
        if (isThrottled()) {
            setTimeout(sendNext, THROTTLE_RETRY_MS);
            return;
        }
        sendLine(queue.shift());
        if (queue.length > 0) setTimeout(sendNext, lineDelay());
    }

    sendNext();
}

/**
 * Envia o texto da caixa. Retorna false se nada foi enviado
 * (texto vazio ou cooldown ativo; igual ao CyTube, o texto fica na caixa).
 */
function submit(rawMsg) {
    if (rawMsg.trim() === "" || isThrottled()) return false;

    // Histórico Local
    if (!Array.isArray(window.CHATHIST)) window.CHATHIST = [];
    window.CHATHIST.push(rawMsg);
    window.CHATHISTIDX = window.CHATHIST.length;

    rawMsg = applyBeforeSubmit(rawMsg);

    // --- PROTEÇÃO DE COMANDOS ---
    // Se começar com / (ex: /me, /afk, /clear), envia tudo como UMA mensagem
    if (rawMsg.trim().startsWith("/")) {
        emitChat(rawMsg.trim().replace(/\s*\n\s*/g, " "));
        return true;
    }

    // Divide por quebra de linha e envia sequencialmente
    sendLines(rawMsg.split("\n"));
    return true;
}

function submitChatline(chatline) {
    if (submit(chatline.value)) {
        chatline.value = "";
        chatline.style.height = "auto";
    }
}

/**
 * O botao "Send" opcional do CyTube (Opcoes > Chat) envia o texto cru, sem passar
 * pelos comandos nem pelo Name Color. Capturamos o clique antes do handler dele.
 */
function hijackSendButton() {
    document.addEventListener("click", (ev) => {
        const btn = ev.target && ev.target.closest ? ev.target.closest("#chatbtn") : null;
        if (!btn) return;

        const chatline = document.getElementById("chatline");
        if (!chatline || chatline.tagName !== "TEXTAREA") return;

        ev.preventDefault();
        ev.stopImmediatePropagation();
        submitChatline(chatline);
    }, true);
}

/** ---------------------------
 * Chat multilinha
 * -------------------------- */
function caretOnFirstLine(el) {
    return el.value.substring(0, el.selectionStart).indexOf("\n") === -1;
}

function caretOnLastLine(el) {
    return el.value.substring(el.selectionEnd).indexOf("\n") === -1;
}

function makeChatMultiline() {
    try {
        var oldChatline = $("#chatline");
        // Verifica se já não é textarea para evitar duplicidade
        if (oldChatline.length > 0 && oldChatline[0].tagName !== "TEXTAREA") {
            var newChatline = $("<textarea/>");

            // Copia atributos essenciais
            newChatline.attr({
                'id': oldChatline.attr('id'),
                'class': oldChatline.attr('class'),
                // celular: sem Shift+Enter e sem espaco para a dica longa
                'placeholder': window.matchMedia && window.matchMedia("(max-width: 600px), (hover: none)").matches
                    ? 'Envie uma mensagem' : 'Envie uma mensagem (Shift+Enter para pular linha)',
                'maxlength': oldChatline.attr('maxlength'),
                'spellcheck': 'false',
                'rows': '1'
            });
            newChatline.prop('disabled', oldChatline.prop('disabled'));

            oldChatline.replaceWith(newChatline);

            // Auto-resize: Aumenta a caixa conforme digita
            newChatline.on('input', function() {
                this.style.height = 'auto';
                this.style.height = (this.scrollHeight) + 'px';
            });

            // --- Handler de Teclas ---
            newChatline.on('keydown', function(ev) {
                // [ENTER] Enviar Mensagem
                if (ev.keyCode === 13 && !ev.shiftKey) {
                    ev.preventDefault();
                    submitChatline(this);
                }
                // [TAB] Autocompletar Nomes
                else if (ev.keyCode === 9) {
                    try {
                        if (window.chatTabComplete) window.chatTabComplete(ev.target);
                    } catch (e) { console.error(e); }
                    ev.preventDefault();
                    return false;
                }
                // [SETA CIMA] Histórico Anterior (so com o cursor na primeira linha,
                // para nao atrapalhar a navegacao num texto multilinha)
                else if (ev.keyCode === 38 && !ev.shiftKey && caretOnFirstLine(this)) {
                    if (window.CHATHIST && window.CHATHISTIDX > 0) {
                        ev.preventDefault();
                        window.CHATHISTIDX--;
                        $(this).val(window.CHATHIST[window.CHATHISTIDX]); this.dispatchEvent(new Event("input", { bubbles: true }));
                    }
                }
                // [SETA BAIXO] Histórico Próximo (so com o cursor na ultima linha)
                else if (ev.keyCode === 40 && !ev.shiftKey && caretOnLastLine(this)) {
                    if (window.CHATHIST && window.CHATHISTIDX < window.CHATHIST.length - 1) {
                        ev.preventDefault();
                        window.CHATHISTIDX++;
                        $(this).val(window.CHATHIST[window.CHATHISTIDX]); this.dispatchEvent(new Event("input", { bubbles: true }));
                    } else if (window.CHATHIST) {
                        window.CHATHISTIDX = window.CHATHIST.length;
                        $(this).val(""); this.dispatchEvent(new Event("input", { bubbles: true }));
                    }
                }
            });

            hijackSendButton();
            console.log("[UITweaks] Chat Multilinha ativado.");
        }
    } catch (e) {
        console.error("[UITweaks] Erro:", e);
    }
}

function init() {
    const brand = document.querySelector('.navbar-brand');
    if (brand) brand.textContent = 'Tchannel';
    makeChatMultiline();
}

export default { init, onOutgoing, onBeforeSubmit };
