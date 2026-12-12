// src/modules/pauseRequest.js
//
// Pedido de pausa: o CyTube nao tem votacao de pausa no servidor, entao:
// - qualquer pessoa clica em "Pedir pausa" (ou digita .pausar); isso vai no chat
//   e o script de todos conta quantas pessoas diferentes pediram (ultimos 2 min)
// - quem controla o video (o lider) ve um aviso com "Pausar agora"
// - moderadores que nao sao lider podem "Virar lider e pausar" (confirmando)
// O pedido zera quando o video pausa ou muda.
import { getMessageSpan, watchChatLines, injectStyle, emitChat, myName, insertAboveChatInput, isThrottled } from "./chatCore.js";
import { utcSecondFromTime } from "./chatId.js";

const LINE = /^\s*\.pausar\s*$/i;
const WINDOW_S = 120;
const SEND_COOLDOWN_MS = 60000;

const styles = `
#tch-pause-btn .tch-pause-count:empty { display: none; }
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

const requests = new Map(); // nome -> segundo UTC do pedido
let lastSent = 0;

function nowUtcSecond() { return utcSecondFromTime(Date.now()); }
function age(sec) {
    let d = nowUtcSecond() - sec;
    if (d < -60) d += 86400; // virada do dia (UTC)
    return d;
}

/** Quantas pessoas diferentes pediram pausa nos ultimos 2 minutos. */
export function pauseCount() {
    for (const [name, sec] of requests) if (age(sec) > WINDOW_S) requests.delete(name);
    return requests.size;
}

export function resetPause() {
    requests.clear();
    render();
}

function roomSize() { return document.querySelectorAll("#userlist .userlist_item").length; }

function canLead() {
    try { return typeof window.hasPermission === "function" && window.hasPermission("leaderctl"); } catch (e) { return false; }
}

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

function render() {
    const n = pauseCount();
    const btn = document.getElementById("tch-pause-btn");
    if (btn) {
        btn.querySelector(".tch-pause-count").textContent = n ? ` (${n})` : "";
        btn.title = n ? `${n} pessoa(s) pediram pausa nos ultimos 2 min` : "Pedir uma pausa para quem controla o video";
    }
    const bar = document.getElementById("tch-pause-bar");
    if (!bar) return;
    const leader = !!(window.CLIENT && window.CLIENT.leader);
    const show = n > 0 && (leader || canLead());
    bar.hidden = !show;
    if (!show) return;
    const text = bar.querySelector("span");
    text.textContent = `⏸ ${n} de ${roomSize()} na sala pediram pausa.`;
    const action = bar.querySelector("button");
    action.classList.remove("confirm");
    action.textContent = leader ? "Pausar agora" : "Virar lider e pausar";
    action.dataset.mode = leader ? "pause" : "lead";
}

function handleLine(node) {
    if (node.dataset.pauseDone) return;
    const span = getMessageSpan(node);
    if (!span || !LINE.test(span.textContent)) return;
    node.dataset.pauseDone = "true";
    const user = node.dataset.msgUser || "";
    const sec = Number(node.dataset.utcSecond);
    span.replaceChildren(Object.assign(document.createElement("span"), { className: "tch-mod-note", textContent: "⏸ pediu uma pausa." }));
    if (user && isFinite(sec) && age(sec) <= WINDOW_S) {
        requests.set(user, sec);
        render();
    }
}

/** Manda o pedido (no maximo um por minuto). */
export function requestPause() {
    if (Date.now() - lastSent < SEND_COOLDOWN_MS || isThrottled()) return false;
    if (!myName()) return false; // visitante sem nome nao pode falar no chat
    lastSent = Date.now();
    emitChat(".pausar");
    return true;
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
    dismiss.title = "Ignorar estes pedidos";
    dismiss.addEventListener("click", resetPause);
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
        socket.on("mediaUpdate", d => { if (d && d.paused && requests.size) resetPause(); });
        socket.on("setLeader", () => setTimeout(render, 0));
    }
    setInterval(render, 15000);
}

export default { init };
export function _resetForTests() { requests.clear(); lastSent = 0; render(); }
