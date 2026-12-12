// src/modules/customCss.js
//
// "CSS proprio": cada pessoa pode colar o proprio CSS (menu de configuracoes).
// Vale so no navegador dela (localStorage), por cima do tema.
//
// SEGURANCA (alguem pode mandar "cola esse CSS legal" com uma imagem que rastreia o IP):
// - o CSS passa pelo leitor de CSS do navegador antes de entrar na pagina
// - @import nao e aceito
// - toda imagem de outro site (url(...)) passa pelo wsrv.nl, como as imagens do chat
// - valores com truques de escape (\) ou links fora de url(...) sao descartados
// Se algo quebrar a pagina: abrir o canal com #tchsafe no fim do link desliga o CSS proprio.
import { proxiedImageUrl } from "./imageProxy.js";

const KEY = "tch-custom-css";
const STYLE_ID = "tch-custom-css";
export const MAX_CSS = 20000;

export const CHIKA_TEMPLATE = `/* Modelo: as cores do tema Chika. Mude os valores e clique em Aplicar.
   Vale por cima de qualquer tema escolhido. Apague as linhas que nao quiser mudar. */
html[data-tch-theme] {
    --tch-bg: #140e10;                 /* fundo da pagina */
    --tch-bg-image: none;              /* imagem de fundo: url("https://...") (passa pelo wsrv.nl) */
    --tch-text: hsl(342, 30%, 71%);    /* texto */
    --tch-text-2: hsl(342, 15%, 55%);  /* texto secundario */
    --tch-panel: #241c1e;              /* caixas */
    --tch-panel-2: #1e1415;
    --tch-panel-3: #2b1d1f;            /* passar o mouse */
    --tch-chat-bg: #140e10;            /* fundo do chat */
    --tch-header: #241c1e;             /* barras de titulo */
    --tch-header-border: #582d3d;
    --tch-border: #582d3d;             /* bordas */
    --tch-accent: palevioletred;       /* links e destaques */
    --tch-accent-hover: #ffb3cc;
    --tch-control: palevioletred;      /* sliders e caixas de marcar */
    --tch-name: #ff7373;               /* nomes no chat */
    --tch-highlight: #3a282f;          /* mensagem que te menciona */
    --tch-highlight-border: #aa00a9;
    --tch-greentext: #57a773;          /* >texto verde */
    --tch-pinktext: #e5788f;
    --tch-redtext: #d42617;
    --tch-code-bg: #000;
    --tch-code-text: hsl(342, 100%, 90%);
    --tch-btn-border: #99719c;
    --tch-heading: #623043;
    --tch-primary: #ff6090;
    --tch-queue: #120d0d;              /* fila de videos */
    --tch-font: Arial, sans-serif;     /* fonte (a do menu "Fonte" vence esta) */
}
`;

export function getCustomCss() {
    try { return String(localStorage.getItem(KEY) || ""); } catch (e) { return ""; }
}

export function isSafeMode() {
    return /(^|[#&?])tchsafe\b/i.test(location.hash) || /[?&]tchsafe\b/i.test(location.search);
}

// ---------- limpeza ----------

/** Link de dentro de url(...) -> link seguro, ou null para descartar a propriedade. */
function safeUrl(raw) {
    const v = String(raw).trim();
    if (!v) return null;
    if (/^data:image\/(png|gif|jpeg|webp|svg\+xml|avif);/i.test(v)) return v;
    let abs;
    try { abs = new URL(v, location.href); } catch (e) { return null; }
    if (abs.protocol !== "https:" && abs.protocol !== "http:") return null;
    if (abs.origin === location.origin) return abs.href;             // o proprio cytu.be
    if (abs.hostname === "wsrv.nl") return abs.href;                // ja passa pelo proxy
    return proxiedImageUrl(abs.href);                               // qualquer outro site: via wsrv.nl
}

const URL_TOKEN = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)\s"']*))\s*\)/gi;

/** Valor de uma propriedade -> valor seguro, ou null para descartar. */
export function safeValue(value) {
    const v = String(value);
    if (v.includes("\\")) return null; // escapes podem esconder url( ou links
    let bad = false;
    const out = v.replace(URL_TOKEN, (m, a, b, c) => {
        const fixed = safeUrl(a !== undefined ? a : b !== undefined ? b : c);
        if (!fixed) { bad = true; return m; }
        return `url("${fixed.replace(/"/g, "%22")}")`;
    });
    if (bad) return null;
    // fora dos url(...): nada de links (image-set("..."), src("...") etc.)
    const rest = out.replace(URL_TOKEN, "");
    if (/\/\/|\b(?:image-set|src)\s*\(/i.test(rest)) return null;
    return out;
}

function cleanStyle(style, stats) {
    const names = [];
    for (let i = 0; i < style.length; i++) names.push(style[i]);
    for (const name of names) {
        const value = style.getPropertyValue(name);
        const prio = style.getPropertyPriority(name);
        const fixed = safeValue(value);
        if (fixed === null) { style.removeProperty(name); stats.removed++; }
        else if (fixed !== value) style.setProperty(name, fixed, prio);
    }
}

function cleanRules(rules, stats) {
    for (const rule of Array.from(rules)) {
        if (rule.style) cleanStyle(rule.style, stats);
        if (rule.cssRules) cleanRules(rule.cssRules, stats);
    }
}

/** CSS colado -> CSS seguro (texto) e quantas coisas foram descartadas. */
export function sanitizeCss(text) {
    const src = String(text || "").slice(0, MAX_CSS);
    const stats = { removed: 0 };
    if (!src.trim()) return { css: "", removed: 0 };
    if (/@import/i.test(src)) stats.removed++;
    let sheet;
    try {
        sheet = new CSSStyleSheet();
        sheet.replaceSync(src.replace(/@import[^;]*;?/gi, "")); // folhas construidas nunca carregam @import
    } catch (e) {
        return { css: "", removed: stats.removed + 1 };
    }
    cleanRules(sheet.cssRules, stats);
    const css = Array.from(sheet.cssRules).map(r => r.cssText).join("\n");
    return { css, removed: stats.removed };
}

// ---------- aplicar ----------

export function applyCustomCss(raw = getCustomCss()) {
    let style = document.getElementById(STYLE_ID);
    if (isSafeMode()) {
        if (style) style.remove();
        if (raw) console.warn("[CustomCss] #tchsafe: CSS proprio desligado nesta visita.");
        return { css: "", removed: 0, safeMode: true };
    }
    const result = sanitizeCss(raw);
    if (!result.css) {
        if (style) style.remove();
        return result;
    }
    if (!style) {
        style = document.createElement("style");
        style.id = STYLE_ID;
    }
    style.textContent = result.css;
    // sempre por ultimo no <head>: vence o CSS do canal e os temas
    (document.head || document.documentElement).appendChild(style);
    return result;
}

/** Salva e aplica; devolve o resultado da limpeza (ou { tooBig: true }). */
export function setCustomCss(raw) {
    const text = String(raw || "");
    if (text.length > MAX_CSS) return { tooBig: true };
    try {
        if (text.trim()) localStorage.setItem(KEY, text);
        else localStorage.removeItem(KEY);
    } catch (e) { /* modo privado: vale so ate recarregar */ }
    return applyCustomCss(text);
}
