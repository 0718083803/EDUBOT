// Copies non-TypeScript assets (SQL migrations, the school logo for PDFs) into dist/ after tsc.
import { cpSync, mkdirSync } from 'node:fs';

mkdirSync('dist/db/migrations', { recursive: true });
cpSync('src/db/migrations', 'dist/db/migrations', { recursive: true });
mkdirSync('dist/documents/assets', { recursive: true });
cpSync('src/documents/assets', 'dist/documents/assets', { recursive: true });
console.log('Copied SQL migrations and document assets to dist/');
