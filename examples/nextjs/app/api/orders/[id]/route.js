// Your own API: reads the order that the payments onEvent hook updated.
import { getPayments, userFrom } from '@/lib/payments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request, { params }) {
  const { id } = await params;
  const user = userFrom(request);
  const order = getPayments().orders.get(id);
  if (!user || !order || order.owner !== user.id) return Response.json({ error: 'Not found' }, { status: 404 });
  return Response.json({ id: order.id, paid: order.paid });
}
