// src/modules/settingsStore.js
//
// Preferencias de cada pessoa (menu de configuracoes), guardadas so no
// navegador dela (localStorage). Nada disso vai para o servidor.
// O modo de imagens continua na chave propria "tch-image-mode" (chatEmbeds.js).

const KEY = "tch-settings";

// Quem tinha um tema que saiu (Yotsuba, Photon) volta para o padrao (clean()).
export const THEMES = {
    chika: "Chika (padrao)",
    "yotsuba-b": "Yotsuba B",
    tomorrow: "Tomorrow",
    cafe: "Cafe",
    vhs: "VHS",
    "vhs-glitchless": "VHS (Glitchless)",
    "73chan": "73chan",
    "55ch": "55ch",
    brchan: "BRchan",
    "27chan": "27chan",
    magalichan: "Magalichan",
    "realchan-escuro": "Realchan Escuro",
    poison: "Poison",
    "mono-cyber": "Mono E. Lain Cyber",
    greendark: "Greendark"
};

// Fonte da pagina. "theme" = a do tema. Os valores (font-family) ficam em settings.js.
export const FONTS = {
    theme: "Do tema",
    lain: "Lain (fauux)",
    sans: "Arial",
    serif: "Serifada (Georgia)",
    trebuchet: "Trebuchet",
    mono: "Monoespacada"
};

// null = deixa o CyTube decidir (tamanho padrao)
export const LIMITS = {
    chatWidth: { min: 25, max: 75, step: 1, unit: "%" },
    chatHeight: { min: 150, max: 900, step: 10, unit: "px" },
    fontSize: { min: 10, max: 22, step: 1, unit: "px" }
};

export const DEFAULTS = Object.freeze({
    theme: "chika",
    font: "theme",
    avatars: false,
    userlistAvatars: true, // foto (ou inicial) ao lado dos nomes na lista de usuarios
    timestamps: true,
    notify: true,       // contador no titulo da aba e aviso de resposta
    mediaAlert: true,   // video novo enquanto voce esta fora: "▶" na aba e linha no chat
    compact: false,     // chat mais compacto
    queueThumbs: true,  // miniaturas na fila de videos (via wsrv.nl)
    desktopNotify: false, // notificacoes do sistema (precisa da permissao do navegador)
    alertPoll: true,    // avisos: enquete aberta/encerrada
    alertNextVideo: false, // avisos: seu video e o proximo (era "alertMyVideo", ligado; nome novo para valer desligado para todos)
    collapseLong: true, // mensagens longas ficam recolhidas
    videoSubs: true,    // legendas de dentro dos MKV do Drive (o botao CC do player tambem muda isto)
    chatRight: false,
    chatWidth: null,
    chatHeight: null,
    fontSize: null
});

const listeners = [];
let cache = null;

function clean(raw) {
    const s = Object.assign({}, DEFAULTS);
    if (!raw || typeof raw !== "object") return s;
    if (Object.prototype.hasOwnProperty.call(THEMES, raw.theme)) s.theme = raw.theme;
    if (Object.prototype.hasOwnProperty.call(FONTS, raw.font)) s.font = raw.font;
    for (const k of ["avatars", "userlistAvatars", "timestamps", "notify", "mediaAlert", "compact", "chatRight", "queueThumbs", "desktopNotify", "alertPoll", "alertNextVideo", "collapseLong", "videoSubs"]) {
        if (typeof raw[k] === "boolean") s[k] = raw[k];
    }
    for (const [k, lim] of Object.entries(LIMITS)) {
        const v = Number(raw[k]);
        if (raw[k] !== null && raw[k] !== undefined && isFinite(v)) {
            s[k] = Math.min(lim.max, Math.max(lim.min, Math.round(v)));
        }
    }
    return s;
}

export function getSettings() {
    if (cache) return Object.assign({}, cache);
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(KEY) || "null"); } catch (e) { raw = null; }
    cache = clean(raw);
    return Object.assign({}, cache);
}

export function getSetting(name) {
    return getSettings()[name];
}

/** Muda uma ou mais opcoes; valores invalidos sao ignorados. */
export function updateSettings(patch) {
    const next = clean(Object.assign(getSettings(), patch));
    cache = next;
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch (e) { /* modo privado: vale so ate recarregar */ }
    listeners.forEach(fn => { try { fn(Object.assign({}, next)); } catch (e) { console.error("[Settings]", e); } });
    return Object.assign({}, next);
}

export function resetSettings() {
    try { localStorage.removeItem(KEY); } catch (e) { /* nada */ }
    cache = null;
    return updateSettings({});
}

export function onSettingsChange(fn) {
    listeners.push(fn);
}

/** So para os testes: esquece o que foi lido. */
export function _reloadForTests() {
    cache = null;
}
