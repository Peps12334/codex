import { loadEnv } from 'vite';
import { createAccountHandler } from './server/account.js';

export default ({ mode }) => ({
  base: './',
  plugins: [{
    name: 'account-api',
    configureServer(server) {
      const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env };
      const handler = createAccountHandler({ env });
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0] === '/api/account') return handler(req, res);
        next();
      });
    },
  }],
});
