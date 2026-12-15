// src/modules/settings.js
//
// Menu de configuracoes (botao de engrenagem ao lado de "Emote List").
// Cada pessoa escolhe, so para si:
// - tema (do tchan.lol, 1500chan e lainchan; as cores ficam em css/tchannel.css) e fonte
// - foto de perfil ao lado das mensagens, horario, contador/aviso de respostas,
//   modo de imagens (o mesmo do comando .imagens)
// - largura, altura e tamanho da letra do chat, e de que lado ele fica
// Tudo fica no localStorage do navegador (settingsStore.js).
import { THEMES, FONTS, LIMITS, getSettings, updateSettings, resetSettings, onSettingsChange } from "./settingsStore.js";
import { getImageMode, setImageMode } from "./chatEmbeds.js";
import { getCustomCss, setCustomCss, applyCustomCss, CHIKA_TEMPLATE, MAX_CSS } from "./customCss.js";
import { askNotifyPermission } from "./alerts.js";
import { safeProfileImage, setUserlistAvatars } from "./profileImages.js";
import { watchChatLines, injectStyle, isServerWhisper, keepChatAtBottom, placeNear } from "./chatCore.js";

const styles = `
#tch-settings-btn { margin-left: 4px; }
#tch-settings {
    position: fixed; z-index: 10050; width: 320px; max-width: calc(100vw - 16px); max-height: calc(100vh - 16px);
    overflow-y: auto; padding: 10px 12px; border-radius: 6px; font-size: 13px;
    background: var(--tch-panel-2, #1e1415); color: var(--tch-text, #ddd);
    border: 1px solid var(--tch-border, #582d3d); box-shadow: 0 4px 18px rgba(0,0,0,0.5);
}
#tch-settings h4 { margin: 0; font-size: 15px; font-weight: bold; color: var(--tch-accent, inherit); }
#tch-settings .tch-set-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
#tch-settings .tch-set-close { background: none; border: none; color: inherit; font-size: 18px; line-height: 1; cursor: pointer; padding: 0 4px; }
#tch-settings fieldset { min-width: 0; border: none; border-top: 1px solid var(--tch-border, #582d3d); margin: 8px 0 0; padding: 6px 0 0; }
#tch-settings legend {
    border: none; margin: 0 0 4px; width: auto; font-size: 11px; text-transform: uppercase;
    letter-spacing: 0.05em; color: var(--tch-text-2, #999);
}
#tch-settings label { display: flex; align-items: center; gap: 6px; font-weight: normal; margin: 3px 0; cursor: pointer; }
#tch-settings .tch-set-row { display: flex; align-items: center; gap: 6px; margin: 4px 0; }
#tch-settings .tch-set-row > span:first-child { flex: 0 0 104px; }
#tch-settings select { flex: 1; min-width: 0; height: 26px; padding: 2px 4px; border-radius: 3px;
    background: var(--tch-panel, #241c1e); color: var(--tch-text, #ddd); border: 1px solid var(--tch-border, #582d3d); }
#tch-settings input[type=checkbox] { accent-color: var(--tch-control, var(--tch-accent, palevioletred)); }
/* Sliders desenhados aqui (o padrao do navegador tem trilho cinza-escuro, feio nos temas claros) */
#tch-settings input[type=range] {
    flex: 1 1 0; width: 0; min-width: 0; height: 16px; margin: 0; padding: 0; cursor: pointer;
    -webkit-appearance: none; appearance: none; background: transparent;
}
#tch-settings input[type=range]::-webkit-slider-runnable-track {
    height: 4px; border-radius: 2px; background: color-mix(in srgb, var(--tch-text, #ddd) 25%, transparent);
}
#tch-settings input[type=range]::-moz-range-track {
    height: 4px; border-radius: 2px; background: color-mix(in srgb, var(--tch-text, #ddd) 25%, transparent);
}
#tch-settings input[type=range]::-moz-range-progress { height: 4px; border-radius: 2px; background: var(--tch-control, palevioletred); }
#tch-settings input[type=range]::-webkit-slider-thumb {
    -webkit-appearance: none; appearance: none; width: 14px; height: 14px; margin-top: -5px; border-radius: 50%;
    background: var(--tch-control, palevioletred); border: 2px solid var(--tch-panel-2, #1e1415);
    box-shadow: 0 0 0 1px var(--tch-control, palevioletred);
}
#tch-settings input[type=range]::-moz-range-thumb {
    width: 10px; height: 10px; border-radius: 50%;
    background: var(--tch-control, palevioletred); border: 2px solid var(--tch-panel-2, #1e1415);
    box-shadow: 0 0 0 1px var(--tch-control, palevioletred);
}
#tch-settings input[type=range]:hover::-webkit-slider-thumb,
#tch-settings input[type=range]:focus-visible::-webkit-slider-thumb { transform: scale(1.15); }
#tch-settings input[type=range]:focus { outline: none; }
#tch-settings input[type=range]:focus-visible { outline: 1px dotted var(--tch-control, palevioletred); outline-offset: 2px; }
#tch-settings .tch-set-val { flex: 0 0 52px; text-align: right; font-variant-numeric: tabular-nums; color: var(--tch-text-2, #999); }
#tch-settings .tch-set-auto, #tch-settings .tch-set-reset {
    background: var(--tch-panel, #241c1e); color: var(--tch-text, #ddd); border: 1px solid var(--tch-border, #582d3d);
    border-radius: 3px; padding: 1px 6px; font-size: 11px; cursor: pointer;
}
#tch-settings .tch-set-auto:not(:disabled):hover,
#tch-settings .tch-set-reset:hover { background: var(--tch-panel-3, #2b1d1f); border-color: var(--tch-control, var(--tch-accent, #999)); }
#tch-settings .tch-set-close:hover { color: var(--tch-accent-hover, #fff); }
#tch-settings .tch-set-auto:disabled { opacity: 0.4; cursor: default; }
#tch-settings .tch-set-note { font-size: 11px; color: var(--tch-text-2, #999); margin: 2px 0 0; }
#tch-settings .tch-set-foot { margin-top: 10px; text-align: right; }
#tch-settings .tch-css-area {
    display: block; width: 100%; box-sizing: border-box; min-height: 90px; resize: vertical; padding: 4px 6px; border-radius: 3px;
    font: 11px/1.35 "Lucida Console", Monaco, Consolas, monospace; tab-size: 4;
    background: var(--tch-panel, #241c1e); color: var(--tch-text, #ddd); border: 1px solid var(--tch-border, #582d3d);
}
#tch-settings .tch-css-area:focus { outline: none; border-color: var(--tch-control, var(--tch-accent, #999)); }
#tch-settings .tch-css-actions { display: flex; gap: 4px; margin-top: 4px; }
#tch-settings .tch-css-status:empty { display: none; }
#tch-settings .tch-set-row-top { align-items: flex-start; }
#tch-settings .tch-set-row-top > span:first-child { padding-top: 4px; }
#tch-settings .tch-theme-pick { flex: 1; min-width: 0; }
#tch-settings .tch-theme-btn {
    width: 100%; height: 26px; padding: 2px 22px 2px 6px; border-radius: 3px; text-align: left; cursor: pointer; position: relative;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    background: var(--tch-panel, #241c1e); color: var(--tch-text, #ddd); border: 1px solid var(--tch-border, #582d3d);
}
#tch-settings .tch-theme-btn::after { content: "▾"; position: absolute; right: 6px; top: 3px; color: var(--tch-text-2, #999); }
#tch-settings .tch-theme-btn:hover { border-color: var(--tch-control, var(--tch-accent, #999)); }
#tch-settings .tch-theme-list {
    list-style: none; margin: 2px 0 0; padding: 2px 0; max-height: 210px; overflow-y: auto; border-radius: 3px;
    background: var(--tch-panel, #241c1e); border: 1px solid var(--tch-control, var(--tch-border, #582d3d));
}
#tch-settings .tch-theme-list:focus { outline: none; }
#tch-settings .tch-theme-list li { padding: 3px 8px; cursor: pointer; color: var(--tch-text, #ddd); }
#tch-settings .tch-theme-list li[aria-selected="true"] { font-weight: bold; }
#tch-settings .tch-theme-list li[aria-selected="true"]::before { content: "✓ "; }
#tch-settings .tch-theme-list li:hover, #tch-settings .tch-theme-list li.active {
    background: var(--tch-panel-3, #2b1d1f); color: var(--tch-text, #fff);
}
`;

const NOTIFY_LABEL = "Contador de nao lidas na aba e aviso de resposta";

// ---------- aplicar as opcoes na pagina ----------

// "tch-lain" e a fonte do tema fauux do lainchan (css/fonts/lain.woff, carregada so se for usada)
const FONT_FAMILIES = {
    lain: '"tch-lain", "Trebuchet MS", sans-serif',
    sans: "Arial, Helvetica, sans-serif",
    serif: "Georgia, \"Times New Roman\", serif",
    trebuchet: '"Trebuchet MS", Tahoma, Verdana, sans-serif',
    mono: '"Lucida Console", Monaco, Consolas, monospace'
};

function applyLayout(s) {
    const root = document.documentElement;
    root.setAttribute("data-tch-theme", s.theme);
    // A fonte escolhida passa por cima da do tema (estilo direto no <html> vence o do tema)
    if (FONT_FAMILIES[s.font]) root.style.setProperty("--tch-font", FONT_FAMILIES[s.font]);
    else root.style.removeProperty("--tch-font");
    root.classList.toggle("tch-no-timestamps", !s.timestamps);
    root.classList.toggle("tch-chat-right", s.chatRight);
    root.classList.toggle("tch-compact", s.compact);

    root.classList.toggle("tch-custom-width", s.chatWidth !== null);
    if (s.chatWidth !== null) root.style.setProperty("--tch-chat-width", s.chatWidth + "%");
    else root.style.removeProperty("--tch-chat-width");

    root.classList.toggle("tch-custom-height", s.chatHeight !== null);
    if (s.chatHeight !== null) root.style.setProperty("--tch-chat-height", s.chatHeight + "px");
    else root.style.removeProperty("--tch-chat-height");

    root.classList.toggle("tch-custom-font", s.fontSize !== null);
    if (s.fontSize !== null) root.style.setProperty("--tch-chat-font", s.fontSize + "px");
    else root.style.removeProperty("--tch-chat-font");
}

// ---- botoes abaixo do chat e do video ----
// O CyTube poe "New Poll", "Emote List" (e a engrenagem) numa linha propria
// (#controlsrow) abaixo da linha do chat+video. Com uma altura de chat escolhida,
// o chat fica mais baixo ou mais alto que o video e os botoes ficavam longe dele.
// Com altura propria, cada coluna leva os seus botoes logo abaixo dela.

let controlsHome = null; // onde os botoes estavam: { row, left, right }

function controlsInColumns(on) {
    const chat = document.getElementById("chatwrap");
    const video = document.getElementById("videowrap");
    const left = document.getElementById("leftcontrols");
    const right = document.getElementById("rightcontrols");
    if (!chat || !video || !left || !right) return;
    const layout = String((window.USEROPTS && window.USEROPTS.layout) || "default");
    if (on && /^hd/.test(layout)) on = false; // o layout "HD" do CyTube reorganiza tudo: nao mexe
    const moved = left.parentNode === chat;
    if (on && !moved) {
        controlsHome = { row: left.parentNode, rightFirst: right.nextElementSibling === left };
        chat.appendChild(left);
        video.appendChild(right);
    } else if (!on && moved && controlsHome && controlsHome.row) {
        if (controlsHome.rightFirst) controlsHome.row.append(right, left);
        else controlsHome.row.append(left, right);
    }
    document.documentElement.classList.toggle("tch-controls-in-cols", on);
}

let lastLayoutKey = "";
function apply(s) {
    applyLayout(s);
    controlsInColumns(s.chatHeight !== null && !document.body.classList.contains("chatOnly"));
    applyAvatars(s.avatars);
    setUserlistAvatars(s.userlistAvatars);

    // Largura/lado mudam a altura do video: o CyTube recalcula a altura do chat
    const key = [s.chatWidth, s.chatHeight, s.chatRight, s.fontSize, s.compact].join("|");
    if (key !== lastLayoutKey) {
        lastLayoutKey = key;
        try { if (typeof window.handleWindowResize === "function") window.handleWindowResize(); } catch (e) { /* opcional */ }
    }
    keepChatAtBottom();
}

/** O tema entra antes de tudo, para nao piscar o tema padrao. */
export function applyEarly() {
    try { applyLayout(getSettings()); } catch (e) { /* sem localStorage: fica o padrao */ }
    try { applyCustomCss(); } catch (e) { console.error("[CustomCss]", e); }
}

// ---------- fotos de perfil nas mensagens ----------

const avatarCache = new Map(); // nome -> link (continua valendo depois que a pessoa sai da sala)
let avatarsOn = false;

function avatarFor(name) {
    try {
        const item = typeof window.findUserlistItem === "function" ? window.findUserlistItem(name) : null;
        if (item) {
            const profile = item.data("profile");
            const url = safeProfileImage(profile && profile.image);
            avatarCache.set(name, url);
            return url;
        }
    } catch (e) { /* sem lista de usuarios */ }
    return avatarCache.get(name) || "";
}

function addAvatar(node) {
    if (!avatarsOn || isServerWhisper(node)) return;
    const strong = node.querySelector(".username");
    if (!strong || strong.parentNode.querySelector(".tch-avatar")) return;
    const name = node.dataset.msgUser || strong.textContent.replace(/:\s*$/, "").trim();
    const url = avatarFor(name);
    if (!url) { node.dataset.tchAvatarWait = name; return; }
    delete node.dataset.tchAvatarWait;

    const img = document.createElement("img");
    img.className = "tch-avatar";
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    img.dataset.avatarOf = name;
    img.src = url; // sempre um link do wsrv.nl montado por nos (profileImages.js)
    img.addEventListener("error", () => img.remove());
    strong.parentNode.insertBefore(img, strong);
}

function allLines() {
    const buffer = document.getElementById("messagebuffer");
    return buffer ? Array.from(buffer.children) : [];
}

function applyAvatars(on) {
    if (on === avatarsOn) return;
    avatarsOn = on;
    if (on) allLines().forEach(n => { if (n.querySelector(".username")) addAvatar(n); });
    else document.querySelectorAll("#messagebuffer .tch-avatar").forEach(img => img.remove());
}

/** Alguem entrou ou trocou de foto: atualiza as mensagens dessa pessoa. */
function refreshAvatarsOf(name) {
    if (!avatarsOn || !name) return;
    avatarCache.delete(name);
    document.querySelectorAll("#messagebuffer .tch-avatar").forEach(img => {
        if (img.dataset.avatarOf === name) img.remove();
    });
    allLines().forEach(n => {
        const strong = n.querySelector(".username");
        if (strong && (n.dataset.msgUser || "") === name) addAvatar(n);
    });
    keepChatAtBottom();
}

function watchProfiles() {
    const socket = window.socket;
    if (!socket || typeof socket.on !== "function") return;
    // Roda depois do handler do CyTube, que guarda a foto (ja trocada pelo proxy)
    const later = name => setTimeout(() => refreshAvatarsOf(name), 0);
    socket.on("addUser", d => d && later(d.name));
    socket.on("setUserProfile", d => d && later(d.name));
}

// ---------- o menu ----------

function el(tag, props = {}, children = []) {
    const e = Object.assign(document.createElement(tag), props);
    children.forEach(c => e.appendChild(typeof c === "string" ? document.createTextNode(c) : c));
    return e;
}

function checkbox(text, checked, onChange) {
    const input = el("input", { type: "checkbox", checked });
    input.addEventListener("change", () => onChange(input.checked));
    return el("label", {}, [input, text]);
}

// ---------- escolha de tema com previa ----------
// Um <select> comum nao avisa quando o mouse passa por cima de uma opcao, entao
// o tema usa uma lista propria: parar o mouse 0,5 s num tema mostra uma previa na
// pagina inteira; clicar escolhe; sair da lista, Esc ou fechar o menu desfaz a previa.

export const PREVIEW_DELAY_MS = 500;
let previewTimer = null;

function previewTheme(id) {
    document.documentElement.setAttribute("data-tch-theme", id);
}
function endPreview() {
    clearTimeout(previewTimer);
    previewTimer = null;
    document.documentElement.setAttribute("data-tch-theme", getSettings().theme);
}

function themePicker(current) {
    const wrap = el("div", { className: "tch-theme-pick" });
    const btn = el("button", { type: "button", className: "tch-theme-btn", textContent: THEMES[current] });
    btn.setAttribute("aria-haspopup", "listbox");
    btn.setAttribute("aria-expanded", "false");
    const list = el("ul", { className: "tch-theme-list", hidden: true, tabIndex: -1 });
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Tema");

    const items = Object.entries(THEMES).map(([id, name]) => {
        const li = el("li", { textContent: name });
        li.dataset.theme = id;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", String(id === current));
        li.addEventListener("mouseenter", () => {
            clearTimeout(previewTimer);
            previewTimer = setTimeout(() => previewTheme(id), PREVIEW_DELAY_MS);
        });
        li.addEventListener("click", () => choose(id));
        list.appendChild(li);
        return li;
    });
    // tirar o mouse da lista volta para o tema salvo
    list.addEventListener("mouseleave", endPreview);

    let active = -1;
    const setActive = i => {
        items.forEach((li, j) => li.classList.toggle("active", j === i));
        active = i;
        if (items[i]) {
            items[i].scrollIntoView({ block: "nearest" });
            clearTimeout(previewTimer);
            previewTimer = setTimeout(() => previewTheme(items[i].dataset.theme), PREVIEW_DELAY_MS);
        }
    };
    const open = () => {
        list.hidden = false;
        btn.setAttribute("aria-expanded", "true");
        setActive(Math.max(0, items.findIndex(li => li.dataset.theme === getSettings().theme)));
        clearTimeout(previewTimer); // abrir nao muda nada ate parar num tema
        list.focus();
    };
    const close = () => {
        list.hidden = true;
        btn.setAttribute("aria-expanded", "false");
        endPreview();
    };
    function choose(id) {
        clearTimeout(previewTimer);
        updateSettings({ theme: id });
        btn.textContent = THEMES[id];
        items.forEach(li => li.setAttribute("aria-selected", String(li.dataset.theme === id)));
        close();
        btn.focus();
    }
    btn.addEventListener("click", () => (list.hidden ? open() : close()));
    list.addEventListener("keydown", ev => {
        if (ev.key === "ArrowDown") { ev.preventDefault(); setActive(Math.min(items.length - 1, active + 1)); }
        else if (ev.key === "ArrowUp") { ev.preventDefault(); setActive(Math.max(0, active - 1)); }
        else if (ev.key === "Home") { ev.preventDefault(); setActive(0); }
        else if (ev.key === "End") { ev.preventDefault(); setActive(items.length - 1); }
        else if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); if (items[active]) choose(items[active].dataset.theme); }
        else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); close(); btn.focus(); }
        else if (ev.key === "Tab") close();
    });
    wrap.append(btn, list);
    return wrap;
}

function select(options, value, onChange) {
    const s = el("select");
    for (const [v, text] of Object.entries(options)) s.appendChild(el("option", { value: v, textContent: text, selected: v === value }));
    s.addEventListener("change", () => onChange(s.value));
    return s;
}

/** Medida atual do CyTube, para o controle comecar de onde a tela esta. */
function currentSize(name) {
    const buffer = document.getElementById("messagebuffer");
    const chat = document.getElementById("chatwrap");
    const main = document.getElementById("main");
    if (name === "chatHeight" && buffer) return buffer.getBoundingClientRect().height;
    if (name === "fontSize" && buffer) return parseFloat(getComputedStyle(buffer).fontSize);
    if (name === "chatWidth" && chat && main && main.clientWidth) return chat.getBoundingClientRect().width / main.clientWidth * 100;
    return LIMITS[name].min;
}

function slider(label, name, value) {
    const lim = LIMITS[name];
    const range = el("input", { type: "range", min: lim.min, max: lim.max, step: lim.step });
    const out = el("span", { className: "tch-set-val" });
    const auto = el("button", { type: "button", className: "tch-set-auto", textContent: "padrao", title: "Voltar ao tamanho padrao do CyTube" });
    const show = v => {
        const shown = v === null ? Math.round(Math.min(lim.max, Math.max(lim.min, currentSize(name)))) : v;
        range.value = shown;
        out.textContent = v === null ? "auto" : v + lim.unit;
        auto.disabled = v === null;
    };
    range.addEventListener("input", () => { updateSettings({ [name]: Number(range.value) }); show(Number(range.value)); });
    auto.addEventListener("click", () => { updateSettings({ [name]: null }); show(null); });
    show(value);
    return el("div", { className: "tch-set-row" }, [el("span", { textContent: label }), range, out, auto]);
}

/** Botao que pede um segundo clique em 4 s antes de agir. */
function confirmBtn(text, onConfirm, needsConfirm = () => true) {
    const b = el("button", { type: "button", className: "tch-set-auto", textContent: text });
    let armed = null;
    b.addEventListener("click", () => {
        if (!armed && needsConfirm()) {
            b.textContent = "confirmar?";
            armed = setTimeout(() => { armed = null; b.textContent = text; }, 4000);
            return;
        }
        clearTimeout(armed);
        armed = null;
        b.textContent = text;
        onConfirm();
    });
    return b;
}

function customCssBox() {
    const area = el("textarea", { className: "tch-css-area", rows: 7, spellcheck: false, value: getCustomCss(), placeholder: "/* seu CSS aqui */" });
    area.setAttribute("aria-label", "CSS proprio");
    area.maxLength = MAX_CSS;
    const status = el("p", { className: "tch-set-note tch-css-status" });
    const say = text => { status.textContent = text; };
    const report = r => {
        if (r.tooBig) return say(`CSS grande demais (maximo ${MAX_CSS} caracteres).`);
        if (r.safeMode) return say("Salvo, mas desligado nesta visita (#tchsafe no link).");
        if (!area.value.trim()) return say("CSS proprio removido.");
        say("Aplicado." + (r.removed ? ` ${r.removed} item(ns) descartado(s) por seguranca (@import, escapes ou links fora de url()).` : ""));
    };
    const apply = el("button", { type: "button", className: "tch-set-auto", textContent: "Aplicar" });
    apply.addEventListener("click", () => report(setCustomCss(area.value)));
    const template = confirmBtn("Modelo Chika", () => { area.value = CHIKA_TEMPLATE; area.focus(); say("Modelo colocado. Mude os valores e clique em Aplicar."); },
        () => area.value.trim() !== "" && area.value !== CHIKA_TEMPLATE);
    template.title = "Coloca as variaveis de cor do tema Chika para voce editar";
    const clear = confirmBtn("Limpar", () => { area.value = ""; report(setCustomCss("")); }, () => area.value.trim() !== "");
    // atalhos do chat (Tab, Enter) nao devem roubar as teclas da caixa
    area.addEventListener("keydown", ev => { if (ev.key !== "Escape") ev.stopPropagation(); });
    return el("fieldset", {}, [
        el("legend", { textContent: "CSS proprio" }),
        area,
        el("div", { className: "tch-css-actions" }, [apply, template, clear]),
        status,
        el("p", { className: "tch-set-note", textContent: "So muda para voce. Imagens de outros sites passam pelo wsrv.nl (protege seu IP); @import nao e aceito. Se algo quebrar, abra o canal com #tchsafe no fim do link." })
    ]);
}

function buildPanel() {
    const s = getSettings();
    const panel = el("div", { id: "tch-settings", className: "tch-ui" });
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Configuracoes");

    const close = el("button", { type: "button", className: "tch-set-close", textContent: "✕", title: "Fechar (Esc)" });
    close.addEventListener("click", closePanel);
    panel.appendChild(el("div", { className: "tch-set-head" }, [el("h4", { textContent: "Configuracoes" }), close]));

    panel.appendChild(el("fieldset", {}, [
        el("legend", { textContent: "Aparencia" }),
        el("div", { className: "tch-set-row tch-set-row-top" }, [el("span", { textContent: "Tema" }), themePicker(s.theme)]),
        el("p", { className: "tch-set-note", textContent: "Pare o mouse num tema por meio segundo para ver uma previa." }),
        el("div", { className: "tch-set-row" }, [el("span", { textContent: "Fonte" }), select(FONTS, s.font, v => updateSettings({ font: v }))])
    ]));

    const imageModes = { show: "Mostrar", click: "Modo SFW (clicar para ver)" };
    panel.appendChild(el("fieldset", {}, [
        el("legend", { textContent: "Chat" }),
        checkbox("Mostrar foto de perfil nas mensagens", s.avatars, v => updateSettings({ avatars: v })),
        checkbox("Mostrar foto de perfil na lista de usuarios", s.userlistAvatars, v => updateSettings({ userlistAvatars: v })),
        checkbox("Mostrar horario das mensagens", s.timestamps, v => updateSettings({ timestamps: v })),
        checkbox(NOTIFY_LABEL, s.notify, v => updateSettings({ notify: v })),
        checkbox("Recolher mensagens muito longas", s.collapseLong, v => updateSettings({ collapseLong: v })),
        checkbox("Miniaturas na fila de videos", s.queueThumbs, v => updateSettings({ queueThumbs: v })),
        el("div", { className: "tch-set-row" }, [el("span", { textContent: "Imagens" }), select(imageModes, getImageMode(), v => setImageMode(v))]),
        el("p", { className: "tch-set-note", textContent: "O Modo SFW esconde na hora as imagens que ja estao no chat." })
    ]));

    const notifyNote = el("p", { className: "tch-set-note" });
    const desktop = checkbox("Notificacoes do sistema quando estou fora da aba", s.desktopNotify, async v => {
        if (!v) { updateSettings({ desktopNotify: false }); notifyNote.textContent = ""; return; }
        const perm = await askNotifyPermission();
        const ok = perm === "granted";
        updateSettings({ desktopNotify: ok });
        desktop.querySelector("input").checked = ok;
        notifyNote.textContent = ok ? "Ligado: mencoes, respostas, enquetes e seu video." :
            perm === "unsupported" ? "Este navegador nao tem notificacoes." : "O navegador bloqueou as notificacoes deste site.";
    });
    panel.appendChild(el("fieldset", {}, [
        el("legend", { textContent: "Avisos" }),
        checkbox("Video mudou enquanto estou fora (aba ou AFK)", s.mediaAlert, v => updateSettings({ mediaAlert: v })),
        checkbox("Enquete aberta / encerrada", s.alertPoll, v => updateSettings({ alertPoll: v })),
        checkbox("Meu video e o proximo / comecou", s.alertMyVideo, v => updateSettings({ alertMyVideo: v })),
        desktop,
        notifyNote
    ]));

    panel.appendChild(el("fieldset", {}, [
        el("legend", { textContent: "Tamanho" }),
        slider("Largura do chat", "chatWidth", s.chatWidth),
        slider("Altura do chat", "chatHeight", s.chatHeight),
        slider("Letra do chat", "fontSize", s.fontSize),
        checkbox("Chat a direita do video", s.chatRight, v => updateSettings({ chatRight: v })),
        checkbox("Modo compacto (menos espaco entre as linhas)", s.compact, v => updateSettings({ compact: v })),
        el("p", { className: "tch-set-note", textContent: "Largura e lado so valem com o chat ao lado do video (telas largas)." })
    ]));

    panel.appendChild(customCssBox());

    const reset = el("button", { type: "button", className: "tch-set-reset", textContent: "Restaurar padrao" });
    reset.addEventListener("click", () => {
        resetSettings();
        setImageMode("show");
        const open = document.getElementById("tch-settings");
        if (open) { closePanel(); openPanel(); }
    });
    panel.appendChild(el("div", { className: "tch-set-foot" }, [reset]));
    return panel;
}

function onOutside(ev) {
    const panel = document.getElementById("tch-settings");
    const btn = document.getElementById("tch-settings-btn");
    if (panel && !panel.contains(ev.target) && !(btn && btn.contains(ev.target))) closePanel();
}

function onKey(ev) {
    if (ev.key === "Escape") closePanel();
}

export function openPanel() {
    if (document.getElementById("tch-settings")) return;
    const btn = document.getElementById("tch-settings-btn");
    const panel = buildPanel();
    document.body.appendChild(panel);
    if (btn) { placeNear(panel, btn); btn.setAttribute("aria-expanded", "true"); }
    document.addEventListener("mousedown", onOutside, true);
    document.addEventListener("keydown", onKey);
}

export function closePanel() {
    if (previewTimer || document.documentElement.getAttribute("data-tch-theme") !== getSettings().theme) endPreview();
    const panel = document.getElementById("tch-settings");
    if (panel) panel.remove();
    const btn = document.getElementById("tch-settings-btn");
    if (btn) btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("mousedown", onOutside, true);
    document.removeEventListener("keydown", onKey);
}

function addButton() {
    if (document.getElementById("tch-settings-btn")) return;
    const emotes = document.getElementById("emotelistbtn");
    const parent = emotes ? emotes.parentNode : document.getElementById("leftcontrols");
    if (!parent) return;
    const btn = el("button", { type: "button", id: "tch-settings-btn", className: "btn btn-sm btn-default", title: "Configuracoes" });
    btn.setAttribute("aria-label", "Configuracoes");
    btn.setAttribute("aria-expanded", "false");
    btn.appendChild(el("span", { className: "glyphicon glyphicon-cog" }));
    btn.addEventListener("click", () => (document.getElementById("tch-settings") ? closePanel() : openPanel()));
    parent.insertBefore(btn, emotes ? emotes.nextSibling : null);
}

function init() {
    injectStyle("tch-settings-css", styles);
    addButton();
    watchChatLines(addAvatar);
    // chatPlus.js devolve o nome a linhas que ficaram sem ele: elas tambem ganham a foto
    document.addEventListener("tch-name-filled", ev => { if (ev.detail) addAvatar(ev.detail); });
    watchProfiles();
    onSettingsChange(apply);
    apply(getSettings());
    console.log("[Settings] Menu de configuracoes pronto.");
}

export default { init };
