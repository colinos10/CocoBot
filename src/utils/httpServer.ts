import express from 'express';

/**
 * 🌐 Serveur HTTP unique du bot (cocobot.ecloudserv.fr).
 * Chaque module y ajoute ses routes, puis index.ts appelle startHttpServer() une seule fois.
 */
export const app = express();
app.use(express.json({ limit: '64kb' }));

let started = false;

export function startHttpServer() {
  if (started) return;
  started = true;
  // Pterodactyl / ecloudserv donne le port attribué au conteneur dans SERVER_PORT :
  // c'est vers lui que le domaine (cocobot.ecloudserv.fr) envoie les requêtes.
  const PORT = Number(process.env.SERVER_PORT || process.env.PORT || 3000);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`✅ Serveur Webhook Express lancé sur le port ${PORT}`);
  });
}
