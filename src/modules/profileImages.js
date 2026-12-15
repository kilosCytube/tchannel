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
import { getSetting } from "./settingsStore.js";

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

// ---------- foto na lista de usuarios ----------
// O formatUserlistItem do CyTube usa os filhos [0] (icones) e [1] (nome) do item,
// entao a foto entra DENTRO do span de icones, que ele limpa e refaz a cada mudanca.

let listAvatars = getSetting("userlistAvatars") !== false;

function decorateItem($div) {
    const icon = $div.children()[0];
    if (!icon) return;
    const old = icon.querySelector(".tch-ul-avatar");
    if (old) old.remove();
    if (!listAvatars) return;
    const profile = $div.data("profile");
    const url = profile && profile.image && generated.has(profile.image) ? profile.image : "";
    const name = String($div.data("name") || "");
    let el;
    if (url) {
        el = document.createElement("img");
        el.alt = "";
        el.loading = "lazy";
        el.decoding = "async";
        el.referrerPolicy = "no-referrer";
        el.src = url; // sempre o link do wsrv.nl montado por nos
        el.addEventListener("error", () => { el.replaceWith(initialBadge(name)); });
    } else {
        el = initialBadge(name);
    }
    el.classList.add("tch-ul-avatar");
    icon.insertBefore(el, icon.firstChild);
}

/** Sem foto: um circulo com a inicial do nome (mantem os nomes alinhados). */
function initialBadge(name) {
    const b = document.createElement("span");
    b.className = "tch-ul-avatar tch-ul-initial";
    b.textContent = (name.match(/[A-Za-z0-9]/) || ["?"])[0].toUpperCase();
    b.setAttribute("aria-hidden", "true");
    return b;
}

/** Liga ou desliga as fotos na lista de usuarios (menu de configuracoes). */
export function setUserlistAvatars(on) {
    on = !!on;
    const shown = !!document.querySelector("#userlist .tch-ul-avatar");
    if (on === listAvatars && on === shown) return;
    listAvatars = on;
    if (!window.jQuery) return;
    window.jQuery("#userlist .userlist_item").each(function () { decorateItem(window.jQuery(this)); });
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
        const result = original.apply(this, arguments);
        try { decorateItem($div); } catch (e) { console.error("[ProfileImages] Erro na foto da lista:", e); }
        return result;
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
