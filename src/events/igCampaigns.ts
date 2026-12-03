import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  EmbedBuilder,
  Events,
  Message,
  PartialMessage,
} from 'discord.js';

/**
 * 🎮 Relais des campagnes Instant Gaming
 * Le bot IG poste la campagne dans un salon "source" → CocoBot la republie
 * dans le salon d'annonces avec un visuel propre et ton lien partenaire.
 *
 * Variables .env (toutes optionnelles, valeurs par défaut ci-dessous) :
 *   IG_CAMPAIGN_SOURCE_CHANNEL_ID  salon où le bot IG poste
 *   IG_ANNOUNCE_CHANNEL_ID         salon d'annonces de CocoBot
 *   IG_AFFILIATE_REF               ton code partenaire (paramètre igr=)
 *   IG_BOT_ID                      ID du bot Instant Gaming (filtre)
 *   IG_ANNOUNCE_ROLE_ID            rôle à mentionner (optionnel)
 */

// Lecture "paresseuse" du .env : évite le bug des variables lues avant dotenv.config()
const cfg = () => ({
  sourceChannelId: process.env.IG_CAMPAIGN_SOURCE_CHANNEL_ID || '1552703113528344636',
  announceChannelId: process.env.IG_ANNOUNCE_CHANNEL_ID || '1196453332022206544',
  affiliateRef: process.env.IG_AFFILIATE_REF || 'colinos10',
  igBotId: process.env.IG_BOT_ID || '1251219577656840202',
  roleId: process.env.IG_ANNOUNCE_ROLE_ID || null,
});

const IG_ORANGE = 0xff5400;

export interface CampaignData {
  title: string;
  description: string | null;
  url: string | null;
  image: string | null;
  price: string | null;
  standardPrice: string | null;
  discount: string | null;
}

// Anti-doublon (le bot IG peut poster puis éditer son message)
const alreadyAnnounced = new Map<string, number>();
const DEDUPE_MS = 6 * 60 * 60 * 1000; // 6 h

function isDuplicate(key: string): boolean {
  const now = Date.now();
  for (const [k, t] of alreadyAnnounced) if (now - t > DEDUPE_MS) alreadyAnnounced.delete(k);
  if (alreadyAnnounced.has(key)) return true;
  alreadyAnnounced.set(key, now);
  return false;
}

/** Ajoute (ou remplace) ton code partenaire dans un lien Instant Gaming */
export function withAffiliate(rawUrl: string | null, title: string): string {
  const { affiliateRef } = cfg();
  try {
    if (rawUrl && /instant-gaming\.com/i.test(rawUrl)) {
      const url = new URL(rawUrl);
      url.searchParams.set('igr', affiliateRef);
      return url.toString();
    }
  } catch {
    /* lien invalide → on retombe sur la recherche */
  }
  return `https://www.instant-gaming.com/fr/rechercher/?q=${encodeURIComponent(title)}&igr=${affiliateRef}`;
}

const PRICE_RE = /(\d+(?:[.,]\d{1,2})?)\s*€/;
const DISCOUNT_RE = /-\s?\d{1,3}\s?%/;

/** Extrait les infos de la campagne depuis le message du bot IG */
export function parseCampaign(message: Message): CampaignData | null {
  // On prend l'embed qui contient le jeu (celui avec une image ou un lien)
  const embed =
    message.embeds.find(e => e.image?.url || e.url) ??
    message.embeds.find(e => e.title) ??
    null;
  if (!embed?.title) return null;

  let price: string | null = null;
  let standardPrice: string | null = null;
  let discount: string | null = null;

  for (const f of embed.fields) {
    const name = f.name.toLowerCase();
    const val = f.value.replace(/\*/g, '');
    if (name.includes('standard')) {
      standardPrice = val.match(PRICE_RE)?.[0] ?? null;
    } else if (name.includes('prix') || name.includes('price')) {
      price = val.match(PRICE_RE)?.[0] ?? null;
      discount = val.match(DISCOUNT_RE)?.[0]?.replace(/\s/g, '') ?? discount;
    }
  }

  // Lien : celui de l'embed, sinon un bouton-lien, sinon un lien dans le texte
  let url = embed.url ?? null;
  if (!url) {
    for (const row of message.components as any[]) {
      for (const c of row.components ?? []) {
        if (c.url && /instant-gaming\.com/i.test(c.url)) url = c.url;
      }
    }
  }
  if (!url) url = message.content.match(/https?:\/\/\S*instant-gaming\.com\S*/i)?.[0] ?? null;

  return {
    title: embed.title,
    description: embed.description ?? null,
    url,
    image: embed.image?.url ?? embed.thumbnail?.url ?? null,
    price,
    standardPrice,
    discount,
  };
}

/** Construit et envoie la belle annonce dans le salon dédié */
export async function announceCampaign(client: Client, data: CampaignData): Promise<boolean> {
  const { announceChannelId, roleId } = cfg();
  const channel = await client.channels.fetch(announceChannelId).catch(() => null);
  if (!channel || !channel.isTextBased() || !('send' in channel)) {
    console.error(`❌ [IG] Salon d'annonces ${announceChannelId} introuvable ou inaccessible`);
    return false;
  }

  const link = withAffiliate(data.url, data.title);

  // Ligne de prix : ~~35€~~ ➜ 22.49€  (-36%)
  let priceLine = '';
  if (data.price) {
    priceLine = data.standardPrice
      ? `~~${data.standardPrice}~~ ➜ **${data.price}**`
      : `**${data.price}**`;
    if (data.discount) priceLine += `  \`${data.discount}\``;
  }

  const embed = new EmbedBuilder()
    .setColor(IG_ORANGE)
    .setAuthor({ name: 'Instant Gaming • Bon plan du moment' })
    .setTitle(`🎮 ${data.title}`)
    .setURL(link)
    .setDescription(
      (data.description ? `${data.description.slice(0, 1500)}\n\n` : '') +
        (priceLine ? `💸 ${priceLine}\n\n` : '') +
        `🛒 **[Acheter le jeu au meilleur prix](${link})**`
    )
    .setFooter({ text: 'Acheter via ce lien soutient le serveur 💜' })
    .setTimestamp();

  if (data.image) embed.setImage(data.image);
  if (data.price) embed.addFields({ name: '💰 Prix IG', value: `**${data.price}**`, inline: true });
  if (data.standardPrice) embed.addFields({ name: '🏷️ Prix standard', value: `~~${data.standardPrice}~~`, inline: true });
  if (data.discount) embed.addFields({ name: '📉 Réduction', value: `**${data.discount}**`, inline: true });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel('Acheter sur Instant Gaming')
      .setEmoji('🛒')
      .setURL(link)
  );

  await channel.send({
    content: roleId ? `<@&${roleId}>` : undefined,
    embeds: [embed],
    components: [row],
    allowedMentions: roleId ? { roles: [roleId] } : { parse: [] },
  });

  console.log(`✅ [IG] Campagne annoncée : ${data.title}`);
  return true;
}

/** Le message vient-il d'Instant Gaming ? (bot, webhook ou application) */
export function isFromInstantGaming(msg: Message): boolean {
  const { igBotId } = cfg();
  return (
    msg.author.id === igBotId ||
    msg.applicationId === igBotId ||
    // Le bot IG peut poster via un webhook : l'auteur est alors le webhook, pas le bot
    (!!msg.webhookId && /instant\s*gaming/i.test(msg.author.username)) ||
    (msg.author.bot && /instant\s*gaming/i.test(msg.author.username))
  );
}

async function handleIgMessage(client: Client, message: Message | PartialMessage) {
  const { sourceChannelId } = cfg();
  if (message.channelId !== sourceChannelId) return;

  if (message.partial) {
    const full = await message.fetch().catch(() => null);
    if (!full) return;
    message = full;
  }
  const msg = message as Message;

  // 🔍 Log de diagnostic : affiché pour chaque message du salon source
  console.log(
    `🔍 [IG] Message reçu dans le salon source — auteur: ${msg.author.username} (${msg.author.id}), ` +
      `webhookId: ${msg.webhookId ?? 'aucun'}, applicationId: ${msg.applicationId ?? 'aucun'}, embeds: ${msg.embeds.length}`
  );

  if (!isFromInstantGaming(msg)) {
    console.log('↪️ [IG] Ignoré : ce message ne vient pas d\'Instant Gaming');
    return;
  }
  if (msg.embeds.length === 0) {
    console.log('↪️ [IG] Pas encore d\'embed (il arrivera peut-être via une édition)');
    return;
  }

  const data = parseCampaign(msg);
  if (!data) {
    console.log('↪️ [IG] Embed sans titre, impossible de lire la campagne');
    return;
  }

  if (isDuplicate(data.title.toLowerCase())) return;

  try {
    await announceCampaign(client, data);
  } catch (err) {
    console.error('❌ [IG] Erreur lors de l\'annonce de la campagne :', err);
    alreadyAnnounced.delete(data.title.toLowerCase()); // on réessaiera
  }
}

/** Liste les campagnes IG récentes du salon source (les plus récentes d'abord) */
export async function fetchRecentCampaigns(client: Client, limit = 50): Promise<Message[]> {
  const { sourceChannelId } = cfg();
  const source = await client.channels.fetch(sourceChannelId).catch(() => null);
  if (!source || !source.isTextBased()) return [];
  const messages = await source.messages.fetch({ limit }).catch(() => null);
  if (!messages) return [];
  return [...messages.values()].filter(m => isFromInstantGaming(m) && m.embeds.some(e => e.title));
}

/** Publie une campagne précise (par ID de message) du salon source */
export async function publishCampaignByMessageId(client: Client, messageId: string): Promise<string> {
  const { sourceChannelId } = cfg();
  const source = await client.channels.fetch(sourceChannelId).catch(() => null);
  if (!source || !source.isTextBased()) {
    return `❌ CocoBot ne voit pas le salon source <#${sourceChannelId}>.`;
  }
  const msg = await source.messages.fetch(messageId).catch(() => null);
  if (!msg) return '❌ Message introuvable dans le salon source (vérifie l\'ID ou le lien).';

  const data = parseCampaign(msg);
  if (!data) return '❌ Ce message ne contient pas de campagne lisible.';

  try {
    const ok = await announceCampaign(client, data);
    if (ok) alreadyAnnounced.set(data.title.toLowerCase(), Date.now());
    return ok
      ? `✅ « ${data.title} » publiée dans le salon d'annonces !`
      : '❌ Le salon d\'annonces est introuvable ou CocoBot n\'y a pas accès.';
  } catch (err: any) {
    return `❌ Envoi refusé dans le salon d'annonces : ${err?.message ?? err}`;
  }
}

/** Reprend la dernière campagne IG du salon source et la republie (pour /testcampagne) */
export async function replayLastCampaign(client: Client): Promise<string> {
  const { sourceChannelId } = cfg();
  const source = await client.channels.fetch(sourceChannelId).catch(err => {
    console.error('❌ [IG] Lecture du salon source impossible :', err);
    return null;
  });
  if (!source || !source.isTextBased()) {
    return `❌ CocoBot ne voit pas le salon source <#${sourceChannelId}> (permission « Voir le salon » / « Voir l'historique »).`;
  }

  const messages = await source.messages.fetch({ limit: 30 }).catch(() => null);
  if (!messages) return '❌ Impossible de lire l\'historique du salon source (permission « Voir les anciens messages »).';

  const last = messages.find(m => isFromInstantGaming(m) && m.embeds.length > 0);
  if (!last) return '❌ Aucun message d\'Instant Gaming trouvé dans les 30 derniers messages du salon source.';

  const data = parseCampaign(last);
  if (!data) return '❌ Message IG trouvé mais son embed n\'a pas de titre.';

  try {
    const ok = await announceCampaign(client, data);
    return ok
      ? `✅ « ${data.title} » republiée dans l'annonce. (auteur IG détecté : ${last.author.id}, webhook : ${last.webhookId ?? 'non'})`
      : '❌ Le salon d\'annonces est introuvable ou CocoBot n\'y a pas accès.';
  } catch (err: any) {
    return `❌ Envoi refusé dans le salon d'annonces : ${err?.message ?? err}`;
  }
}

export function registerIgCampaignEvents(client: Client) {
  client.on(Events.MessageCreate, msg => void handleIgMessage(client, msg));
  client.on(Events.MessageUpdate, (_old, msg) => void handleIgMessage(client, msg));
  console.log('✅ Relais des campagnes Instant Gaming activé');
}
