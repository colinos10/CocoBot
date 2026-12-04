import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChatInputCommandInteraction,
  AutocompleteInteraction,
  MessageFlags,
} from 'discord.js';
import { Command } from '../../types.js';
import { fetchRecentCampaigns, publishCampaignByMessageId, replayLastCampaign, parseCampaign, updateAllAnnouncements } from '../../events/igCampaigns.js';

// /campagne : publie manuellement une campagne Instant Gaming déjà acceptée
//  - sans option         → la plus récente
//  - jeu (autocomplétion) → choisis parmi les campagnes récentes du salon source
//  - message             → ID ou lien d'un message précis du bot IG
//  - action              → publier (défaut), mettre à jour l'annonce existante, ou tout mettre à jour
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
    )
    .addStringOption(opt =>
      opt
        .setName('action')
        .setDescription('Publier une nouvelle annonce ou mettre à jour celles déjà postées')
        .setRequired(false)
        .addChoices(
          { name: '📢 Publier (par défaut)', value: 'publier' },
          { name: '🔄 Mettre à jour l\'annonce de ce jeu', value: 'maj' },
          { name: '🔄 Mettre à jour toutes les annonces', value: 'maj_tout' }
        )
    ),

  async autocomplete(interaction: AutocompleteInteraction) {
    const typed = interaction.options.getFocused().toLowerCase();
    const campaigns = await fetchRecentCampaigns(interaction.client);

    const seen = new Set<string>();
    const choices = [];
    for (const m of campaigns) {
      const title = parseCampaign(m)?.title;
      if (!title) continue;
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

    const action = interaction.options.getString('action') ?? 'publier';

    if (action === 'maj_tout') {
      await interaction.editReply(await updateAllAnnouncements(interaction.client));
      return;
    }
    const update = action === 'maj';

    const fromMenu = interaction.options.getString('jeu');
    const raw = interaction.options.getString('message');

    // Accepte un ID seul ou un lien du type https://discord.com/channels/serveur/salon/message
    const messageId = raw?.match(/(\d{17,20})\s*$/)?.[1] ?? (fromMenu && /^\d{17,20}$/.test(fromMenu) ? fromMenu : null);

    if ((raw || fromMenu) && !messageId) {
      await interaction.editReply('❌ Choisis un jeu dans la liste proposée, ou colle un ID / lien de message valide.');
      return;
    }

    const result = messageId
      ? await publishCampaignByMessageId(interaction.client, messageId, update)
      : await replayLastCampaign(interaction.client, update);

    await interaction.editReply(result);
  },
};
