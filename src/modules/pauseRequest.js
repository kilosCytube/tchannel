// src/modules/pauseRequest.js
//
// Pedido de pausa: o CyTube nao tem votacao de pausa no servidor, entao:
// - alguem clica no botao de pausa (ou digita .pausar); isso vai no chat e aparece
//   como uma linha discreta "Fulano pediu uma pausa." com um botao "⏸ +1"
// - quem concorda clica no "+1": sai outro ".pausar", que NAO aparece de novo no
//   chat, so aumenta a contagem na linha original
// - o pedido dura 30 s. Ele acaba antes se o video pausar ou mudar, ou se o lider
//   ou um moderador clicar em ✕ (manda ".pausar-fim"). Depois disso, da para pedir de novo.
// - quem controla o video (o lider) ve um aviso com "Pausar agora"; moderadores
//   que nao sao lider podem "Virar lider e pausar" (confirmando)
// SEGURANCA: ".pausar-fim" so vale se quem mandou for moderador ou o lider
// (conferido na lista de usuarios, que vem do servidor).
import { getMessageSpan, watchChatLines, injectStyle, emitChat, myName, insertAboveChatInput, isThrottled, userRank, localMessage } from "./chatCore.js";
import { utcSecondFromTime } from "./chatId.js";

const LINE = /^\s*\.pausar\s*$/i;
const END_LINE = /^\s*\.pausar-fim\s*$/i;
let WINDOW_S = 30; // segundos que um pedido dura
const SEND_GAP_MS = 5000;
const MOD_RANK = 2;

const styles = `
#tch-pause-btn .tch-pause-count:empty { display: none; }
#messagebuffer > div.tch-pause-line { color: var(--tch-text-2, #999); font-size: 0.85em; font-style: italic; }
#messagebuffer > div.tch-pause-line .tch-mod-note { color: inherit; }
#messagebuffer > div.tch-pause-dup, #messagebuffer > div.tch-pause-end { display: none !important; }
#messagebuffer .tch-pause-join {
    margin-left: 6px; padding: 0 6px; border-radius: 8px; font-size: 0.95em; font-style: normal; cursor: pointer; line-height: 1.5;
    background: var(--tch-panel-2, rgba(255,255,255,0.08)); color: var(--tch-text, #ddd); border: 1px solid var(--tch-control, var(--tch-border, #666));
}
#messagebuffer .tch-pause-join:hover { color: var(--tch-accent-hover, #fff); border-color: var(--tch-accent, #999); }
#tch-pause-bar {
    display: flex; align-items: center; gap: 8px; margin: 4px 0; padding: 4px 8px; border-radius: 3px; font-size: 0.9em;
    background: color-mix(in srgb, var(--tch-control, palevioletred) 16%, var(--tch-panel, #241c1e));
    border: 1px solid var(--tch-control, var(--tch-border, #582d3d)); color: var(--tch-text, #ddd);
}
#tch-pause-bar[hidden] { display: none; }
#tch-pause-bar span { flex: 1; }
#tch-pause-bar button {
    padding: 1px 8px; border-radius: 3px; cursor: pointer; font-size: 0.95em;
    background: var(--tch-panel, #241c1e); color: var(--tch-text, #ddd); border: 1px solid var(--tch-control, #999);
}
#tch-pause-bar button.confirm { background: #a33; border-color: #f66; color: #fff; }
`;

// O pedido atual: { start, names: Map(nome -> segundo), note, ended, timer }
let active = null;
let lastSent = 0;

function nowUtcSecond() { return utcSecondFromTime(Date.now()); }
function diff(later, earlier) {
    let d = later - earlier;
    if (d < -3600) d += 86400; // virada do dia (UTC)
    return d;
}
function age(sec) { return diff(nowUtcSecond(), sec); }

function isLive() { return !!active && !active.ended; }

/** Quantas pessoas diferentes estao no pedido atual. */
export function pauseCount() { return isLive() ? active.names.size : 0; }

function iJoined() { return isLive() && active.names.has(myName()); }

function roomSize() { return document.querySelectorAll("#userlist .userlist_item").length; }

function canLead() {
    try { return typeof window.hasPermission === "function" && window.hasPermission("leaderctl"); } catch (e) { return false; }
}

function isLeaderName(name) {
    try {
        const item = typeof window.findUserlistItem === "function" ? window.findUserlistItem(name) : null;
        return !!(item && item.data("leader"));
    } catch (e) { return false; }
}

// ---------- a linha no chat ----------

function renderNote() {
    if (!active || !active.note) return;
    const span = getMessageSpan(active.note);
    if (!span) return;
    const names = Array.from(active.names.keys());
    const text = document.createElement("span");
    text.className = "tch-mod-note";
    const more = names.length > 1 ? ` (+${names.length - 1})` : "";
    text.textContent = `${names[0]} pediu uma pausa${more}.`;
    text.title = names.length > 1 ? "Pediram: " + names.join(", ") : "";
    const parts = [text];
    if (isLive() && myName() && !iJoined()) {
        const join = document.createElement("button");
        join.type = "button";
        join.className = "tch-pause-join tch-ui";
        join.textContent = "⏸ +1";
        join.title = "Concordar com a pausa";
        join.addEventListener("click", ev => { ev.stopPropagation(); requestPause(); });
        parts.push(join);
    }
    span.replaceChildren(...parts);
}

function render() {
    const n = pauseCount();
    const btn = document.getElementById("tch-pause-btn");
    if (btn) {
        btn.querySelector(".tch-pause-count").textContent = n ? ` (${n})` : "";
        btn.title = !n ? "Pedir uma pausa para quem controla o video"
            : iJoined() ? `${n} pessoa(s) pediram pausa` : `${n} pessoa(s) pediram pausa: clique para concordar`;
    }
    const bar = document.getElementById("tch-pause-bar");
    if (!bar) return;
    const leader = !!(window.CLIENT && window.CLIENT.leader);
    const show = n > 0 && (leader || canLead());
    bar.hidden = !show;
    if (!show) return;
    bar.querySelector("span").textContent = `⏸ ${n} de ${roomSize()} na sala pediram pausa.`;
    const action = bar.querySelector("button");
    action.classList.remove("confirm");
    action.textContent = leader ? "Pausar agora" : "Virar lider e pausar";
    action.dataset.mode = leader ? "pause" : "lead";
}

/** Encerra o pedido atual (pausou, mudou o video, ignorado ou 30 s). */
export function resetPause() {
    if (active) {
        active.ended = true;
        clearTimeout(active.timer);
        renderNote();
    }
    render();
}

function startRequest(node, user, sec) {
    if (active) resetPause();
    active = { start: sec, names: new Map([[user, sec]]), note: node, ended: false, timer: null };
    node.classList.add("tch-pause-line");
    // a linha vira "Fulano pediu uma pausa.": o nome fica so no texto
    const strong = node.querySelector(".username");
    if (strong && strong.parentNode !== node) strong.parentNode.style.display = "none";
    const reply = node.querySelector(".reply-btn");
    if (reply) reply.style.display = "none";
    const left = WINDOW_S - age(sec);
    if (left > 0) active.timer = setTimeout(resetPause, left * 1000);
    else active.ended = true; // historico: so a linha, sem botao
    renderNote();
    render();
}

function handleLine(node) {
    if (node.dataset.pauseDone) return;
    const span = getMessageSpan(node);
    if (!span) return;
    const text = span.textContent;
    const user = node.dataset.msgUser || "";
    const sec = Number(node.dataset.utcSecond);

    if (END_LINE.test(text)) {
        if (!user || !(userRank(user) >= MOD_RANK || isLeaderName(user))) return; // fica como texto comum
        node.dataset.pauseDone = "true";
        node.classList.add("tch-pause-end");
        if (active && isFinite(sec) && diff(sec, active.start) >= 0) resetPause();
        return;
    }
    if (!LINE.test(text) || !user || !isFinite(sec)) return;
    node.dataset.pauseDone = "true";

    const d = active ? diff(sec, active.start) : -1;
    if (active && !active.ended && d >= 0 && d <= WINDOW_S) {
        // concordou com o pedido atual: nao aparece de novo, so conta
        node.classList.add("tch-pause-dup");
        if (!active.names.has(user)) active.names.set(user, sec);
        renderNote();
        render();
        return;
    }
    startRequest(node, user, sec);
}

/** Pede pausa (ou concorda com o pedido atual). */
export function requestPause() {
    if (!myName() || isThrottled()) return false; // visitante sem nome nao pode falar no chat
    if (iJoined() || Date.now() - lastSent < SEND_GAP_MS) return false;
    lastSent = Date.now();
    emitChat(".pausar");
    return true;
}

// ---------- quem controla o video ----------

function pauseNow() {
    const p = window.PLAYER;
    if (!window.CLIENT || !window.CLIENT.leader || !p || typeof p.pause !== "function") return false;
    try {
        p.pause();
        setTimeout(() => { try { if (typeof window.sendVideoUpdate === "function") window.sendVideoUpdate(); } catch (e) { /* nada */ } }, 150);
    } catch (e) { return false; }
    resetPause();
    return true;
}

function becomeLeaderAndPause() {
    if (!canLead() || !window.socket) return;
    window.socket.emit("assignLeader", { name: myName() });
    const start = Date.now();
    const wait = setInterval(() => {
        if (window.CLIENT && window.CLIENT.leader) { clearInterval(wait); pauseNow(); }
        else if (Date.now() - start > 5000) clearInterval(wait);
    }, 100);
}

/** ✕ do lider/moderador: encerra o pedido para todos. */
function dismissForAll() {
    resetPause();
    const leader = !!(window.CLIENT && window.CLIENT.leader);
    const mod = !!(window.CLIENT && window.CLIENT.rank >= MOD_RANK);
    if ((leader || mod) && !isThrottled()) emitChat(".pausar-fim");
}

function addButton() {
    if (document.getElementById("tch-pause-btn")) return;
    const skip = document.getElementById("voteskip");
    if (!skip) return;
    const btn = document.createElement("button");
    btn.id = "tch-pause-btn";
    btn.type = "button";
    btn.className = skip.className || "btn btn-sm btn-default";
    btn.innerHTML = '<span class="glyphicon glyphicon-pause"></span><span class="tch-pause-count"></span>';
    btn.setAttribute("aria-label", "Pedir pausa");
    btn.addEventListener("click", () => {
        if (!myName()) {
            localMessage("Escolha um nome (ou entre na sua conta) para pedir pausa.");
            return;
        }
        if (!requestPause()) {
            btn.classList.add("disabled");
            setTimeout(() => btn.classList.remove("disabled"), 800);
        }
    });
    skip.parentNode.insertBefore(btn, skip.nextSibling);
}

function addBar() {
    if (document.getElementById("tch-pause-bar")) return;
    const bar = document.createElement("div");
    bar.id = "tch-pause-bar";
    bar.className = "tch-ui";
    bar.hidden = true;
    const text = document.createElement("span");
    const action = document.createElement("button");
    action.type = "button";
    let armed = null;
    action.addEventListener("click", () => {
        if (action.dataset.mode === "pause") { pauseNow(); return; }
        if (!armed) {
            action.classList.add("confirm");
            action.textContent = "confirmar? (voce vira lider)";
            armed = setTimeout(() => { armed = null; render(); }, 4000);
            return;
        }
        clearTimeout(armed); armed = null;
        becomeLeaderAndPause();
    });
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = "✕";
    dismiss.title = "Ignorar este pedido (para todos)";
    dismiss.addEventListener("click", dismissForAll);
    bar.append(text, action, dismiss);
    insertAboveChatInput(bar);
}

function init() {
    injectStyle("tch-pause-css", styles);
    addButton();
    addBar();
    watchChatLines(handleLine);
    const socket = window.socket;
    if (socket && typeof socket.on === "function") {
        socket.on("changeMedia", () => resetPause());
        socket.on("mediaUpdate", d => { if (d && d.paused && isLive()) resetPause(); });
        socket.on("setLeader", () => setTimeout(render, 0));
    }
}

export default { init };
export function _setWindowForTests(s) { WINDOW_S = s; }
export function _resetForTests() { if (active) clearTimeout(active.timer); active = null; lastSent = 0; render(); }
