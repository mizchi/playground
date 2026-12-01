import { defineConfig } from 'vite';

export default defineConfig({
  build: { rolldownOptions: { input: { models: 'index.html', terrain: 'terrain.html', trail: 'trail.html' } } }
});
