import {
  ChannelType,
  ChatInputCommandInteraction,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextChannel,
} from 'discord.js';
import { Command } from '../../types.js';
import { buildEditionEmbed, getChasseData, saveChasseData, sortedEditions } from '../../utils/chasseData.js';

export const command: Command = {
  data: new SlashCommandBuilder()
    .setName('chasse-salons')
    .setDescription('Choisir les salons de la chasse du tchat (classement en direct et archives)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addChannelOption(option =>
      option
        .setName('direct')
        .setDescription('Salon du classement en direct (un message mis à jour pendant la fête)')
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(false),
    )
    .addChannelOption(option =>
      option
        .setName('archives')
        .setDescription('Salon où poster le classement final de chaque fête')
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(false),
    ),

  async execute(interaction: ChatInputCommandInteraction) {
    if (!interaction.guildId) {
      await interaction.reply({ content: '❌ À utiliser sur un serveur.', ephemeral: true });
      return;
    }

    const direct = interaction.options.getChannel('direct');
    const archives = interaction.options.getChannel('archives');
    const db = getChasseData();
    const config = (db.config[interaction.guildId] ??= {});

    if (!direct && !archives) {
      const show = (id?: string) => (id ? `<#${id}>` : '❌ *non configuré*');
      await interaction.reply({
        content: `📍 **Direct :** ${show(config.liveChannelId)}\n📚 **Archives :** ${show(config.archiveChannelId)}`,
        ephemeral: true,
      });
      return;
    }

    await interaction.deferReply({ ephemeral: true });

    if (direct) config.liveChannelId = direct.id;
    if (archives) config.archiveChannelId = archives.id;
    saveChasseData(db);

    // Nouveau salon d'archives : on y poste les éditions terminées qui n'y sont pas encore.
    let posted = 0;
    if (archives) {
      const channel = await interaction.client.channels.fetch(archives.id).catch(() => null);
      if (channel instanceof TextChannel) {
        const fresh = getChasseData();
        const finals = sortedEditions(fresh).filter(e => e.status === 'final' && !e.archived?.[interaction.guildId!]).reverse();
        for (const edition of finals) {
          try {
            const message = await channel.send({ embeds: [buildEditionEmbed(edition)], allowedMentions: { parse: [] } });
            edition.archived ??= {};
            edition.archived[interaction.guildId] = { channelId: channel.id, messageId: message.id };
            posted++;
          } catch (err) {
            console.warn('⚠️ [Chasse] Archive non postée :', err);
          }
        }
        saveChasseData(fresh);
      }
    }

    await interaction.editReply({
      content:
        '✅ Salons de la chasse enregistrés.' +
        (direct ? `\n📍 Direct : <#${direct.id}> (le message apparaîtra au prochain envoi de Streamer.bot)` : '') +
        (archives ? `\n📚 Archives : <#${archives.id}>${posted ? ` · ${posted} édition(s) postée(s)` : ''}` : ''),
    });
  },
};
