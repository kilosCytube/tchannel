// src/modules/chatCommands.js
//
// Os comandos rodam NO MOMENTO DO ENVIO, so no navegador de quem digitou
// (o UITweaks chama handleOutgoing antes de mandar cada linha ao servidor).
// - Comandos publicos (.roll, .ask...) mandam so o resultado ao chat, via /me.
// - Comandos locais (.help, .clear) nao mandam nada ao servidor.
// Antes, o modulo escutava as mensagens de todo mundo; com isso um ".clear" de
// qualquer pessoa limpava o chat da sala inteira, o historico reexecutava comandos
// ao recarregar a pagina e um ".help <html>" virava HTML para todos.

import { emitChat, localMessage } from "./chatCore.js";
import { getImageMode, setImageMode, IMAGE_MODES } from "./chatEmbeds.js";

const config = {
    prefix: ".", // Prefixo do comando
};

/** ---------------------------
 * Definição dos Comandos
 * -------------------------- */
const commands = {
    // Comando: Limpar Chat Local
    clear: {
        description: "Limpa o seu historico de chat localmente.",
        usage: "Limpa todas as mensagens da sua janela de chat.\nIsso afeta apenas voce, nao os outros usuarios.\n\nUso: .clear",
        run: (params) => {
            const buffer = document.querySelector("#messagebuffer");
            if (buffer) {
                buffer.innerHTML = "";
                localMessage("O chat foi limpo.");
            }
        }
    },

    // Comando: Dados / Roll
    roll: {
        description: "Rola dados (RPG ou Simples).",
        usage: "Rola dados de RPG ou faz sorteios simples.\n\n" +
               "Modo RPG:\n" +
               ".roll 1d20 (Rola 1 dado de 20 lados)\n" +
               ".roll 2d6+5 (2 dados de 6 lados + 5)\n" +
               ".roll 1d20 + 1d4 (Soma dados diferentes)\n\n" +
               "Modo Simples:\n" +
               ".roll 100 (Sorteia entre 0 e 100)\n" +
               ".roll 1 10 (Sorteia entre 1 e 10)",
        run: (params) => {
            const fullText = params.join("").toLowerCase();

            // MODO 1: RPG (se tiver 'd')
            if (fullText.includes("d")) {
                let total = 0;
                let details = [];

                const regex = /([+-]?)(\d+)d(\d+)|([+-]?)(\d+)/g;
                let match;

                while ((match = regex.exec(fullText)) !== null) {
                    if (match[0] === "") continue;

                    // Dado (ex: 1d20)
                    if (match[3]) {
                        const sign = match[1] === "-" ? -1 : 1;
                        const count = parseInt(match[2]);
                        const faces = parseInt(match[3]);

                        if (count < 1 || faces < 2) return localMessage("Erro: use pelo menos 1 dado com 2 lados (ex: 1d6).");
                        if (count > 50) return localMessage("Erro: Muitos dados (max 50).");
                        if (faces > 1000) return localMessage("Erro: Lados demais (max 1000).");

                        let subTotal = 0;
                        let rolls = [];

                        for (let i = 0; i < count; i++) {
                            const val = Math.floor(Math.random() * faces) + 1;
                            subTotal += val;
                            rolls.push(val);
                        }

                        total += (subTotal * sign);

                        const signStr = sign === -1 ? "- " : "+ ";
                        const rollsStr = count === 1 ? rolls[0] : `[${rolls.join(", ")}]`;
                        details.push(`${signStr}${count}d${faces}:${rollsStr}`);
                    }
                    // Modificador fixo (ex: +5)
                    else if (match[5]) {
                        const sign = match[4] === "-" ? -1 : 1;
                        const val = parseInt(match[5]);
                        total += (val * sign);

                        const signStr = sign === -1 ? "- " : "+ ";
                        details.push(`${signStr}${val}`);
                    }
                }

                if (!details.some(d => /d/.test(d))) return localMessage("Uso: .roll 1d20, .roll 2d6+5, .roll 100 ou .roll 1 10");
                let detailsText = details.join(" ");
                if (detailsText.startsWith("+ ")) detailsText = detailsText.substring(2);

                emitChat(`/me 🎲 \`${total}\` ⇐ ${detailsText}`);
                return;
            }

            // MODO 2: Simples
            let min = parseInt(params[0]);
            let max = parseInt(params[1]);

            // ".roll 100" = de 0 a 100
            if (!isNaN(min) && isNaN(max)) { max = min; min = 0; }
            if (isNaN(min)) min = 0;
            if (isNaN(max)) max = 100;

            if (min > max) return localMessage("Erro: Min > Max.");

            const result = Math.floor(Math.random() * (max - min + 1)) + min;
            emitChat(`/me 🎲 Sorteio [${min}-${max}]: \`${result}\``);
        }
    },

    // Comando: Ask
    ask: {
        description: "Responde sua pergunta com o destino.",
        usage: "A lendaria Bola 8 Magica responde suas duvidas de Sim ou Nao.\n\n" +
               "Uso: .ask <pergunta>\n" +
               "Exemplo: .ask Devo pedir pizza hoje?",
        run: (params) => {
            if (params.length === 0) return localMessage("Voce precisa fazer uma pergunta!");

            const respostas = [
                "Com certeza.", "E decididamente assim.", "Sem duvida.",
                "Sim, definitivamente.", "Voce pode contar com isso.",
                "A meu ver, sim.", "Provavelmente.", "Parece bom.",
                "Sim.", "Sinais apontam que sim.",
                "Resposta nebulosa, tente de novo.", "Pergunte mais tarde.",
                "Melhor nao te dizer agora.", "Nao posso prever agora.",
                "Concentre-se e pergunte novamente.",
                "Nao conte com isso.", "Minha resposta e nao.",
                "Minhas fontes dizem nao.", "As perspectivas nao sao boas.",
                "Muito duvidoso."
            ];

            const resposta = respostas[Math.floor(Math.random() * respostas.length)];
            const pergunta = params.join(" ");
            emitChat(`/me 🎱 para "${pergunta}": ${resposta}`);
        }
    },

    // Comando: Moeda
    moeda: {
        description: "Joga uma moeda (Cara ou Coroa).",
        usage: "Joga uma moeda para decidir a sorte (50/50).\n\nUso: .moeda",
        run: (params) => {
            const lado = Math.random() > 0.5 ? "Cara" : "Coroa";
            emitChat(`/me jogou uma moeda e caiu: ${lado}`);
        }
    },

    // Comando: Amor
    amor: {
        description: "Calcula a compatibilidade amorosa.",
        usage: "Calcula a porcentagem de amor entre duas pessoas (ou coisas).\n" +
               "O resultado e puramente aleatorio e para diversao.\n\n" +
               "Uso: .amor <Nome 1> <Nome 2>\n" +
               "Exemplo: .amor Romeu Julieta",
        run: (params) => {
            if (params.length < 2) return localMessage("Uso: .amor <Pessoa 1> <Pessoa 2>");

            const nomes = params.join(" ");
            const porcentagem = Math.floor(Math.random() * 101);

            let msgFim = "";
            if (porcentagem < 20) msgFim = "💔 Sem chance!";
            else if (porcentagem < 50) msgFim = "🤔 Talvez apenas amigos.";
            else if (porcentagem < 90) msgFim = "🔥 Ta esquentando!";
            else msgFim = "💖 E o destino!";

            emitChat(`/me 💘 Compatibilidade [${nomes}]: \`${porcentagem}%\` ${msgFim}`);
        }
    },

    // Comando: Tapa
    tapa: {
        description: "Da um tapa virtual em alguem.",
        usage: "Interacao de roleplay. Da um tapa em alguem usando um objeto aleatorio.\n\n" +
               "Uso: .tapa <Usuario>\n" +
               "Exemplo: .tapa @Admin",
        run: (params) => {
            if (params.length === 0) return localMessage("Quem voce quer tapear?");

            const alvo = params.join(" ");
            const objetos = ["uma truta grande", "uma luva de pelica", "um teclado mecanico", "um chinelo havaiana", "um pe de cabra"];
            const obj = objetos[Math.floor(Math.random() * objetos.length)];

            emitChat(`/me deu um tapa em ${alvo} com ${obj}!`);
        }
    },

    // Comando: Math (Calculadora)
    math: {
        description: "Calculadora simples (+ - * /).",
        usage: "Realiza contas matematicas rapidas.\n" +
               "Suporta soma (+), subtracao (-), multiplicacao (*) e divisao (/).\n\n" +
               "Uso: .math <expressao>\n" +
               "Exemplo: .math 10 * 5 + 2",
        run: (params) => {
            try {
                // So numeros e operadores chegam ao new Function
                const expressao = params.join("").replace(/[^0-9+\-*/().]/g, "");
                if (!expressao) return localMessage("Digite uma conta valida.");

                const resultado = new Function('return ' + expressao)();
                if (typeof resultado !== "number" || !isFinite(resultado)) return localMessage("Essa conta nao tem resultado (divisao por zero?).");
                const bonito = Number.isInteger(resultado) ? resultado : Number(resultado.toPrecision(12));
                // o resultado vai em `codigo` (o tchannel nao tem negrito que funcione); "*" e "/" viram × e ÷ para nao confundir os filtros
                const conta = expressao.replace(/\*/g, "×").replace(/\//g, "÷");
                emitChat(`/me 🧮 Calculou: ${conta} = \`${bonito}\``);
            } catch (e) {
                localMessage("Erro na conta. Use apenas numeros e + - * /");
            }
        }
    },

    // Comando: Imagens (preferencia local)
    imagens: {
        description: "Escolhe como ver as imagens do chat (mostrar ou sfw).",
        usage: "Muda como as imagens do chat aparecem para VOCE.\n\n" +
               ".imagens mostrar (padrao: aparecem direto)\n" +
               ".imagens sfw (Modo SFW: nada e carregado ate voce clicar)\n" +
               ".imagens (mostra a opcao atual)\n\n" +
               "Dicas: '.embed! <link>' manda a imagem borrada (spoiler/NSFW).\n" +
               "||texto|| esconde o texto ate clicar. Clique no nome de alguem para mencionar.",
        run: (params) => {
            const names = { show: "mostrar", click: "Modo SFW" };
            const choice = (params[0] || "").toLowerCase();
            if (!choice) return localMessage(`Imagens: ${names[getImageMode()]}. Use .imagens mostrar | sfw`);
            const mode = Object.prototype.hasOwnProperty.call(IMAGE_MODES, choice) ? IMAGE_MODES[choice] : null;
            if (!mode) return localMessage("Use: .imagens mostrar | sfw");
            if (!setImageMode(mode)) return localMessage("Nao foi possivel salvar a opcao neste navegador.");
            localMessage(`Imagens: ${names[mode]}.`);
        }
    },

    // Comando: Ajuda
    help: {
        description: "Mostra a lista de comandos ou ajuda especifica.",
        usage: "Mostra a lista de todos os comandos.\n" +
               "Para ver detalhes de um comando especifico, digite o nome dele.\n\n" +
               "Uso: .help\n" +
               "Uso: .help roll",
        run: (params) => {
            // Caso 1: Ajuda Específica (.help roll)
            if (params.length > 0) {
                // Remove o prefixo caso o usuário tenha digitado .help .roll
                const cmdName = params[0].toLowerCase().replace(config.prefix, "");
                const cmd = getCommand(cmdName);

                if (cmd) {
                    let msg = `=== Ajuda: ${config.prefix}${cmdName} ===\n`;
                    msg += `${cmd.description}\n\n`;
                    msg += `[Como Usar]\n${cmd.usage}`;
                    localMessage(msg);
                } else {
                    localMessage(`Comando '${cmdName}' nao encontrado.`);
                }
                return;
            }

            // Caso 2: Lista Geral (.help)
            let msg = "--- Comandos Disponiveis ---\n";
            msg += `Dica: Use ${config.prefix}help <comando> para detalhes.\n\n`;
            Object.keys(commands).forEach(cmd => {
                msg += `${config.prefix}${cmd}: ${commands[cmd].description}\n`;
            });
            localMessage(msg);
        }
    }
};

/** Busca so comandos definidos acima (evita nomes como "constructor"). */
function getCommand(name) {
    return Object.prototype.hasOwnProperty.call(commands, name) ? commands[name] : null;
}

/** true se a linha e um destes comandos (roda local, nao vai ao chat como texto). */
export function isCommand(line) {
    const text = String(line).trim();
    if (!text.startsWith(config.prefix)) return false;
    const name = (text.slice(config.prefix.length).trim().split(/ +/)[0] || "").toLowerCase();
    return !!getCommand(name);
}

/**
 * Chamado pelo UITweaks para cada linha que o usuario vai enviar.
 * Retorna true se a linha era um comando (e portanto NAO deve ir ao chat).
 * Linhas como ".reply 123456 ..." ou ".embed <url>" nao sao comandos e seguem normalmente.
 */
function handleOutgoing(line) {
    const text = String(line).trim();
    if (!text.startsWith(config.prefix)) return false;

    const args = text.slice(config.prefix.length).trim().split(/ +/);
    const commandName = (args.shift() || "").toLowerCase();
    const cmd = getCommand(commandName);
    if (!cmd) return false;

    try {
        cmd.run(args);
    } catch (e) {
        console.error(`[ChatCommands] Erro no comando ${commandName}:`, e);
        localMessage("Erro ao executar o comando.");
    }
    return true;
}

/** ---------------------------
 * Inicialização
 * -------------------------- */
let initialized = false;

function init() {
    if (initialized) return;
    initialized = true;

    console.log("[ChatCommands] Inicializando...");

    setTimeout(() => {
        localMessage(`Modulo de Comandos carregado. Use ${config.prefix}help`);
    }, 1000);
}

export default {
    init,
    handleOutgoing
};
