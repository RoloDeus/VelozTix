import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';

export const ADMIN_SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self' http://localhost:8000 ws://localhost:5174; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'; upgrade-insecure-requests",
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
};

interface MinimalReq {
  url?: string;
}

interface MinimalRes {
  setHeader: (name: string, value: string) => void;
}

function velozTixAdminEntryPlugin(): Plugin {
  const applyHeadersAndRewrite = (
    rawReq: unknown,
    rawRes: unknown,
    next: () => void
  ) => {
    const req = rawReq as MinimalReq;
    const res = rawRes as MinimalRes;

    Object.entries(ADMIN_SECURITY_HEADERS).forEach(([key, value]) => {
      res.setHeader(key, value);
    });

    if (req.url === '/' || req.url === '/index.html') {
      req.url = '/admin.html';
    }

    next();
  };

  return {
    name: 'veloztix-admin-isolation-plugin',
    configureServer(server) {
      server.middlewares.use((req, res, next) =>
        applyHeadersAndRewrite(req, res, next)
      );
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) =>
        applyHeadersAndRewrite(req, res, next)
      );
    },
  };
}

export default defineConfig({
  cacheDir: 'node_modules/.vite-admin',
  plugins: [react(), velozTixAdminEntryPlugin()],
  server: {
    port: 5174,
    strictPort: true,
    headers: ADMIN_SECURITY_HEADERS,
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 4174,
    headers: ADMIN_SECURITY_HEADERS,
  },
  build: {
    outDir: 'dist-admin',
    sourcemap: false,
    rollupOptions: {
      input: {
        admin: 'admin.html',
      },
    },
  },
});
