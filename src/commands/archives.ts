import { AutocompleteInteraction, ChatInputCommandInteraction, EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { Command } from '../types.js';
import { buildEditionEmbed, editionLabel, getChasseData, sortedEditions } from '../utils/chasseData.js';

export const command: Command = {
  data: new SlashCommandBuilder()
    .setName('archives')
    .setDescription('Classements de la chasse du tchat (Halloween, Noël, Pâques)')
    .addStringOption(option =>
      option
        .setName('edition')
        .setDescription('Édition à afficher (ex. Noël 2026)')
        .setAutocomplete(true)
        .setRequired(false),
    ),

  async autocomplete(interaction: AutocompleteInteraction) {
    const typed = interaction.options.getFocused().toLowerCase();
    const choices = sortedEditions(getChasseData())
      .map(e => ({ name: `${editionLabel(e)}${e.status === 'live' ? ' (en cours)' : ''}`, value: e.key }))
      .filter(c => c.name.toLowerCase().includes(typed) || c.value.includes(typed))
      .slice(0, 25);
    await interaction.respond(choices);
  },

  async execute(interaction: ChatInputCommandInteraction) {
    const db = getChasseData();
    const key = interaction.options.getString('edition');

    if (key) {
      const edition = db.editions[key];
      if (!edition) {
        await interaction.reply({ content: '❌ Cette édition n\'existe pas dans les archives.', ephemeral: true });
        return;
      }
      await interaction.reply({ embeds: [buildEditionEmbed(edition)], allowedMentions: { parse: [] } });
      return;
    }

    const editions = sortedEditions(db);
    if (editions.length === 0) {
      await interaction.reply({ content: '📭 Aucune édition archivée pour le moment.', ephemeral: true });
      return;
    }

    const lines = editions.map(e => {
      const winner = e.players[0];
      const podium = winner ? ` — 🥇 ${winner.name} (${winner.score.toLocaleString('fr-FR')})` : '';
      return `${editionLabel(e)}${e.status === 'live' ? ' 🔴 en cours' : ''}${podium}`;
    });

    const embed = new EmbedBuilder()
      .setColor(0x5865F2)
      .setTitle('📚 Archives de la chasse du tchat')
      .setDescription(lines.join('\n').slice(0, 4000))
      .setFooter({ text: 'Utilise /archives edition:<édition> pour voir un classement complet' });

    await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
  },
};
