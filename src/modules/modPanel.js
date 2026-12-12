// src/modules/modPanel.js
//
// Painel de moderacao (botao com bandeira ao lado da engrenagem, so para moderadores):
// - imagens recentes do chat, com "ocultar" / "mostrar" e "ver" (rola ate a mensagem)
// - historico das acoes de moderacao vistas nesta sessao, com "desfazer"
//
// SEGURANCA: o painel so aparece para quem tem rank de moderador (CLIENT.rank >= 2),
// mas isso e so comodidade. O que vale e que cada pessoa, no proprio navegador,
// so obedece ".ocultar"/".mostrar" de quem e moderador na lista de usuarios
// (chatEmbeds.js). Quem abrir o painel "na marra" sem ser moderador manda so
// um texto comum que ninguem obedece.
import { injectStyle, placeNear, localClock } from "./chatCore.js";
import { MOD_RANK, getRecentEmbeds, getModLog, onEmbedsChange, isHidden, sendModAction, sendHideUserImages } from "./chatEmbeds.js";

const styles = `
#tch-mod-btn { margin-left: 4px; }
#tch-modpanel {
    position: fixed; z-index: 10050; width: 360px; max-width: calc(100vw - 16px); max-height: min(520px, calc(100vh - 16px));
    overflow-y: auto; padding: 10px 12px; border-radius: 6px; font-size: 13px;
    background: var(--tch-panel-2, #1e1415); color: var(--tch-text, #ddd);
    border: 1px solid var(--tch-border, #582d3d); box-shadow: 0 4px 18px rgba(0,0,0,0.5);
}
#tch-modpanel h4 { margin: 0; font-size: 15px; font-weight: bold; color: var(--tch-accent, inherit); }
#tch-modpanel .tch-mod-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; }
#tch-modpanel .tch-mod-close { background: none; border: none; color: inherit; font-size: 18px; line-height: 1; cursor: pointer; padding: 0 4px; }
#tch-modpanel .tch-mod-close:hover { color: var(--tch-accent-hover, #fff); }
#tch-modpanel h5 {
    margin: 10px 0 4px; padding-top: 6px; border-top: 1px solid var(--tch-border, #582d3d);
    font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--tch-text-2, #999);
}
#tch-modpanel .tch-mod-note, #tch-modpanel .tch-mod-empty { font-size: 11px; color: var(--tch-text-2, #999); margin: 2px 0; }
#tch-modpanel ul { list-style: none; margin: 0; padding: 0; }
#tch-modpanel li { display: flex; align-items: center; gap: 6px; padding: 3px 0; border-bottom: 1px dashed color-mix(in srgb, var(--tch-border, #582d3d) 60%, transparent); }
#tch-modpanel li .tch-mod-time { flex: 0 0 auto; color: var(--tch-text-2, #999); font-variant-numeric: tabular-nums; }
#tch-modpanel li .tch-mod-what { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#tch-modpanel li .tch-mod-user { font-weight: bold; color: var(--tch-name, inherit); }
#tch-modpanel li.tch-mod-hidden .tch-mod-what { text-decoration: line-through; opacity: 0.7; }
#tch-modpanel li button {
    flex: 0 0 auto; background: var(--tch-panel, #241c1e); color: var(--tch-text, #ddd); border: 1px solid var(--tch-border, #582d3d);
    border-radius: 3px; padding: 1px 6px; font-size: 11px; cursor: pointer;
}
#tch-modpanel li button:hover { background: var(--tch-panel-3, #2b1d1f); border-color: var(--tch-control, var(--tch-accent, #999)); }
#tch-modpanel li button.confirm { background: #a33; border-color: #f66; color: #fff; }
.tch-mod-flash { animation: tch-mod-flash 1.6s ease-out; }
@keyframes tch-mod-flash { 0%, 40% { background-color: var(--tch-highlight, rgba(255, 255, 0, 0.3)); } 100% { background-color: transparent; } }
`;

export function isMod() {
    return !!(window.CLIENT && window.CLIENT.rank >= MOD_RANK);
}

function el(tag, props = {}, children = []) {
    const e = Object.assign(document.createElement(tag), props);
    children.forEach(c => e.appendChild(typeof c === "string" ? document.createTextNode(c) : c));
    return e;
}

function host(url) {
    try { return new URL(url).hostname.replace(/^www\./, ""); } catch (e) { return "?"; }
}

/** Botao que pede um segundo clique em 4s (para acoes que todos veem). */
function confirmButton(text, onConfirm) {
    const btn = el("button", { type: "button", textContent: text });
    let armed = null;
    btn.addEventListener("click", () => {
        if (!armed) {
            btn.classList.add("confirm");
            btn.textContent = "confirmar?";
            armed = setTimeout(() => { armed = null; btn.classList.remove("confirm"); btn.textContent = text; }, 4000);
            return;
        }
        clearTimeout(armed);
        armed = null;
        onConfirm();
    });
    return btn;
}

function showMessage(msgId) {
    const line = document.querySelector(`#messagebuffer [data-msg-id="${msgId}"]`);
    if (!line) return false;
    line.scrollIntoView({ block: "center", behavior: "smooth" });
    line.classList.remove("tch-mod-flash");
    void line.offsetWidth; // reinicia a animacao
    line.classList.add("tch-mod-flash");
    return true;
}

function renderBody(panel) {
    const body = panel.querySelector(".tch-mod-body");
    body.replaceChildren();

    body.appendChild(el("h5", { textContent: "Imagens recentes" }));
    const recent = getRecentEmbeds();
    if (!recent.length) body.appendChild(el("p", { className: "tch-mod-empty", textContent: "Nenhuma imagem desde que voce entrou." }));
    const list = el("ul");
    for (const e of recent) {
        const hidden = isHidden(e.msgId);
        const li = el("li", { className: hidden ? "tch-mod-hidden" : "" }, [
            el("span", { className: "tch-mod-time", textContent: localClock(e.time) }),
            el("span", { className: "tch-mod-what", title: e.url }, [
                el("span", { className: "tch-mod-user", textContent: e.user || "?" }),
                " " + host(e.url) + (e.blurred ? " (spoiler)" : "")
            ])
        ]);
        const see = el("button", { type: "button", textContent: "ver", title: "Rolar o chat ate a mensagem" });
        see.addEventListener("click", () => { if (!showMessage(e.msgId)) see.textContent = "saiu do chat"; });
        li.appendChild(see);
        li.appendChild(hidden
            ? el("button", { type: "button", textContent: "mostrar", title: "Mostrar de novo para todos", onclick: () => sendModAction("mostrar", e.msgId) })
            : confirmButton("ocultar", () => sendModAction("ocultar", e.msgId)));
        list.appendChild(li);
    }
    body.appendChild(list);

    body.appendChild(el("h5", { textContent: "Historico de moderacao (nesta sessao)" }));
    const log = getModLog();
    if (!log.length) body.appendChild(el("p", { className: "tch-mod-empty", textContent: "Nenhuma acao ainda." }));
    const logList = el("ul");
    for (const a of log) {
        const li = el("li", {}, [
            el("span", { className: "tch-mod-time", textContent: localClock(a.time) }),
            el("span", { className: "tch-mod-what" }, [
                el("span", { className: "tch-mod-user", textContent: a.by }),
                a.action === "ocultar-imagens" ? ` ocultou ${a.count} imagem(ns) de ${a.target}`
                    : (a.action === "ocultar" ? " ocultou " : " mostrou ") + "#" + a.msgId
            ])
        ]);
        // "desfazer" so na acao que ainda vale (a ultima daquele id)
        const latest = log.find(x => x.msgId === a.msgId) === a;
        if (latest && a.action === "ocultar" && isHidden(a.msgId)) {
            li.appendChild(el("button", { type: "button", textContent: "desfazer", title: "Mostrar de novo para todos",
                onclick: () => sendModAction("mostrar", a.msgId) }));
        }
        logList.appendChild(li);
    }
    body.appendChild(logList);
}

function buildPanel() {
    const panel = el("div", { id: "tch-modpanel", className: "tch-ui" });
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Moderacao");
    const close = el("button", { type: "button", className: "tch-mod-close", textContent: "✕", title: "Fechar (Esc)" });
    close.addEventListener("click", closePanel);
    panel.append(
        el("div", { className: "tch-mod-head" }, [el("h4", { textContent: "Moderacao" }), close]),
        el("p", { className: "tch-mod-note", textContent: "So os moderadores veem este painel. As acoes valem para todos com o script do canal." }),
        el("div", { className: "tch-mod-body" })
    );
    renderBody(panel);
    return panel;
}

function onOutside(ev) {
    const panel = document.getElementById("tch-modpanel");
    const btn = document.getElementById("tch-mod-btn");
    if (panel && !panel.contains(ev.target) && !(btn && btn.contains(ev.target))) closePanel();
}
function onKey(ev) { if (ev.key === "Escape") closePanel(); }

export function openPanel() {
    if (!isMod() || document.getElementById("tch-modpanel")) return;
    const btn = document.getElementById("tch-mod-btn");
    const panel = buildPanel();
    document.body.appendChild(panel);
    if (btn) { placeNear(panel, btn); btn.setAttribute("aria-expanded", "true"); }
    document.addEventListener("mousedown", onOutside, true);
    document.addEventListener("keydown", onKey);
}

export function closePanel() {
    const panel = document.getElementById("tch-modpanel");
    if (panel) panel.remove();
    const btn = document.getElementById("tch-mod-btn");
    if (btn) btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("mousedown", onOutside, true);
    document.removeEventListener("keydown", onKey);
}

/** Mostra ou tira o botao conforme o rank atual (muda ao logar ou ser promovido). */
export function syncButton() {
    const existing = document.getElementById("tch-mod-btn");
    if (!isMod()) {
        if (existing) existing.remove();
        closePanel();
        return;
    }
    if (existing) return;
    const after = document.getElementById("tch-settings-btn") || document.getElementById("emotelistbtn");
    const parent = after ? after.parentNode : document.getElementById("leftcontrols");
    if (!parent) return;
    const btn = el("button", { type: "button", id: "tch-mod-btn", className: "btn btn-sm btn-default", title: "Moderacao" });
    btn.setAttribute("aria-label", "Moderacao");
    btn.setAttribute("aria-expanded", "false");
    btn.appendChild(el("span", { className: "glyphicon glyphicon-flag" }));
    btn.addEventListener("click", () => (document.getElementById("tch-modpanel") ? closePanel() : openPanel()));
    parent.insertBefore(btn, after ? after.nextSibling : null);
}

// ---------- menu da lista de usuarios (clicar no nome) ----------

/** Acrescenta "Ocultar imagens" no menu que o CyTube abre ao clicar no nome (so moderadores). */
export function addUserMenuItem(entry) {
    if (!isMod() || !entry || !entry.find) return;
    const name = entry.data("name");
    if (!name || name === (window.CLIENT && window.CLIENT.name)) return;
    const group = entry.find(".user-dropdown .btn-group-vertical");
    if (!group.length || group.find(".tch-hide-imgs").length) return;
    const btn = el("button", { type: "button", className: "btn btn-xs btn-default tch-hide-imgs", textContent: "Ocultar imagens" });
    btn.title = "Esconde, para todos, as imagens desta pessoa que estao no chat";
    let armed = null;
    btn.addEventListener("click", ev => {
        ev.stopPropagation();
        if (!armed) {
            btn.textContent = "confirmar?";
            armed = setTimeout(() => { armed = null; btn.textContent = "Ocultar imagens"; }, 4000);
            return;
        }
        clearTimeout(armed); armed = null;
        btn.textContent = "Ocultar imagens";
        sendHideUserImages(name);
        entry.find(".user-dropdown").hide();
    });
    group[0].appendChild(btn);
}

function hookUserMenu() {
    const orig = window.addUserDropdown;
    if (typeof orig !== "function" || orig.__tch) return;
    const wrapped = function (entry) {
        const r = orig.apply(this, arguments);
        try { addUserMenuItem(entry); } catch (e) { console.error("[ModPanel]", e); }
        return r;
    };
    wrapped.__tch = true;
    window.addUserDropdown = wrapped;
    // quem ja esta na lista
    if (window.jQuery) window.jQuery("#userlist .userlist_item").each(function () { addUserMenuItem(window.jQuery(this)); });
}

function init() {
    injectStyle("tch-modpanel-css", styles);
    hookUserMenu();
    syncButton();
    // CyTube manda "rank" ao logar/promover; o handler dele atualiza CLIENT.rank antes ou depois do nosso
    const socket = window.socket;
    if (socket && typeof socket.on === "function") socket.on("rank", () => setTimeout(() => {
        syncButton();
        // menus ja montados ganham (ou perdem) o botao
        if (window.jQuery && typeof window.addUserDropdown === "function") window.jQuery("#userlist .userlist_item").each(function () { window.addUserDropdown(window.jQuery(this)); });
    }, 0));
    onEmbedsChange(() => {
        const panel = document.getElementById("tch-modpanel");
        if (panel) renderBody(panel);
    });
    console.log("[ModPanel] Painel de moderacao pronto (visivel so para moderadores).");
}

export default { init };
