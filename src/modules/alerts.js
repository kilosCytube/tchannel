// src/modules/alerts.js
//
// Avisos de eventos (cada um pode ser desligado no menu de configuracoes):
// - enquete aberta e enquete encerrada (com o resultado, se voce votou)
// - seu video e o proximo / seu video comecou
// - notificacoes do sistema (desligadas por padrao; pedem permissao ao ligar)
//   para mencoes/respostas, enquetes e seu video, so quando voce esta fora da aba
// Nada sai do seu navegador: as notificacoes sao locais, sem icone de outro site.
import { injectStyle, watchChatLines, isServerWhisper, myName, keepChatAtBottom, getMessageSpan } from "./chatCore.js";
import { getSetting } from "./settingsStore.js";
import { secondsUntilMine } from "./playlistExtras.js";

const styles = `
.tch-event-note {
    margin: 4px 0; padding: 3px 8px; border-left: 3px solid var(--tch-accent, palevioletred);
    background: color-mix(in srgb, var(--tch-accent, palevioletred) 12%, transparent);
    color: var(--tch-text, inherit); font-size: 0.9em; border-radius: 0 3px 3px 0;
}
.tch-event-note b { color: var(--tch-accent, inherit); }
#pollwrap .option { position: relative; }
#pollwrap .tch-poll-bar {
    height: 4px; margin: 2px 0 6px; border-radius: 2px; overflow: hidden;
    background: color-mix(in srgb, var(--tch-text, #ddd) 15%, transparent);
}
#pollwrap .tch-poll-bar > i { display: block; height: 100%; background: var(--tch-control, var(--tch-accent, palevioletred)); transition: width 0.3s; }
#pollwrap .tch-poll-pct { margin-left: 6px; font-size: 0.85em; color: var(--tch-text-2, #999); }
#pollwrap .option.tch-poll-win .tch-poll-pct { color: var(--tch-accent, inherit); font-weight: bold; }
#pollwrap .tch-poll-total { font-size: 0.85em; color: var(--tch-text-2, #999); margin-top: 2px; }
`;

function away() {
    if (typeof window.FOCUSED === "boolean") return !window.FOCUSED;
    return document.hidden || !document.hasFocus();
}

/** Notificacao do sistema, se ligada, permitida e voce esta fora. */
export function desktopNotify(title, body) {
    if (!getSetting("desktopNotify") || !away()) return false;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return false;
    try {
        const n = new Notification(String(title).slice(0, 80), { body: String(body || "").slice(0, 160), tag: "tchannel", silent: false });
        n.onclick = () => { try { window.focus(); n.close(); } catch (e) { /* nada */ } };
        return true;
    } catch (e) { return false; }
}

/** Pede permissao (chamado ao marcar a opcao). Devolve a permissao final. */
export async function askNotifyPermission() {
    if (typeof Notification === "undefined") return "unsupported";
    if (Notification.permission !== "default") return Notification.permission;
    try { return await Notification.requestPermission(); } catch (e) { return "denied"; }
}

/** Linha destacada no chat (texto puro). */
export function eventNote(prefix, strong, suffix = "") {
    const buffer = document.getElementById("messagebuffer");
    if (!buffer) return null;
    const note = document.createElement("div");
    note.className = "tch-event-note tch-ui";
    note.append(prefix, Object.assign(document.createElement("b"), { textContent: strong }), suffix);
    buffer.appendChild(note);
    keepChatAtBottom();
    return note;
}

// ---------- enquetes ----------

function pollState(poll) {
    const options = Array.from(poll.querySelectorAll(".option"));
    const counts = options.map(o => Number((o.querySelector("button") || {}).textContent) || 0);
    const total = counts.reduce((a, b) => a + b, 0);
    const label = o => Array.from(o.childNodes).filter(n => n.nodeType === 3 || (n.nodeType === 1 && !n.matches("button, .tch-poll-pct, .tch-poll-bar"))).map(n => n.textContent).join("").trim();
    return { options, counts, total, labels: options.map(label), title: ((poll.querySelector("h3") || {}).textContent || "").trim() };
}

export function drawPollBars() {
    const poll = document.querySelector("#pollwrap .well");
    if (!poll) return;
    const s = pollState(poll);
    const max = Math.max(0, ...s.counts);
    s.options.forEach((o, i) => {
        const pct = s.total ? Math.round(s.counts[i] / s.total * 100) : 0;
        let p = o.querySelector(".tch-poll-pct");
        if (!p) { p = Object.assign(document.createElement("span"), { className: "tch-poll-pct" }); o.appendChild(p); }
        p.textContent = `${pct}%`;
        let bar = o.querySelector(".tch-poll-bar");
        if (!bar) { bar = document.createElement("div"); bar.className = "tch-poll-bar"; bar.appendChild(document.createElement("i")); o.appendChild(bar); }
        bar.firstChild.style.width = pct + "%";
        o.classList.toggle("tch-poll-win", s.total > 0 && s.counts[i] === max);
    });
    let tot = poll.querySelector(".tch-poll-total");
    if (!tot) { tot = Object.assign(document.createElement("div"), { className: "tch-poll-total" }); poll.appendChild(tot); }
    tot.textContent = `${s.total} voto(s)`;
}

function onPollOpen(data) {
    setTimeout(drawPollBars, 0);
    if (!getSetting("alertPoll")) return;
    const title = document.querySelector("#pollwrap .well.active h3");
    desktopNotify("Enquete aberta", title ? title.textContent : "");
}

function onPollClose() {
    const poll = document.querySelector("#pollwrap .well");
    if (!poll) return;
    drawPollBars();
    if (!getSetting("alertPoll") || poll.dataset.tchClosed) return;
    poll.dataset.tchClosed = "true";
    if (!poll.querySelector(".option-selected")) return; // so avisa quem votou
    const s = pollState(poll);
    if (!s.total) return;
    const max = Math.max(...s.counts);
    const winners = s.labels.filter((_, i) => s.counts[i] === max);
    const pct = Math.round(max / s.total * 100);
    const result = winners.length > 1 ? `empate: ${winners.join(" / ")}` : winners[0];
    eventNote("📊 Enquete encerrada: ", result, ` (${pct}% de ${s.total} votos)`);
    desktopNotify("Enquete encerrada", `${s.title}: ${result} (${pct}%)`);
}

// ---------- seu video ----------

let warnedNext = null;

function activeIsMine() {
    const a = document.querySelector("#queue > li.queue_active");
    return !!(a && a.classList.contains("tch-qe-mine"));
}

function checkMyVideo() {
    if (!getSetting("alertMyVideo")) return;
    const s = secondsUntilMine();
    const next = document.querySelector("#queue > li.queue_active + li.tch-qe-mine");
    if (next && s !== null && s <= 60) {
        const key = (next.className.match(/pluid-\d+/) || [""])[0];
        if (key && key !== warnedNext) {
            warnedNext = key;
            const title = (next.querySelector(".qe_title") || {}).textContent || "";
            eventNote("⏭ Seu video e o proximo: ", title, " (menos de 1 min)");
            desktopNotify("Seu video e o proximo", title);
        }
    }
}

function onChangeMedia(data) {
    setTimeout(() => {
        if (!getSetting("alertMyVideo") || !activeIsMine()) return;
        const title = String((data && data.title) || "").slice(0, 200);
        eventNote("▶ Seu video comecou: ", title);
        desktopNotify("Seu video comecou", title);
    }, 400);
}

// ---------- mencoes ----------

let watching = false;
function onLine(node) {
    if (!watching || isServerWhisper(node) || !node.classList.contains("nick-highlight")) return;
    const user = node.dataset.msgUser || "";
    if (!user || user === myName()) return;
    const span = getMessageSpan(node);
    desktopNotify(`${user} falou com voce`, span ? span.textContent : "");
}

function init() {
    injectStyle("tch-alerts-css", styles);
    watchChatLines(onLine);
    watching = true;
    const socket = window.socket;
    if (socket && typeof socket.on === "function") {
        socket.on("newPoll", d => onPollOpen(d));
        socket.on("updatePoll", () => setTimeout(drawPollBars, 0));
        socket.on("closePoll", () => setTimeout(onPollClose, 0));
        socket.on("changeMedia", onChangeMedia);
    }
    drawPollBars();
    setInterval(checkMyVideo, 10000);
}

export default { init };
export const _forTests = { onPollClose, checkMyVideo, onChangeMedia, resetWarned: () => { warnedNext = null; } };
