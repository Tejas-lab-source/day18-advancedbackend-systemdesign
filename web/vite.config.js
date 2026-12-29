import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `npm run dev` uses the backend that runs in Docker.
const backend = 'http://localhost:8080';
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': backend, '/stats': backend } },
});
