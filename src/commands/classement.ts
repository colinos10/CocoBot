import { ChatInputCommandInteraction, SlashCommandBuilder } from 'discord.js';
import { Command } from '../types.js';
import { Saison, buildEditionEmbed, getChasseData, sortedEditions } from '../utils/chasseData.js';

export const command: Command = {
  data: new SlashCommandBuilder()
    .setName('classement')
    .setDescription('Classement de la chasse du tchat (en cours, ou d\'une fête au choix)')
    .addStringOption(option =>
      option
        .setName('fete')
        .setDescription('Fête à afficher (par défaut : la chasse en cours, sinon la dernière)')
        .setRequired(false)
        .addChoices(
          { name: '🎃 Halloween', value: 'halloween' },
          { name: '🎄 Noël', value: 'noel' },
          { name: '🐰 Pâques', value: 'paques' },
        ),
    )
    .addIntegerOption(option =>
      option
        .setName('annee')
        .setDescription('Année (par défaut : la plus récente)')
        .setMinValue(2020)
        .setMaxValue(2100)
        .setRequired(false),
    ),

  async execute(interaction: ChatInputCommandInteraction) {
    const fete = interaction.options.getString('fete') as Saison | null;
    const annee = interaction.options.getInteger('annee');

    // Éditions de la plus récente à la plus ancienne, filtrées selon les options.
    const editions = sortedEditions(getChasseData())
      .filter(e => !fete || e.season === fete)
      .filter(e => !annee || e.year === annee);

    // Sans option : l'édition en cours en priorité, sinon la plus récente.
    const edition = (!fete && !annee ? editions.find(e => e.status === 'live') : undefined) ?? editions[0];

    if (!edition) {
      await interaction.reply({
        content: fete || annee
          ? '📭 Aucun classement pour cette fête ou cette année. Essaie `/archives` pour voir les éditions disponibles.'
          : '📭 Aucun classement reçu pour le moment.',
        ephemeral: true,
      });
      return;
    }

    await interaction.reply({ embeds: [buildEditionEmbed(edition)], allowedMentions: { parse: [] } });
  },
};
