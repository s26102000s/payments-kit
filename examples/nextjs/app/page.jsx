import Checkout from './checkout';

export default function Page() {
  return (
    <main>
      <h1>payments-kit + Next.js</h1>
      <p>Razorpay test mode. The server sets the amount; the webhook decides the result.</p>
      <Checkout orderId="order-1" />
    </main>
  );
}
