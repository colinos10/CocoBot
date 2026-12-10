import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EmbedBuilder, escapeMarkdown } from 'discord.js';

/**
 * 🎁 Chasse du tchat (Twitch & Kick) : archives des éditions envoyées par Streamer.bot.
 * Fichier : data/chasse.json (ignoré par git pour ne pas être écrasé au déploiement).
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, '..', '..', 'data');
const filePath = path.join(dataDir, 'chasse.json');

export type Saison = 'halloween' | 'noel' | 'paques';
export const SAISONS: Saison[] = ['halloween', 'noel', 'paques'];

export interface ChassePlayer {
  name: string;
  platform: 'twitch' | 'kick';
  score: number;
}

export interface ChasseEdition {
  key: string;              // ex. "noel-2026"
  season: Saison;
  year: number;
  status: 'live' | 'final';
  players: ChassePlayer[];  // déjà triés, top 25 maximum
  totalPlayers: number;
  updatedAt: string;        // ISO
  // Messages publiés, par serveur Discord (clé = id du serveur).
  live?: Record<string, { channelId: string; messageId: string }>;
  archived?: Record<string, { channelId: string; messageId: string }>;
}

export interface ChasseGuildConfig {
  liveChannelId?: string;
  archiveChannelId?: string;
}

export interface ChasseDb {
  config: Record<string, ChasseGuildConfig>; // par serveur
  editions: Record<string, ChasseEdition>;
}

export const SEASON_INFO: Record<Saison, { label: string; title: string; emoji: string; unit: string; icon: string; color: number }> = {
  halloween: { label: 'Halloween', title: 'Chasse aux Bonbons', emoji: '🎃', unit: 'bonbons', icon: '🍬', color: 0xff8c32 },
  noel: { label: 'Noël', title: 'Chasse aux Cadeaux', emoji: '🎄', unit: 'cadeaux', icon: '🎁', color: 0xc0392b },
  paques: { label: 'Pâques', title: 'Chasse aux Œufs', emoji: '🐰', unit: 'œufs', icon: '🥚', color: 0xf5a3c7 },
};

export function editionKey(season: Saison, year: number) {
  return `${season}-${year}`;
}

export function editionLabel(e: { season: Saison; year: number }) {
  const info = SEASON_INFO[e.season];
  return `${info.emoji} ${info.label} ${e.year}`;
}

export function getChasseData(): ChasseDb {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(filePath)) return { config: {}, editions: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return { config: raw.config ?? {}, editions: raw.editions ?? {} };
  } catch {
    return { config: {}, editions: {} };
  }
}

export function saveChasseData(db: ChasseDb): void {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  // Écriture atomique : un fichier temporaire puis renommage.
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf-8');
  fs.renameSync(tmp, filePath);
}

/** Éditions triées de la plus récente à la plus ancienne. */
export function sortedEditions(db: ChasseDb): ChasseEdition[] {
  const order: Record<Saison, number> = { paques: 0, halloween: 1, noel: 2 };
  return Object.values(db.editions).sort((a, b) => b.year - a.year || order[b.season] - order[a.season]);
}

const MEDALS = ['🥇', '🥈', '🥉'];

export function buildEditionEmbed(e: ChasseEdition): EmbedBuilder {
  const info = SEASON_INFO[e.season];
  const line = (p: ChassePlayer, i: number) => {
    const rank = MEDALS[i] ?? `**#${i + 1}**`;
    const tag = p.platform === 'kick' ? '🟩 Kick' : '🟪 Twitch';
    return `${rank} ${escapeMarkdown(p.name)} · ${tag} — **${p.score.toLocaleString('fr-FR')}** ${info.icon}`;
  };

  const updated = Math.floor(new Date(e.updatedAt).getTime() / 1000);
  const status = e.status === 'live'
    ? `🔴 **En cours** · mis à jour <t:${updated}:R>`
    : `🏁 **Édition terminée** · classement final`;

  const embed = new EmbedBuilder()
    .setColor(info.color)
    .setTitle(`${info.emoji} ${info.title} — ${info.label} ${e.year}`)
    .setDescription(status)
    .setFooter({ text: `${e.totalPlayers} joueur${e.totalPlayers > 1 ? 's' : ''} · Twitch & Kick` })
    .setTimestamp(new Date(e.updatedAt));

  if (e.players.length === 0) {
    embed.addFields({ name: 'Classement', value: `${info.icon} Personne n'a encore de ${info.unit}.` });
    return embed;
  }

  embed.addFields({ name: '🏆 Podium', value: e.players.slice(0, 3).map(line).join('\n') });
  const rest = e.players.slice(3, 10);
  if (rest.length) {
    embed.addFields({ name: 'Top 10', value: rest.map((p, i) => line(p, i + 3)).join('\n') });
  }
  return embed;
}
