export const metadata = { title: 'payments-kit + Next.js' };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 640, margin: '32px auto', padding: '0 16px' }}>{children}</body>
    </html>
  );
}
