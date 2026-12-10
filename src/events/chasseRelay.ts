import { Client, TextChannel } from 'discord.js';
import express from 'express';
import { app } from '../utils/httpServer.js';
import {
  ChasseEdition,
  ChassePlayer,
  SAISONS,
  Saison,
  buildEditionEmbed,
  editionKey,
  getChasseData,
  saveChasseData,
} from '../utils/chasseData.js';

/**
 * 🎁 Relais de la chasse du tchat : Streamer.bot (sur le PC du stream) envoie ici
 * le classement de l'édition en cours (status "live") ou le classement final ("final").
 *
 *   POST https://cocobot.ecloudserv.fr/chasse
 *   Authorization: Bearer <CHASSE_SECRET, ou RELAY_SECRET s'il n'est pas défini>
 *   { "season": "noel", "year": 2026, "status": "live", "totalPlayers": 12,
 *     "players": [ { "name": "Pseudo", "platform": "twitch", "score": 42 }, ... ] }
 */

const MAX_PLAYERS = 25;

function parsePayload(body: unknown): Omit<ChasseEdition, 'key' | 'updatedAt' | 'live' | 'archived'> | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;

  const season = typeof b.season === 'string' ? (b.season.toLowerCase() as Saison) : null;
  if (!season || !SAISONS.includes(season)) return null;
  if (!Number.isInteger(b.year) || (b.year as number) < 2020 || (b.year as number) > 2100) return null;
  if (b.status !== 'live' && b.status !== 'final') return null;
  if (!Array.isArray(b.players) || b.players.length > 200) return null;

  const players: ChassePlayer[] = [];
  for (const raw of b.players) {
    if (!raw || typeof raw !== 'object') return null;
    const p = raw as Record<string, unknown>;
    if (typeof p.name !== 'string' || !p.name.trim()) return null;
    if (!Number.isSafeInteger(p.score) || (p.score as number) < 0) return null;
    players.push({
      name: p.name.replace(/[\r\n]+/g, ' ').trim().slice(0, 50),
      platform: p.platform === 'kick' ? 'kick' : 'twitch',
      score: p.score as number,
    });
  }
  players.sort((x, y) => y.score - x.score);

  const total = Number.isSafeInteger(b.totalPlayers) && (b.totalPlayers as number) >= players.length
    ? (b.totalPlayers as number)
    : players.length;

  return { season, year: b.year as number, status: b.status, players: players.slice(0, MAX_PLAYERS), totalPlayers: total };
}

async function getTextChannel(client: Client, id: string | undefined): Promise<TextChannel | null> {
  if (!id) return null;
  try {
    const channel = await client.channels.fetch(id);
    return channel instanceof TextChannel ? channel : null;
  } catch {
    return null;
  }
}

/** Crée ou met à jour le message « classement en direct » de chaque serveur configuré. */
async function updateLiveMessages(client: Client, edition: ChasseEdition) {
  const db = getChasseData();
  const embed = buildEditionEmbed(edition);
  edition.live ??= {};

  for (const [guildId, config] of Object.entries(db.config)) {
    const channel = await getTextChannel(client, config.liveChannelId);
    if (!channel) continue;

    const existing = edition.live[guildId];
    if (existing && existing.channelId === channel.id) {
      try {
        const message = await channel.messages.fetch(existing.messageId);
        await message.edit({ embeds: [embed], allowedMentions: { parse: [] } });
        continue;
      } catch {
        // Message supprimé : on en recrée un.
      }
    }
    try {
      const message = await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
      edition.live[guildId] = { channelId: channel.id, messageId: message.id };
    } catch (err) {
      console.warn(`⚠️ [Chasse] Impossible de poster le classement en direct sur ${guildId} :`, err);
    }
  }
}

/** Poste le classement final dans le salon d'archives de chaque serveur (une seule fois par édition). */
async function postArchives(client: Client, edition: ChasseEdition) {
  const db = getChasseData();
  const embed = buildEditionEmbed(edition);
  edition.archived ??= {};

  for (const [guildId, config] of Object.entries(db.config)) {
    if (edition.archived[guildId]) continue;
    const channel = await getTextChannel(client, config.archiveChannelId);
    if (!channel) continue;
    try {
      const message = await channel.send({
        content: `🏁 Fin de la chasse ! Voici le classement final.`,
        embeds: [embed],
        allowedMentions: { parse: [] },
      });
      edition.archived[guildId] = { channelId: channel.id, messageId: message.id };
    } catch (err) {
      console.warn(`⚠️ [Chasse] Impossible de poster l'archive sur ${guildId} :`, err);
    }
  }
}

// Les requêtes sont traitées l'une après l'autre (pas de double message si deux envois arrivent ensemble).
let queue: Promise<unknown> = Promise.resolve();

export function registerChasseRelay(client: Client) {
  app.post('/chasse', (req: express.Request, res: express.Response) => {
    const secret = process.env.CHASSE_SECRET || process.env.RELAY_SECRET;
    // 🔒 Sans secret configuré, on refuse tout.
    if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
      res.status(401).json({ error: 'Non autorisé' });
      return;
    }

    const data = parsePayload(req.body);
    if (!data) {
      res.status(400).json({ error: 'Classement invalide' });
      return;
    }

    const job = queue.then(async () => {
      const db = getChasseData();
      const key = editionKey(data.season, data.year);
      const previous = db.editions[key];

      // Une édition terminée ne repasse jamais « en cours ».
      if (previous?.status === 'final' && data.status === 'live') return;

      const edition: ChasseEdition = {
        ...data,
        key,
        updatedAt: new Date().toISOString(),
        live: previous?.live,
        archived: previous?.archived,
      };

      if (client.isReady()) {
        await updateLiveMessages(client, edition);
        if (edition.status === 'final') await postArchives(client, edition);
      }

      const fresh = getChasseData();
      fresh.editions[key] = edition;
      saveChasseData(fresh);
      console.log(`🎁 [Chasse] ${key} (${edition.status}) : ${edition.totalPlayers} joueurs`);
    });
    queue = job.catch(() => undefined);

    job
      .then(() => res.json({ success: true }))
      .catch(err => {
        console.error('❌ [Chasse] Erreur de traitement :', err);
        res.status(500).json({ error: 'Erreur interne' });
      });
  });
}
