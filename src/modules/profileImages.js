// src/modules/profileImages.js
//
// O CyTube mostra a foto de perfil de cada usuario ao passar o mouse no nome
// dele na lista de usuarios, carregando a imagem DIRETO do link que o usuario
// escolheu. Qualquer um pode por um link do proprio servidor e coletar o IP de
// todo mundo que passar o mouse no nome dele.
//
// Este modulo troca o link da foto pelo link do proxy wsrv.nl ANTES de o CyTube
// criar a imagem. Toda atualizacao da lista (entrada, mudanca de perfil, AFK,
// lider...) passa pela funcao global formatUserlistItem, entao basta envolve-la.
// Trocar o src depois que a <img> aparece seria tarde: o navegador ja comecou
// a baixar o link original.
import { proxiedImageUrl } from "./imageProxy.js";

const PROFILE_SIZE = { w: 200, h: 200 };

// Links que nos mesmos geramos (para nao embrulhar duas vezes).
// Um link wsrv.nl vindo do usuario NAO entra aqui e e embrulhado de novo.
const generated = new Set();

/** Link seguro (wsrv.nl, montado por nos) para a foto; "" se nao ha foto valida. */
export function safeProfileImage(src) {
    return safeImage(src);
}

function safeImage(src) {
    if (!src) return "";
    if (generated.has(src)) return src;
    const proxied = proxiedImageUrl(src, PROFILE_SIZE);
    if (!proxied) return ""; // nao e http(s): sem foto
    generated.add(proxied);
    return proxied;
}

function sanitizeProfile(div) {
    const profile = div.data("profile");
    if (!profile || !profile.image) return;

    const safe = safeImage(profile.image);
    if (safe !== profile.image) {
        div.data("profile", Object.assign({}, profile, { image: safe }));
    }
}

/** Em caso de erro, melhor ficar sem foto do que mostrar o link original. */
function removeProfileImage(div) {
    try {
        const profile = div.data("profile");
        if (profile && profile.image) div.data("profile", Object.assign({}, profile, { image: "" }));
    } catch (e) { /* nada a fazer */ }
}

function init() {
    const original = window.formatUserlistItem;
    if (typeof original !== "function") {
        console.warn("[ProfileImages] formatUserlistItem nao encontrado; fotos de perfil NAO estao protegidas.");
        return;
    }
    if (original.__tchannelProfiles) return;

    const wrapped = function (div) {
        const $div = window.jQuery(div);
        try {
            sanitizeProfile($div);
        } catch (e) {
            console.error("[ProfileImages] Erro ao proteger foto de perfil:", e);
            removeProfileImage($div);
        }
        return original.apply(this, arguments);
    };
    wrapped.__tchannelProfiles = true;
    window.formatUserlistItem = wrapped;

    // Usuarios que ja estavam na lista antes do script carregar
    window.jQuery("#userlist .userlist_item").each(function () {
        wrapped(window.jQuery(this));
    });

    console.log("[ProfileImages] Fotos de perfil passam pelo proxy.");
}

export default { init };
