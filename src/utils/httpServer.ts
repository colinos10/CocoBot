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
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`✅ Serveur Webhook Express lancé sur le port ${PORT}`);
  });
}
