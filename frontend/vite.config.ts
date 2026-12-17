import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 注意：工程路径可能含中文，必须用 fileURLToPath，不能直接读 URL.pathname
const frontendDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(frontendDir, '..');
const pdfjsDir = path.join(root, 'node_modules', 'pdfjs-dist');

/**
 * pdfjs 的 cmaps / standard_fonts 是成百上千个小文件，不能靠打包器逐个 import。
 * 开发时中间件直出，构建时拷进 dist，前端统一按 /pdfjs/cmaps/ 取。
 */
function pdfjsAssets(): Plugin {
  const dirs = ['cmaps', 'standard_fonts'];
  return {
    name: 'yueluo:pdfjs-assets',
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? '').split('?')[0]);
        const file = path.join(pdfjsDir, rel);
        if (!file.startsWith(pdfjsDir) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
          next();
          return;
        }
        res.setHeader('Cache-Control', 'max-age=86400');
        fs.createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      const outDir = path.resolve(root, 'dist', 'pdfjs');
      for (const name of dirs) {
        const from = path.join(pdfjsDir, name);
        const to = path.join(outDir, name);
        if (!fs.existsSync(from)) continue;
        fs.mkdirSync(to, { recursive: true });
        fs.cpSync(from, to, { recursive: true });
      }
    },
  };
}

export default defineConfig({
  root: frontendDir,
  base: './',
  plugins: [react(), pdfjsAssets()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: path.resolve(frontendDir, '..', 'dist'),
    emptyOutDir: true,
    sourcemap: false,
  },
});
