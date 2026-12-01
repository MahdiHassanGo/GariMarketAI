import { createApp } from './app';
import { getEnv } from './config/env';

const env = getEnv();
const app = createApp();
app.listen(env.PORT, () => {
  console.log(`GariMarket AI backend listening on http://localhost:${env.PORT}`);
});
