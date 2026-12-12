// src/modules/emotePins.js
//
// Emotes fixados na "Emote List" do CyTube:
// - cada emote ganha uma estrela (★) no canto: clicar fixa ou desafixa
// - abas "Todos" e "★ Fixados" no topo da lista; a busca e a ordem alfabetica
//   do CyTube valem nas duas (os fixados continuam aparecendo em "Todos")
// Os fixados ficam so no navegador de cada pessoa (localStorage), pelo nome do emote.
import { injectStyle } from "./chatCore.js";

const PINS_KEY = "tch-pinned-emotes";
const TAB_KEY = "tch-emote-tab";
const MAX_PINS = 300;

const styles = `
#emotelist .tch-emote-tabs { display: flex; gap: 4px; margin: 0 0 8px; clear: both; }
#emotelist .tch-emote-tabs button {
    padding: 3px 12px; border-radius: 3px; font-size: 12px; cursor: pointer;
    background: var(--tch-panel, #241c1e); color: var(--tch-text, #ddd); border: 1px solid var(--tch-border, #582d3d);
}
#emotelist .tch-emote-tabs button:hover { background: var(--tch-panel-3, #2b1d1f); border-color: var(--tch-control, var(--tch-accent, #999)); }
#emotelist .tch-emote-tabs button[aria-selected="true"] {
    background: var(--tch-header, #3a2228); color: var(--tch-header-text, var(--tch-text, #fff));
    border-color: var(--tch-control, var(--tch-accent, palevioletred));
}
#emotelist .tch-emote-empty { margin: 12px 0; color: var(--tch-text-2, #999); font-size: 12px; text-align: center; }
#emotelist td.emote-preview-container { position: relative; }
#emotelist .tch-emote-pin {
    position: absolute; top: 1px; right: 1px; width: 20px; height: 20px; padding: 0; line-height: 18px;
    font-size: 14px; text-align: center; border-radius: 50%; cursor: pointer; opacity: 0;
    background: rgba(0,0,0,0.55); color: #fff; border: none; transition: opacity 0.1s;
}
#emotelist td.emote-preview-container:hover .tch-emote-pin, #emotelist .tch-emote-pin:focus-visible { opacity: 0.85; }
#emotelist .tch-emote-pin.pinned { opacity: 1; color: #ffd24a; }
@media (hover: none) { #emotelist .tch-emote-pin { opacity: 0.6; } }
`;

// ---------- guardar ----------

let pins = null;

function loadPins() {
    if (pins) return pins;
    let raw = [];
    try { raw = JSON.parse(localStorage.getItem(PINS_KEY) || "[]"); } catch (e) { raw = []; }
    pins = new Set(Array.isArray(raw) ? raw.filter(n => typeof n === "string" && n.length > 0 && n.length <= 100).slice(0, MAX_PINS) : []);
    return pins;
}

function savePins() {
    try { localStorage.setItem(PINS_KEY, JSON.stringify(Array.from(loadPins()))); } catch (e) { /* modo privado */ }
}

export function getPinned() { return Array.from(loadPins()); }
export function isPinned(name) { return loadPins().has(name); }

/** Fixa ou desafixa; devolve se ficou fixado. */
export function togglePin(name) {
    const set = loadPins();
    if (set.has(name)) set.delete(name);
    else if (set.size < MAX_PINS) set.add(name);
    savePins();
    return set.has(name);
}

let tab = "all";
function loadTab() {
    try { tab = localStorage.getItem(TAB_KEY) === "pinned" ? "pinned" : "all"; } catch (e) { tab = "all"; }
}

// ---------- lista ----------

function el(tag, props = {}) { return Object.assign(document.createElement(tag), props); }

function pinnedCount(list) {
    const names = new Set(((window.CHANNEL && window.CHANNEL.emotes) || []).map(e => e.name));
    return Array.from(loadPins()).filter(n => names.has(n)).length;
}

function updateTabs(list) {
    const box = list.elem && list.elem[0] && list.elem[0].querySelector(".tch-emote-tabs");
    if (!box) return;
    const [all, pinned] = box.querySelectorAll("button");
    all.setAttribute("aria-selected", String(tab === "all"));
    pinned.setAttribute("aria-selected", String(tab === "pinned"));
    pinned.textContent = `★ Fixados (${pinnedCount(list)})`;
}

function setTab(list, next) {
    tab = next;
    try { localStorage.setItem(TAB_KEY, next); } catch (e) { /* nada */ }
    list.page = 0;
    list.handleChange();
    list.loadPage(0);
}

function addTabs(list) {
    const body = list.elem && list.elem[0] && list.elem[0].querySelector(".modal-body");
    if (!body || body.querySelector(".tch-emote-tabs")) return;
    const box = el("div", { className: "tch-emote-tabs tch-ui" });
    box.setAttribute("role", "tablist");
    const mk = (id, text) => {
        const b = el("button", { type: "button", textContent: text });
        b.setAttribute("role", "tab");
        b.addEventListener("click", () => setTab(list, id));
        return b;
    };
    box.append(mk("all", "Todos"), mk("pinned", "★ Fixados"));
    // depois da busca/ordem (que flutuam a esquerda/direita), antes das paginas
    const pag = body.querySelector(".emotelist-paginator-container");
    body.insertBefore(box, pag || body.firstChild);
}

function decorate(list, page) {
    const tbody = list.table && list.table.children[0];
    if (!tbody) return;
    const body = tbody.closest(".modal-body");
    const old = body && body.querySelector(".tch-emote-empty");
    if (old) old.remove();

    const start = page * list.itemsPerPage;
    const cells = tbody.querySelectorAll("td.emote-preview-container");
    cells.forEach((td, i) => {
        const emote = list.emotes[start + i];
        if (!emote || td.querySelector(".tch-emote-pin")) return;
        const btn = el("button", { type: "button", className: "tch-emote-pin" });
        const paint = on => {
            btn.classList.toggle("pinned", on);
            btn.textContent = on ? "★" : "☆";
            btn.title = on ? "Desafixar" : "Fixar";
            btn.setAttribute("aria-label", (on ? "Desafixar " : "Fixar ") + emote.name);
        };
        paint(isPinned(emote.name));
        btn.addEventListener("click", ev => {
            ev.preventDefault();
            ev.stopPropagation(); // nao insere o emote no chat
            const on = togglePin(emote.name);
            if (tab === "pinned" && !on) {
                // some da aba de fixados; fica na mesma pagina se ainda existir
                const keep = list.page;
                list.handleChange();
                list.loadPage(Math.min(keep, Math.max(0, Math.ceil(list.emotes.length / list.itemsPerPage) - 1)));
            } else {
                paint(on);
                updateTabs(list);
            }
        });
        td.appendChild(btn);
    });

    if (tab === "pinned" && list.emotes.length === 0 && body) {
        const searching = list.searchbar && list.searchbar.val && list.searchbar.val();
        body.insertBefore(el("p", {
            className: "tch-emote-empty",
            textContent: searching ? "Nenhum emote fixado com esse nome." : "Nenhum emote fixado. Passe o mouse num emote e clique na ☆ para fixar."
        }), list.table);
    }
    updateTabs(list);
}

/** Liga as abas e estrelas numa EmoteList do CyTube (a da caixa "Emote List"). */
export function attach(list) {
    if (!list || list.__tchPins || typeof list.handleChange !== "function" || typeof list.loadPage !== "function") return false;
    list.__tchPins = true;
    loadTab();
    const origChange = list.handleChange;
    const origLoad = list.loadPage;
    list.handleChange = function () {
        const f = this.filter;
        if (tab === "pinned") {
            const set = loadPins();
            this.filter = e => set.has(e.name) && (!f || f(e));
        }
        try { return origChange.apply(this, arguments); } finally { this.filter = f; }
    };
    list.loadPage = function (page) {
        const r = origLoad.apply(this, arguments);
        try { decorate(this, Number(page) || 0); } catch (e) { console.error("[EmotePins]", e); }
        return r;
    };
    addTabs(list);
    list.handleChange();
    return true;
}

function init() {
    injectStyle("tch-emotepins-css", styles);
    if (!attach(window.EMOTELIST)) console.warn("[EmotePins] Emote List do CyTube nao encontrada.");
    else console.log("[EmotePins] Abas de emotes fixados prontas.");
}

export default { init };
export function _resetForTests() { pins = null; tab = "all"; }
