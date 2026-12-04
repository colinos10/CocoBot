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

/** Convertit les composants discord.js en objets bruts de l'API (plus simples à parcourir) */
function rawComponents(message: Message): any[] {
  return (message.components as any[]).map(c => (typeof c?.toJSON === 'function' ? c.toJSON() : c?.data ?? c));
}

/**
 * Parcourt récursivement les composants d'un message.
 * Gère les anciens messages (lignes de boutons) ET les "Components V2"
 * (conteneurs, sections, blocs de texte, galeries d'images) qu'utilise le bot IG.
 */
function walkComponents(nodes: any[], out: { texts: string[]; images: string[]; links: string[] }) {
  for (const n of nodes ?? []) {
    if (!n) continue;
    if (typeof n.content === 'string') out.texts.push(n.content);            // Text Display
    if (n.media?.url) out.images.push(n.media.url);                         // Thumbnail
    if (Array.isArray(n.items)) {                                            // Media Gallery
      for (const it of n.items) if (it?.media?.url) out.images.push(it.media.url);
    }
    if (typeof n.url === 'string') out.links.push(n.url);                    // Bouton-lien
    if (n.accessory) walkComponents([n.accessory], out);                     // Section → accessoire
    if (Array.isArray(n.components)) walkComponents(n.components, out);      // Conteneur / ligne
  }
}

const MD_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/;

function cleanLine(line: string): string {
  return line
    .replace(/^#{1,3}\s*/, '')          // titres markdown
    .replace(/<@&?\d+>/g, '')           // mentions
    .replace(/\*\*|__|~~/g, '')         // gras / souligné / barré
    .replace(/\s+/g, ' ')               // espaces insécables (fréquents en français) → espaces
    .trim();
}

/**
 * Lecture d'une campagne à partir de blocs de texte markdown
 * (Components V2, ou embed dont le titre est écrit dans la description en "## [Jeu](lien)")
 */
function parseTextBlocks(out: { texts: string[]; images: string[]; links: string[] }): CampaignData | null {
  const lines = out.texts
    .join('\n')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  // Titre : la première ligne qui contient un lien markdown, sinon le premier titre "#",
  // en ignorant les lignes génériques ("Nouvelle campagne", mentions…)
  const isGeneric = (l: string) => /campagne|instant gaming|^<@&?\d+>$/i.test(cleanLine(l)) || cleanLine(l) === '';
  let titleIdx = lines.findIndex(l => MD_LINK_RE.test(l) && !isGeneric(l.replace(MD_LINK_RE, '$1')));
  if (titleIdx === -1) titleIdx = lines.findIndex(l => /^#{1,3}\s/.test(l) && !isGeneric(l));
  if (titleIdx === -1) titleIdx = lines.findIndex(l => !isGeneric(l));
  if (titleIdx === -1) return null;

  const titleLine = lines[titleIdx];
  const linkMatch = titleLine.match(MD_LINK_RE);
  const title = cleanLine(linkMatch ? linkMatch[1] : titleLine);
  if (!title) return null;

  // Lien du bouton « Acheter » en priorité (il contient le suivi de la campagne), sinon celui du titre
  let url: string | null = out.links.find(l => /instant-gaming\.com/i.test(l)) ?? linkMatch?.[2] ?? null;

  // Prix : on cherche la valeur sur la ligne du libellé ou juste après
  let price: string | null = null;
  let standardPrice: string | null = null;
  let discount: string | null = null;
  const descLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    if (i === titleIdx) continue;
    const plain = cleanLine(lines[i]);
    const low = plain.toLowerCase();
    const sameOrNext = (plain.match(/\d/) ? plain : cleanLine(lines[i + 1] ?? ''));

    if (/standard|normal|habituel|origin|avant|ancien|barr|regular/.test(low) && /prix|price/.test(low)) {
      standardPrice = sameOrNext.match(PRICE_RE)?.[0] ?? standardPrice;
      if (!plain.match(/\d/)) i++;
    } else if (/^(notre )?prix|our price|^price/.test(low)) {
      price = price ?? sameOrNext.match(PRICE_RE)?.[0] ?? null; // on garde le 1er prix trouvé
      discount = sameOrNext.match(DISCOUNT_RE)?.[0]?.replace(/\s/g, '') ?? discount;
      if (!plain.match(/\d/)) i++;
    } else if (i > titleIdx && !isGeneric(lines[i]) && !PRICE_RE.test(plain)) {
      descLines.push(lines[i].replace(/^#{1,3}\s*/, ''));
    }
  }

  // Sécurité : le prix IG est forcément le plus bas des deux
  const toNum = (p: string | null) => (p ? parseFloat(p.replace(',', '.')) : NaN);
  if (price && standardPrice && toNum(price) > toNum(standardPrice)) {
    [price, standardPrice] = [standardPrice, price];
  }
  // Si un seul prix a été lu mais qu'il y en a deux dans le texte, on les répartit
  if (!standardPrice) {
    const all = [...out.texts.join('\n').matchAll(/(\d+(?:[.,]\d{1,2})?)\s*€/g)].map(m => m[0].replace(/\s/g, ''));
    const uniq = [...new Set(all)].sort((a, b) => toNum(a) - toNum(b));
    if (uniq.length >= 2) {
      price = uniq[0];
      standardPrice = uniq[uniq.length - 1];
    }
  }

  if (!url) url = out.links.find(l => /instant-gaming\.com/i.test(l)) ?? null;
  if (!url) url = out.texts.join(' ').match(/https?:\/\/\S*instant-gaming\.com[^\s)]*/i)?.[0] ?? null;

  return {
    title,
    description: descLines.join('\n') || null,
    url,
    image: out.images[0] ?? null,
    price,
    standardPrice,
    discount,
  };
}

/** Extrait les infos de la campagne depuis le message du bot IG (embed OU Components V2) */
export function parseCampaign(message: Message): CampaignData | null {
  // 1) Ancien format : embed
  const embed =
    message.embeds.find(e => e.image?.url || e.url) ??
    message.embeds.find(e => e.title) ??
    null;

  if (!embed?.title) {
    // 2) Embed sans titre (titre écrit dans la description) ou Components V2 :
    //    on rassemble tout le texte, les images et les liens, puis on lit le markdown
    const out = { texts: [] as string[], images: [] as string[], links: [] as string[] };
    for (const e of message.embeds) {
      if (e.author?.name) out.texts.push(e.author.url ? `[${e.author.name}](${e.author.url})` : e.author.name);
      if (e.description) out.texts.push(e.description);
      for (const f of e.fields) out.texts.push(`${f.name}\n${f.value}`);
      if (e.image?.url) out.images.push(e.image.url);
      if (e.thumbnail?.url) out.images.push(e.thumbnail.url);
      if (e.url) out.links.push(e.url);
    }
    walkComponents(rawComponents(message), out);
    return parseTextBlocks(out);
  }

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

  let url = embed.url ?? null;
  if (!url) {
    const out = { texts: [] as string[], images: [] as string[], links: [] as string[] };
    walkComponents(rawComponents(message), out);
    url = out.links.find(l => /instant-gaming\.com/i.test(l)) ?? null;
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

/** Aperçu brut d'un message, pour comprendre un format inconnu */
export function debugDump(message: Message): string {
  const raw = JSON.stringify({
    embeds: message.embeds.map(e => e.toJSON()),
    components: rawComponents(message),
  });
  return raw.length > 1500 ? raw.slice(0, 1500) + '…' : raw;
}

const ANNOUNCE_PREFIX = '🎮 ';

/** Construit l'embed + le bouton de l'annonce */
function buildAnnouncement(data: CampaignData) {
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
    .setTitle(`${ANNOUNCE_PREFIX}${data.title}`)
    .setURL(link)
    .setDescription(
      (data.description ? `${data.description.slice(0, 1500)}\n\n` : '') +
        (priceLine ? `💸 ${priceLine}\n\n` : '') +
        `🛒 **[Acheter le jeu au meilleur prix](${link})**`
    )
    .setFooter({ text: 'Acheter via ce lien soutient le serveur 💜' })
    .setTimestamp();

  if (data.image) embed.setImage(data.image);

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel('Acheter sur Instant Gaming')
      .setEmoji('🛒')
      .setURL(link)
  );

  return { embeds: [embed], components: [row] };
}

async function getAnnounceChannel(client: Client): Promise<any | null> {
  const { announceChannelId } = cfg();
  const channel = await client.channels.fetch(announceChannelId).catch(() => null);
  if (!channel || !channel.isTextBased() || !('send' in channel)) {
    console.error(`❌ [IG] Salon d'annonces ${announceChannelId} introuvable ou inaccessible`);
    return null;
  }
  return channel;
}

/** Construit et envoie la belle annonce dans le salon dédié */
export async function announceCampaign(client: Client, data: CampaignData): Promise<boolean> {
  const { roleId } = cfg();
  const channel = await getAnnounceChannel(client);
  if (!channel) return false;

  await channel.send({
    content: roleId ? `<@&${roleId}>` : undefined,
    ...buildAnnouncement(data),
    allowedMentions: roleId ? { roles: [roleId] } : { parse: [] },
  });

  console.log(`✅ [IG] Campagne annoncée : ${data.title}`);
  return true;
}

/** Annonces déjà publiées par CocoBot dans le salon d'annonces (les plus récentes d'abord) */
async function fetchOwnAnnouncements(client: Client): Promise<Message[]> {
  const channel = await getAnnounceChannel(client);
  if (!channel) return [];
  const messages = await channel.messages.fetch({ limit: 100 }).catch(() => null);
  if (!messages) return [];
  return [...messages.values()].filter(
    (m: Message) => m.author.id === client.user?.id && m.embeds[0]?.title?.startsWith(ANNOUNCE_PREFIX)
  );
}

const announceTitle = (m: Message) => (m.embeds[0]?.title ?? '').slice(ANNOUNCE_PREFIX.length).trim().toLowerCase();

/**
 * Met à jour l'annonce existante d'un jeu (prix, texte, image, lien) sans la republier.
 * Renvoie false si aucune annonce de ce jeu n'a été trouvée.
 */
export async function updateAnnouncement(client: Client, data: CampaignData): Promise<boolean> {
  const own = await fetchOwnAnnouncements(client);
  const target = own.find(m => announceTitle(m) === data.title.toLowerCase());
  if (!target) return false;

  const payload = buildAnnouncement(data);
  // On garde l'heure de publication d'origine
  payload.embeds[0].setTimestamp(target.embeds[0]?.timestamp ? new Date(target.embeds[0].timestamp) : null);
  await target.edit(payload);
  console.log(`🔄 [IG] Annonce mise à jour : ${data.title}`);
  return true;
}

/**
 * Met à jour toutes les annonces récentes à partir des campagnes du salon source.
 */
export async function updateAllAnnouncements(client: Client): Promise<string> {
  const own = await fetchOwnAnnouncements(client);
  if (own.length === 0) return '❌ Aucune annonce de CocoBot trouvée dans les 100 derniers messages du salon d\'annonces.';

  const campaigns = await fetchRecentCampaigns(client, 100);
  // Campagne la plus récente pour chaque jeu
  const byTitle = new Map<string, CampaignData>();
  for (const m of campaigns) {
    const d = parseCampaign(m);
    if (d && !byTitle.has(d.title.toLowerCase())) byTitle.set(d.title.toLowerCase(), d);
  }

  let updated = 0;
  const missing: string[] = [];
  const done = new Set<string>();
  for (const ann of own) {
    const key = announceTitle(ann);
    if (done.has(key)) continue; // une seule mise à jour par jeu (la plus récente)
    done.add(key);
    const data = byTitle.get(key);
    if (!data) {
      missing.push(ann.embeds[0]?.title ?? key);
      continue;
    }
    try {
      const payload = buildAnnouncement(data);
      payload.embeds[0].setTimestamp(ann.embeds[0]?.timestamp ? new Date(ann.embeds[0].timestamp) : null);
      await ann.edit(payload);
      updated++;
    } catch (err) {
      console.error('❌ [IG] Mise à jour impossible :', err);
    }
  }

  return (
    `🔄 **${updated}** annonce(s) mise(s) à jour.` +
    (missing.length ? `\n⚠️ Campagne d'origine introuvable pour : ${missing.join(', ')}` : '')
  );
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
      `webhookId: ${msg.webhookId ?? 'aucun'}, applicationId: ${msg.applicationId ?? 'aucun'}, embeds: ${msg.embeds.length}, composants: ${msg.components.length}`
  );

  if (!isFromInstantGaming(msg)) {
    console.log('↪️ [IG] Ignoré : ce message ne vient pas d\'Instant Gaming');
    return;
  }
  const data = parseCampaign(msg);
  if (!data) {
    console.log('↪️ [IG] Campagne illisible (peut-être complétée par une édition) :', debugDump(msg));
    return;
  }

  if (isDuplicate(data.title.toLowerCase())) {
    // Déjà annoncée récemment : si le bot IG a modifié sa campagne, on répercute la modif
    await updateAnnouncement(client, data).catch(err => console.error('❌ [IG] Mise à jour impossible :', err));
    return;
  }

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
  return [...messages.values()].filter(m => isFromInstantGaming(m) && parseCampaign(m) !== null);
}

/** Publie une campagne précise (par ID de message) du salon source */
export async function publishCampaignByMessageId(client: Client, messageId: string, update = false): Promise<string> {
  const { sourceChannelId } = cfg();
  const source = await client.channels.fetch(sourceChannelId).catch(() => null);
  if (!source || !source.isTextBased()) {
    return `❌ CocoBot ne voit pas le salon source <#${sourceChannelId}>.`;
  }
  const msg = await source.messages.fetch(messageId).catch(() => null);
  if (!msg) return '❌ Message introuvable dans le salon source (vérifie l\'ID ou le lien).';

  const data = parseCampaign(msg);
  if (!data) return '❌ Ce message ne contient pas de campagne lisible. Aperçu technique à envoyer à Claude :\n```' + debugDump(msg) + '```';

  try {
    if (update) {
      if (await updateAnnouncement(client, data)) return `🔄 L'annonce « ${data.title} » a été mise à jour !`;
      // Pas d'annonce existante → on publie normalement
    }
    const ok = await announceCampaign(client, data);
    if (ok) alreadyAnnounced.set(data.title.toLowerCase(), Date.now());
    return ok
      ? `✅ « ${data.title} » publiée dans le salon d'annonces !${update ? ' (aucune annonce existante à mettre à jour)' : ''}`
      : '❌ Le salon d\'annonces est introuvable ou CocoBot n\'y a pas accès.';
  } catch (err: any) {
    return `❌ Envoi refusé dans le salon d'annonces : ${err?.message ?? err}`;
  }
}

/** Reprend la dernière campagne IG du salon source et la republie (pour /testcampagne) */

export async function replayLastCampaign(client: Client, update = false): Promise<string> {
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

  const last = messages.find(m => isFromInstantGaming(m) && parseCampaign(m) !== null);
  if (!last) return '❌ Aucune campagne d\'Instant Gaming lisible dans les 30 derniers messages du salon source.';
  return publishCampaignByMessageId(client, last.id, update);
}

export function registerIgCampaignEvents(client: Client) {
  client.on(Events.MessageCreate, msg => void handleIgMessage(client, msg));
  client.on(Events.MessageUpdate, (_old, msg) => void handleIgMessage(client, msg));
  console.log('✅ Relais des campagnes Instant Gaming activé');
}
