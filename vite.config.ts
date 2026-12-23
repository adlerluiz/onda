import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

const localConfigPath = path.resolve(__dirname, 'app.config.json');
const rootConfigPath = path.resolve(__dirname, '../../app.config.json');
const appConfigPath = fs.existsSync(localConfigPath) ? localConfigPath : rootConfigPath;
const appConfig = fs.existsSync(appConfigPath)
  ? (JSON.parse(fs.readFileSync(appConfigPath, 'utf-8')) as { appName: string })
  : { appName: 'Onda' };

export default defineConfig({
  clearScreen: false,
  define: {
    __APP_NAME__: JSON.stringify(appConfig.appName),
  },
  plugins: [
    {
      name: 'inject-app-name',
      transformIndexHtml(html) {
        return html.replace(/<title>.*?<\/title>/i, `<title>${appConfig.appName}</title>`);
      },
    },
  ],
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  resolve: {
    alias: {
      '@music-visualizer/protocol': path.resolve(__dirname, 'src/protocol/index.ts'),
    },
  },
  build: {
    target: ['es2021', 'chrome105', 'safari13'],
    minify: !process.env.TAURI_ENV_DEBUG ? 'esbuild' : false,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
});
