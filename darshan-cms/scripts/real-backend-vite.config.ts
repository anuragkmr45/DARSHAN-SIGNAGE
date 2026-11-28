import { defineConfig, mergeConfig } from 'vite';
import base from '../vite.config';

export default defineConfig(async env => mergeConfig(await (base as Function)(env), {
  plugins: [{ name: 'isolated-real-backend-config', configureServer(server: any) {
    server.middlewares.use('/config/app-config.json', (_req: any, res: any) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ cms: { environment: { name: 'development', deploymentId: 'owned-real-backend-test', cmsId: 'test' },
        api: { baseUrl: process.env.CMS_REAL_API }, realtime: { socketBaseUrl: process.env.CMS_REAL_API, socketTransports: ['websocket'] } } }));
    });
  } }],
}));
