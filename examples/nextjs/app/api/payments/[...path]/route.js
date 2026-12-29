// Every payments endpoint: GET /api/payments/methods, POST /api/payments/intents,
// GET /api/payments/intents/:id and POST /api/payments/webhooks/:provider.
// Route handlers receive a standard Request with the raw body untouched, so webhook signatures verify.
import { getPayments } from '@/lib/payments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handle = (request) => getPayments().handler(request);
export { handle as GET, handle as POST };
