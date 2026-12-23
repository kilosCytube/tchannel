// src/main.js
import ChatCommands from "./modules/chatCommands.js";
import UITweaks from "./modules/uiTweaks.js";
import ImageUploader from "./modules/imageUploader.js";
import ChatEmbeds from "./modules/chatEmbeds.js";
import ChatId from "./modules/chatId.js";
import ChatReply from "./modules/chatReply.js";
import ChatExtras from "./modules/chatExtras.js";
import ProfileImages from "./modules/profileImages.js";
import DriveLinks from "./modules/driveLinks.js";
import DriveSubs from "./modules/driveSubs.js";
import Settings, { applyEarly } from "./modules/settings.js";
import ModPanel from "./modules/modPanel.js";
import EmotePins from "./modules/emotePins.js";
import PlaylistExtras from "./modules/playlistExtras.js";
import PauseRequest from "./modules/pauseRequest.js";
import Alerts from "./modules/alerts.js";
import ChatPlus from "./modules/chatPlus.js";

applyEarly(); // tema e tamanhos escolhidos no menu, antes de a pagina terminar de montar

window.TChannel = {
    initialized: false,

    init() {
        if (this.initialized) return;
        this.initialized = true;

        console.log("[TChannel] Inicializando sistema modular completo...");

        // Ordem sugerida para evitar conflitos de DOM:
        UITweaks.init();
        DriveLinks.init();     // Links do Google Drive viram midia personalizada (sem userscript)
        DriveSubs.init();      // Legendas que estao dentro dos MKV do Drive
        ChatCommands.init();
        UITweaks.onBeforeSubmit(ChatPlus.beforeSubmit);   // ".editar <id> texto" quando esta editando (antes do reply)
        UITweaks.onBeforeSubmit(ChatReply.beforeSubmit);  // ".reply <id> @nome" na frente da resposta
        UITweaks.onOutgoing(ChatCommands.handleOutgoing); // Comandos rodam no envio
        ImageUploader.init();
        ChatId.init();         // Gera IDs (Importante vir antes do Reply)
        ChatReply.init();      // Usa os IDs para criar botões
        ChatEmbeds.init();
        ChatExtras.init();     // Nao lidas, spoilers, clicar no nome (depois do Reply: ve os destaques)
        ProfileImages.init();  // Fotos de perfil via proxy (protege o IP)
        Settings.init();       // Engrenagem ao lado de "Emote List" (depois do ProfileImages: usa as fotos ja protegidas)
        ModPanel.init();       // Bandeira ao lado da engrenagem, so para moderadores
        EmotePins.init();      // Abas "Todos" / "Fixados" na Emote List
        PlaylistExtras.init(); // Miniaturas e "quem adicionou" na fila, "Meus", historico
        PauseRequest.init();   // Pedir pausa (.pausar) e aviso para o lider
        Alerts.init();         // Enquetes com barras, avisos de eventos, notificacoes (depois da fila)
        ChatPlus.init();       // Editar, previa, mensagens longas, novas abaixo, anti-flood
    }
};

$(document).ready(() => {
    window.TChannel.init();
});
