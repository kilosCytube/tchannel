// src/modules/imageProxy.js
//
// Imagens vindas de usuarios (".embed", foto de perfil) NUNCA sao carregadas
// direto do link original: quem hospeda a imagem veria o IP de todo mundo que
// a carregou. Elas passam pelo proxy wsrv.nl, que baixa a imagem no servidor
// dele; o dono do link so ve o IP do wsrv.
//
// Regras de seguranca (ver auditoria de 2026-12-12):
// - O link do wsrv e SEMPRE montado aqui, com opcoes fixas. Nunca use um link
//   wsrv.nl que veio de um usuario: as opcoes "default=" e "errorredirect="
//   redirecionam o navegador de quem ve para qualquer site, e o IP vaza de novo.
// - O link original vai codificado (encodeURIComponent), entao nao da para
//   enfiar opcoes extras por dentro dele.
// - Se o wsrv falhar, NAO carregue o link original como alternativa.

const PROXY_BASE = "https://wsrv.nl/";

// Hosts de imagens temporarias (o envio pelo chat apaga em 24h). O wsrv guarda
// copia por 1 ano por padrao; para estes, so por 1 dia, para a copia nao durar
// mais que o original.
const TEMP_HOSTS = ["i.ibb.co", "litter.catbox.moe"];

/**
 * Link do wsrv.nl para a imagem, ou null se o link nao e http(s).
 * w/h: tamanho maximo (o wsrv reduz a imagem; nunca aumenta).
 */
export function proxiedImageUrl(url, { w, h } = {}) {
    let parsed;
    try {
        parsed = new URL(String(url));
    } catch (e) {
        return null;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;

    let query = "?url=" + encodeURIComponent(parsed.href);
    if (w > 0) query += "&w=" + Math.floor(w);
    if (h > 0) query += "&h=" + Math.floor(h);
    if (w > 0 || h > 0) query += "&fit=inside&we";
    query += "&n=-1"; // mantem GIFs animados
    if (TEMP_HOSTS.includes(parsed.hostname)) query += "&maxage=1d";
    return PROXY_BASE + query;
}
