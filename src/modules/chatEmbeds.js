// src/modules/chatEmbeds.js
// ".embed <link de imagem>" no chat vira a imagem inline.
// A imagem e carregada pelo proxy wsrv.nl (ver imageProxy.js), nunca direto do
// link original, para que quem postou nao descubra o IP de quem viu.
import { getMessageSpan, watchChatLines } from "./chatCore.js";
import { proxiedImageUrl } from "./imageProxy.js";

const DISPLAY_SIZE = { w: 800, h: 400 };   // o CSS mostra no maximo 400x200 (800x400 para telas retina)
const FULL_SIZE = { w: 2000, h: 2000 };    // tamanho ao abrir a imagem numa nova aba

function createImage(originalUrl) {
    const src = proxiedImageUrl(originalUrl, DISPLAY_SIZE);
    const full = proxiedImageUrl(originalUrl, FULL_SIZE);
    if (!src || !full) return null;

    const container = document.createElement("div");
    container.className = "chat-embed-container";
    container.style.marginTop = "5px";
    container.dataset.src = src; // so para depuracao

    // O link tambem aponta para o wsrv: clicar nao abre o servidor original
    const link = document.createElement("a");
    link.href = full;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.referrerPolicy = "no-referrer";

    const img = document.createElement("img");
    img.className = "chat-embed-image";
    img.alt = "[imagem]";
    img.referrerPolicy = "no-referrer";
    img.style.cssText = "max-width: 400px; max-height: 200px; border-radius: 4px; display: block;";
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

/**
 * Procura, dentro do texto da mensagem, um link precedido de ".embed".
 * Mexe so nesses nos (nao reescreve o innerHTML da linha inteira, que
 * apagava o handler do botao de reply).
 */
function embedImages(node) {
    if (node.dataset.embedProcessed) return;
    // Respeita a opcao do usuario "remover imagens do chat"
    if (window.USEROPTS && window.USEROPTS.strip_image) return;

    const span = getMessageSpan(node);
    if (!span) return;

    for (const anchor of Array.from(span.querySelectorAll("a[href]"))) {
        const prev = anchor.previousSibling;
        if (!prev || prev.nodeType !== Node.TEXT_NODE) continue;

        const match = prev.nodeValue.match(/(^|\s)\.embed\s*$/i);
        if (!match) continue;

        const embed = createImage(anchor.href);
        if (!embed) continue; // link que nao e http(s): fica como esta

        prev.nodeValue = prev.nodeValue.substring(0, prev.nodeValue.length - match[0].length + match[1].length);
        anchor.replaceWith(embed);
        node.dataset.embedProcessed = "true";
    }
}

function init() {
    watchChatLines(embedImages);
    console.log("[ChatEmbeds] Observador de imagens iniciado.");
}

export default { init };
