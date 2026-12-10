// 🚀 Lanceur de CocoBot : démarre directement le code TypeScript de src/ (pas besoin de dist/ ni de build).
// Sur l'hébergeur, la variable « Main file » doit valoir : start.js
import { register } from 'tsx/esm/api';

register();
await import('./src/index.ts');
