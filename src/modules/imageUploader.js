// src/modules/imageUploader.js
//
// Colar (Ctrl+V) ou arrastar ate 3 imagens para o chat envia as imagens e
// coloca ".embed <link>" de cada uma na caixa de texto.
//
// O envio passa pelo proxy do canal (proxy/worker.js, um Cloudflare Worker),
// porque os navegadores nao conseguem enviar direto aos sites de imagem, e a
// chave do imgbb precisa ficar secreta no proxy.
// O proxy aceita so imagens, tira os metadados (GPS etc.), tem limite de
// tamanho e de envios por pessoa, e repassa ao imgbb (apagado em 24h) ou ao
// catbox (permanente).
//
// Anti-robo: cada envio leva um token do Cloudflare Turnstile. O script do
// Turnstile so e carregado quando alguem cola uma imagem (quem so assiste nao
// fala com o Cloudflare). A maioria nao ve nada; as vezes aparece uma caixinha
// para marcar acima do chat.
//
// Por padrao o envio e TEMPORARIO (imgbb, 24h). Se o imgbb estiver fora do ar,
// nada vira permanente sozinho: o usuario e avisado e precisa colar a MESMA
// imagem de novo em ate 30 s para confirmar o envio permanente (catbox).
import { localMessage } from "./chatCore.js";

// Endereco do proxy
let UPLOAD_ENDPOINT = "https://img-upload.tchannel-tv.workers.dev/upload";
// Chave PUBLICA do widget Turnstile (pode ficar no codigo; a secreta fica so no proxy)
const TURNSTILE_SITE_KEY = "0x4AAAAAAGr589FOF1BFRHia";
const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__tchTurnstileReady";

/** So para os testes (test/tests.js). */
export function _setEndpointForTests(url) { UPLOAD_ENDPOINT = url; }

const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 40000;
const BOT_CHECK_TIMEOUT_MS = 60000; // tempo para a pessoa marcar a caixinha, se aparecer
const CONFIRM_WINDOW_MS = 30000; // prazo para colar de novo e confirmar o envio permanente
// So aceitamos de volta um link de arquivo do imgbb ou do catbox
const RESULT_URL = /^https:\/\/(i\.ibb\.co\/[A-Za-z0-9]{4,16}\/[A-Za-z0-9._-]{1,64}|files\.catbox\.moe\/[a-z0-9]{4,16})\.(png|jpe?g|gif|webp)$/i;

const ERRORS = {
    403: "a verificacao anti-robo falhou; tente de novo.",
    413: "imagem grande demais (maximo 8 MB).",
    415: "so imagens PNG, JPG, GIF ou WebP.",
    429: "muitos envios seguidos; espere alguns minutos.",
    502: "o servidor de imagens nao respondeu; tente de novo mais tarde.",
    503: "o envio de imagens ainda nao esta configurado no servidor."
};

// ---------- anti-robo (Cloudflare Turnstile) ----------

let turnstileLoading = null;

function loadTurnstile() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    if (!turnstileLoading) {
        turnstileLoading = new Promise((resolve, reject) => {
            window.__tchTurnstileReady = () => resolve(window.turnstile);
            const s = document.createElement("script");
            s.src = TURNSTILE_SCRIPT;
            s.async = true;
            s.onerror = () => { turnstileLoading = null; reject(new Error("nao foi possivel carregar a verificacao anti-robo.")); };
            document.head.appendChild(s);
        });
    }
    return turnstileLoading;
}

function botCheckBox(chatInput) {
    let box = document.getElementById("tch-botcheck");
    if (!box) {
        box = document.createElement("div");
        box.id = "tch-botcheck";
        const form = chatInput.closest("form") || chatInput;
        form.parentNode.insertBefore(box, form);
    }
    return box;
}

/** Um token novo por envio (cada token so vale uma vez). */
async function getBotToken(chatInput) {
    const ts = await loadTurnstile();
    const box = botCheckBox(chatInput);
    return new Promise((resolve, reject) => {
        let widgetId = null;
        const done = (fn, value) => {
            clearTimeout(timer);
            try { if (widgetId !== null) ts.remove(widgetId); } catch (e) { /* ja removido */ }
            fn(value);
        };
        const fail = () => done(reject, new Error(ERRORS[403]));
        const timer = setTimeout(fail, BOT_CHECK_TIMEOUT_MS);
        widgetId = ts.render(box, {
            sitekey: TURNSTILE_SITE_KEY,
            action: "upload",
            appearance: "interaction-only", // so aparece se precisar marcar
            callback: token => done(resolve, token),
            "error-callback": fail,
            "expired-callback": fail,
            "timeout-callback": fail
        });
    });
}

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

async function uploadImage(file, mode, token) {
    const form = new FormData();
    form.append("file", file, "image");
    form.append("mode", mode);
    form.append("cf-turnstile-response", token);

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

async function handleImage(file, chatInput, status) {
    if (file.size > MAX_BYTES) throw new Error(ERRORS[413]);

    const { mode, hash } = await chooseMode(file);
    status("Verificando anti-robo");
    const token = await getBotToken(chatInput);
    status("Enviando imagem");
    try {
        return await uploadImage(file, mode, token);
    } catch (e) {
        if (!(e instanceof TempUnavailable)) throw e;
        pendingPermanent = { hash: hash || await fileHash(file), until: Date.now() + CONFIRM_WINDOW_MS };
        localMessage(
            "O servidor de imagens temporarias (apagadas em 24h) nao respondeu.\n" +
            "Para enviar esta imagem como PERMANENTE (ela NAO sera apagada), " +
            "cole a mesma imagem de novo nos proximos 30 segundos.");
        return null;
    }
}

// Varias imagens de uma vez: no maximo 3 (o proxy aceita 3 envios por minuto por pessoa)
const MAX_FILES = 3;
let busy = false;

function imageFiles(list) {
    return Array.from(list || []).filter(f => f && typeof f.type === "string" && f.type.startsWith("image/"));
}

/** Envia as imagens em sequencia e poe ".embed <link>" de cada uma na caixa de texto. */
function startUpload(files, chatInput) {
    if (!files.length || !chatInput) return;
    // visitante sem nome: a caixa do CyTube fica desligada e o envio liberaria ela
    if (chatInput.disabled && !busy) {
        localMessage("Escolha um nome (ou entre na sua conta) para mandar imagens.");
        return;
    }
    if (busy) {
        localMessage("Espere o envio atual terminar.");
        return;
    }
    if (!isConfigured()) {
        localMessage("O envio de imagens ainda nao esta configurado neste canal.");
        return;
    }
    if (files.length > MAX_FILES) {
        localMessage(`No maximo ${MAX_FILES} imagens por vez; enviando as ${MAX_FILES} primeiras.`);
        files = files.slice(0, MAX_FILES);
    }

    const originalText = chatInput.value;
    const urls = [];
    let permanent = false, expires = null;

    // Feedback visual: a caixa mostra a etapa atual
    busy = true;
    chatInput.disabled = true;
    chatInput.style.cursor = "wait";
    chatInput.classList.add("tch-uploading");

    const run = async () => {
        for (let i = 0; i < files.length; i++) {
            const label = files.length > 1 ? ` ${i + 1}/${files.length}` : "";
            const result = await handleImage(files[i], chatInput, stage => { chatInput.value = `[${stage}${label}...]`; });
            if (!result) break; // servidor temporario fora: espera a confirmacao (uma imagem por vez)
            urls.push(result.url);
            if (result.expires) expires = result.expires; else permanent = true;
        }
    };

    const finish = () => {
        const prefix = originalText ? originalText + " " : "";
        chatInput.value = urls.length ? prefix + urls.map(u => `.embed ${u}`).join(" ") : originalText;
    };

    run()
        .then(() => {
            finish();
            if (!urls.length) return;
            const what = urls.length > 1 ? `${urls.length} imagens enviadas.` : "Imagem enviada.";
            const when = permanent ? " Envio PERMANENTE (nao sera apagado)." : (expires ? ` ${urls.length > 1 ? "Elas serao apagadas" : "Ela sera apagada"} em ${expires}.` : "");
            localMessage(`${what}${when}\nDica: troque .embed por .embed! para mandar borrada (spoiler/NSFW).`);
        })
        .catch(err => {
            finish(); // as que ja foram enviadas continuam na caixa
            // Mensagem local em vez de alert(), que travava a pagina
            localMessage(`Falha no upload da imagem: ${err.message}`);
        })
        .finally(() => {
            busy = false;
            chatInput.disabled = false;
            chatInput.style.cursor = "text";
            chatInput.classList.remove("tch-uploading");
            chatInput.focus();
        });
}

function handlePaste(e) {
    const items = (e.clipboardData || (e.originalEvent && e.originalEvent.clipboardData) || {}).items || [];
    const files = [];
    for (const item of items) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
            const f = item.getAsFile();
            if (f) files.push(f);
        }
    }
    if (!files.length) return; // texto normal: deixa colar
    e.preventDefault();
    startUpload(files, e.target);
}

// ---------- arrastar e soltar ----------

function dropZone(target) {
    return target && target.closest ? target.closest("#chatwrap") : null;
}

function hasFiles(ev) {
    const types = ev.dataTransfer && ev.dataTransfer.types;
    return !!types && Array.from(types).includes("Files");
}

function setDropHighlight(on) {
    const wrap = document.getElementById("chatwrap");
    if (wrap) wrap.classList.toggle("tch-drop", on);
}

function initDragDrop() {
    const style = document.createElement("style");
    style.textContent = "#chatwrap.tch-drop { outline: 2px dashed #8aaeb8; outline-offset: -2px; }" +
        " #chatline.tch-uploading { font-style: italic; color: #aaa; }";
    document.head.appendChild(style);

    document.addEventListener("dragover", ev => {
        if (!hasFiles(ev) || !dropZone(ev.target)) return;
        ev.preventDefault();
        ev.dataTransfer.dropEffect = "copy";
        setDropHighlight(true);
    });
    document.addEventListener("dragleave", ev => {
        if (!ev.relatedTarget || !dropZone(ev.relatedTarget)) setDropHighlight(false);
    });
    document.addEventListener("drop", ev => {
        if (!hasFiles(ev) || !dropZone(ev.target)) return;
        ev.preventDefault();
        setDropHighlight(false);
        const files = imageFiles(ev.dataTransfer.files);
        if (!files.length) {
            localMessage("So imagens podem ser enviadas por aqui (PNG, JPG, GIF ou WebP).");
            return;
        }
        startUpload(files, document.getElementById("chatline"));
    });
}

function init() {
    console.log("[ImageUploader] Inicializando...");
    // Um listener no documento: funciona mesmo que a caixa de texto seja trocada
    document.addEventListener("paste", (e) => {
        if (e.target && e.target.id === "chatline") handlePaste(e);
    });
    initDragDrop();
}

export default { init };
