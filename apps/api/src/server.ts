import { createServer } from 'http';
import { createApp } from './app';
import { env } from './config/env';
import { initSocket } from './config/socket';
import { startHoldExpiryJob } from './jobs/hold-expiry.job';

const app = createApp();
const httpServer = createServer(app);

// Attach Socket.IO only in the server entrypoint so tests can import createApp() cleanly
initSocket(httpServer);
startHoldExpiryJob();

httpServer.listen(env.PORT, () => {
  console.log(`🚀 HMS API running on http://localhost:${env.PORT}`);
  console.log(`   Health: http://localhost:${env.PORT}/health`);
});

export { app, httpServer };
