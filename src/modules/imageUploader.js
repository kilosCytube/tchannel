// src/modules/imageUploader.js
//
// Colar uma imagem no chat (Ctrl+V) envia a imagem e coloca ".embed <link>" na caixa.
//
// O envio passa pelo proxy do canal (proxy/worker.js, um Cloudflare Worker),
// porque os navegadores nao conseguem enviar direto ao Litterbox/catbox.
// O proxy aceita so imagens, tem limite de tamanho e de envios por pessoa, e
// repassa ao Litterbox (apagado em 24h) ou ao catbox (permanente).
//
// Por padrao o envio e TEMPORARIO (Litterbox, 24h). Se o Litterbox estiver fora
// do ar, nada vira permanente sozinho: o usuario e avisado e precisa colar a
// MESMA imagem de novo em ate 30 s para confirmar o envio permanente (catbox).
import { localMessage } from "./chatCore.js";

// Endereco do proxy
let UPLOAD_ENDPOINT = "https://img-upload.tchannel-tv.workers.dev/upload";

/** So para os testes (test/tests.js). */
export function _setEndpointForTests(url) { UPLOAD_ENDPOINT = url; }

const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 40000;
const CONFIRM_WINDOW_MS = 30000; // prazo para colar de novo e confirmar o envio permanente
// So aceitamos de volta um link de arquivo do catbox/Litterbox
const RESULT_URL = /^https:\/\/(files|litter)\.catbox\.moe\/[a-z0-9]{4,16}\.(png|jpe?g|gif|webp)$/i;

const ERRORS = {
    413: "imagem grande demais (maximo 8 MB).",
    415: "so imagens PNG, JPG, GIF ou WebP.",
    429: "muitos envios seguidos; espere alguns minutos.",
    502: "o servidor de imagens nao respondeu; tente de novo mais tarde."
};

/** Imagem que falhou no envio temporario e espera confirmacao para ir como permanente. */
let pendingPermanent = null; // { hash, until }

class TempUnavailable extends Error {}

function isConfigured() {
    return !UPLOAD_ENDPOINT.includes("REPLACE-ME");
}

async function fileHash(file) {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

async function uploadImage(file, mode) {
    const form = new FormData();
    form.append("file", file, "image");
    form.append("mode", mode);

    let res;
    try {
        res = await fetch(UPLOAD_ENDPOINT, {
            method: "POST",
            body: form,
            credentials: "omit",
            referrerPolicy: "no-referrer",
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
    } catch (e) {
        throw new Error("sem conexao com o servidor de upload.");
    }

    let body = {};
    try { body = await res.json(); } catch (e) { /* resposta invalida */ }

    if (res.ok && typeof body.url === "string" && RESULT_URL.test(body.url)) {
        return { url: body.url, expires: body.expires || null };
    }
    if (res.status === 502 && mode === "temp") throw new TempUnavailable();
    throw new Error(ERRORS[res.status] || "resposta inesperada do servidor de upload.");
}

/** Decide o modo: permanente so se for a mesma imagem que o usuario confirmou colando de novo. */
async function chooseMode(file) {
    if (!pendingPermanent || Date.now() > pendingPermanent.until) {
        pendingPermanent = null;
        return { mode: "temp", hash: null };
    }
    const hash = await fileHash(file);
    if (hash === pendingPermanent.hash) {
        pendingPermanent = null;
        return { mode: "perm", hash };
    }
    return { mode: "temp", hash };
}

async function handleImage(file, chatInput, originalText) {
    if (file.size > MAX_BYTES) throw new Error(ERRORS[413]);

    const { mode, hash } = await chooseMode(file);
    try {
        return await uploadImage(file, mode);
    } catch (e) {
        if (!(e instanceof TempUnavailable)) throw e;
        pendingPermanent = { hash: hash || await fileHash(file), until: Date.now() + CONFIRM_WINDOW_MS };
        localMessage(
            "O servidor de imagens temporarias (apagadas em 24h) esta fora do ar.\n" +
            "Para enviar esta imagem como PERMANENTE (ela NAO sera apagada), " +
            "cole a mesma imagem de novo nos proximos 30 segundos.");
        return null;
    }
}

function handlePaste(e) {
    const items = (e.clipboardData || (e.originalEvent && e.originalEvent.clipboardData) || {}).items || [];
    let file = null;

    for (const item of items) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
            file = item.getAsFile();
            break;
        }
    }
    if (!file) return; // texto normal: deixa colar

    e.preventDefault();

    if (!isConfigured()) {
        localMessage("O envio de imagens ainda nao esta configurado neste canal.");
        return;
    }

    const chatInput = e.target;
    const originalText = chatInput.value;

    // Feedback visual
    chatInput.value = "[Enviando imagem...]";
    chatInput.disabled = true;
    chatInput.style.cursor = "wait";

    handleImage(file, chatInput, originalText)
        .then(result => {
            if (!result) {
                chatInput.value = originalText;
                return;
            }
            const prefix = originalText ? originalText + " " : "";
            chatInput.value = `${prefix}.embed ${result.url}`;
            localMessage(result.expires
                ? `Imagem enviada. Ela sera apagada em ${result.expires}.`
                : "Imagem enviada como PERMANENTE.");
        })
        .catch(err => {
            chatInput.value = originalText;
            // Mensagem local em vez de alert(), que travava a pagina
            localMessage(`Falha no upload da imagem: ${err.message}`);
        })
        .finally(() => {
            chatInput.disabled = false;
            chatInput.style.cursor = "text";
            chatInput.focus();
        });
}

function init() {
    console.log("[ImageUploader] Inicializando...");
    // Um listener no documento: funciona mesmo que a caixa de texto seja trocada
    document.addEventListener("paste", (e) => {
        if (e.target && e.target.id === "chatline") handlePaste(e);
    });
}

export default { init };
