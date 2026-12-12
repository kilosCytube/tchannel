// src/modules/chatEmbeds.js
// ".embed <link de imagem>" no chat vira a imagem inline.
import { getMessageSpan, watchChatLines } from "./chatCore.js";

const IMAGE_EXT = /\.(jpe?g|png|gif|webp|bmp)$/i;

/** So http(s), e a extensao precisa estar no fim do caminho (nao vale "?x=.png"). */
function isImageUrl(href) {
    try {
        const url = new URL(href);
        return (url.protocol === "https:" || url.protocol === "http:") && IMAGE_EXT.test(url.pathname);
    } catch (e) {
        return false;
    }
}

function createImage(url) {
    const container = document.createElement("div");
    container.className = "chat-embed-container";
    container.style.marginTop = "5px";

    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";

    const img = document.createElement("img");
    img.src = url;
    img.className = "chat-embed-image";
    img.style.cssText = "max-width: 400px; max-height: 200px; border-radius: 4px; display: block;";
    img.addEventListener("load", () => {
        if (window.SCROLLCHAT && typeof window.scrollChat === "function") window.scrollChat();
    });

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
        if (!match || !isImageUrl(anchor.href)) continue;

        prev.nodeValue = prev.nodeValue.substring(0, prev.nodeValue.length - match[0].length + match[1].length);
        anchor.replaceWith(createImage(anchor.href));
        node.dataset.embedProcessed = "true";
    }
}

function init() {
    watchChatLines(embedImages);
    console.log("[ChatEmbeds] Observador de imagens iniciado.");
}

export default { init };
