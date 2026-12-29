import { startReconciler } from '@payments-kit/core';
import { createApp } from './app.mjs';

for (const name of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']) {
  if (!process.env[name]) {
    console.error(`Set ${name} (in .env or the environment). Use Razorpay TEST mode keys.`);
    process.exit(1);
  }
}

const { app, payments } = createApp();
startReconciler(payments); // repairs payments whose webhook never arrived
const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`Express example on http://localhost:${port}`));
