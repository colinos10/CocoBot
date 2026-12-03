import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChatInputCommandInteraction,
  AutocompleteInteraction,
  MessageFlags,
} from 'discord.js';
import { Command } from '../../types.js';
import { fetchRecentCampaigns, publishCampaignByMessageId, replayLastCampaign } from '../../events/igCampaigns.js';

// /campagne : publie manuellement une campagne Instant Gaming déjà acceptée
//  - sans option         → la plus récente
//  - jeu (autocomplétion) → choisis parmi les campagnes récentes du salon source
//  - message             → ID ou lien d'un message précis du bot IG
export const command: Command = {
  data: new SlashCommandBuilder()
    .setName('campagne')
    .setDescription('Publie une campagne Instant Gaming dans le salon d\'annonces')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption(opt =>
      opt
        .setName('jeu')
        .setDescription('Choisis la campagne (vide = la plus récente)')
        .setAutocomplete(true)
        .setRequired(false)
    )
    .addStringOption(opt =>
      opt
        .setName('message')
        .setDescription('Ou colle l\'ID / le lien du message du bot IG')
        .setRequired(false)
    ),

  async autocomplete(interaction: AutocompleteInteraction) {
    const typed = interaction.options.getFocused().toLowerCase();
    const campaigns = await fetchRecentCampaigns(interaction.client);

    const seen = new Set<string>();
    const choices = [];
    for (const m of campaigns) {
      const title = m.embeds.find(e => e.title)!.title!;
      if (seen.has(title) || !title.toLowerCase().includes(typed)) continue;
      seen.add(title);
      const date = m.createdAt.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });
      choices.push({ name: `${title} (${date})`.slice(0, 100), value: m.id });
      if (choices.length >= 25) break;
    }
    await interaction.respond(choices);
  },

  async execute(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const fromMenu = interaction.options.getString('jeu');
    const raw = interaction.options.getString('message');

    // Accepte un ID seul ou un lien du type https://discord.com/channels/serveur/salon/message
    const messageId = raw?.match(/(\d{17,20})\s*$/)?.[1] ?? (fromMenu && /^\d{17,20}$/.test(fromMenu) ? fromMenu : null);

    if ((raw || fromMenu) && !messageId) {
      await interaction.editReply('❌ Choisis un jeu dans la liste proposée, ou colle un ID / lien de message valide.');
      return;
    }

    const result = messageId
      ? await publishCampaignByMessageId(interaction.client, messageId)
      : await replayLastCampaign(interaction.client);

    await interaction.editReply(result);
  },
};
