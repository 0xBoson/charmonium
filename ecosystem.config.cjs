/**
 * Charmonium local 24/7 supervision (pm2).
 * API uses plain `tsx` (no watch) so file edits do not restart live sessions.
 * Web: next dev on :3000 (no production build in tree).
 */
const path = require('path');

const root = __dirname;
const tsx = path.join(root, 'node_modules', '.bin', 'tsx');
const next = path.join(root, 'node_modules', '.bin', 'next');

module.exports = {
  apps: [
    {
      name: 'charmonium-api',
      cwd: path.join(root, 'apps', 'server'),
      script: tsx,
      args: 'src/main.ts',
      watch: false,
      autorestart: true,
      min_uptime: '10s',
      max_restarts: 20,
      merge_logs: true,
      time: true,
      env: {
        NODE_ENV: 'development',
      },
    },
    {
      name: 'charmonium-web',
      cwd: path.join(root, 'apps', 'web'),
      script: next,
      args: 'dev -p 3000',
      watch: false,
      autorestart: true,
      min_uptime: '10s',
      max_restarts: 20,
      merge_logs: true,
      time: true,
      env: {
        NODE_ENV: 'development',
      },
    },
  ],
};
