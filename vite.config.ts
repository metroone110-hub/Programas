import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { WebSocketServer } from 'ws';

function geminiDevPlugin() {
  return {
    name: 'gemini-dev-api',
    configureServer(server: any) {
      const voiceLiveWss = new WebSocketServer({ noServer: true });
      voiceLiveWss.on('connection', async (clientWs: any, req: any) => {
        try {
          const u = new URL(req.url || '/api/voice/live', 'http://localhost');
          const context = u.searchParams.get('context') || '';
          const { handleGeminiLiveBridge } = await import('./server/geminiService.js');
          await handleGeminiLiveBridge(clientWs, context);
        } catch (err: any) {
          try {
            clientWs.send(JSON.stringify({ type: 'error', error: err?.message || 'Erreur Live dev server.' }));
            clientWs.close();
          } catch {}
        }
      });

      if (server.httpServer) {
        server.httpServer.on('upgrade', (req: any, socket: any, head: any) => {
          if (req.url && req.url.startsWith('/api/voice/live')) {
            voiceLiveWss.handleUpgrade(req, socket, head, (ws: any) => {
              voiceLiveWss.emit('connection', ws, req);
            });
          }
        });
      }

      server.middlewares.use(async (req: any, res: any, next: any) => {
        if (req.url && (req.url.startsWith('/downloads/Programas-CROU-Korhogo.apk') || req.url === '/programas.apk')) {
          res.setHeader('Content-Type', 'application/vnd.android.package-archive');
          res.setHeader('Content-Disposition', 'attachment; filename="Programas-CROU-Korhogo.apk"');
        }

        if (req.url === '/api/gemini/chat' && req.method === 'POST') {
          let body = '';
          req.on('data', (chunk: any) => { body += chunk; });
          req.on('end', async () => {
            try {
              const { handleGeminiChat } = await import('./server/geminiService.js');
              const { prompt, history, context } = JSON.parse(body || '{}');
              const text = await handleGeminiChat(prompt, history, context);
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ text }));
            } catch (err: any) {
              res.statusCode = 500;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: err.message }));
            }
          });
          return;
        }

        if (req.url === '/api/gemini/scan-ticket' && req.method === 'POST') {
          let body = '';
          req.on('data', (chunk: any) => { body += chunk; });
          req.on('end', async () => {
            try {
              const { handleGeminiTicketScan } = await import('./server/geminiService.js');
              const { base64Image } = JSON.parse(body || '{}');
              const result = await handleGeminiTicketScan(base64Image);
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify(result));
            } catch (err: any) {
              res.statusCode = 500;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: err.message }));
            }
          });
          return;
        }

        if (req.url === '/api/voice/converse' && req.method === 'POST') {
          let body = '';
          req.on('data', (chunk: any) => { body += chunk; });
          req.on('end', async () => {
            try {
              const { handleGeminiVoiceConverse } = await import('./server/geminiService.js');
              const payload = JSON.parse(body || '{}');
              const result = await handleGeminiVoiceConverse(payload);
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify(result));
            } catch (err: any) {
              res.statusCode = 500;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: err.message }));
            }
          });
          return;
        }

        if (req.url === '/api/voice/tts' && req.method === 'POST') {
          let body = '';
          req.on('data', (chunk: any) => { body += chunk; });
          req.on('end', async () => {
            try {
              const { handleGeminiTts } = await import('./server/geminiService.js');
              const payload = JSON.parse(body || '{}');
              const result = await handleGeminiTts(payload);
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify(result));
            } catch (err: any) {
              res.statusCode = 500;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: err.message }));
            }
          });
          return;
        }

        next();
      });
    }
  };
}

// https://vitejs.dev/config/
export default defineConfig(() => {
  return {
    plugins: [react(), geminiDevPlugin()],
    server: {
      port: 3000,
      host: '0.0.0.0',
      proxy: {
        '/api/dexpay': {
          target: 'https://api.dexpay.africa',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/dexpay/, '/api/v1'),
          headers: {
            ...(process.env.DEXPAY_API_KEY ? { 'x-api-key': process.env.DEXPAY_API_KEY } : {}),
            ...(process.env.DEXPAY_API_SECRET ? { 'x-api-secret': process.env.DEXPAY_API_SECRET } : {})
          }
        }
      }
    },
    preview: {
      port: 3000,
      host: '0.0.0.0',
    },
    worker: {
      format: 'es',
    },
    build: {
      chunkSizeWarningLimit: 1200,
      cssCodeSplit: true,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return;
            if (id.includes('react-dom') || id.includes('/react/') || id.includes('/scheduler/')) {
              return 'react-vendor';
            }
            if (id.includes('framer-motion')) {
              return 'motion-vendor';
            }
            if (id.includes('firebase') || id.includes('@firebase')) {
              return 'firebase-vendor';
            }
            if (id.includes('@vis.gl/react-google-maps')) {
              return 'maps-vendor';
            }
            if (id.includes('lucide-react')) {
              return 'icons-vendor';
            }
            if (id.includes('qrcode') || id.includes('jsqr') || id.includes('zxing-wasm')) {
              return 'qr-vendor';
            }
          },
        },
      },
    },
  };
});
