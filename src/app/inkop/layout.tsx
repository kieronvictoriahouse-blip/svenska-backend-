import type { Metadata, Viewport } from 'next';

/* Assistant d'achat installable (PWA) : manifeste propre à /inkop, et
   aucune indexation (page privée, accès par jeton). */
export const metadata: Metadata = {
  title: 'Inköpslista',
  manifest: '/inkop.webmanifest',
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: 'Inköp', statusBarStyle: 'default' },
};

export const viewport: Viewport = { themeColor: '#1C2028', width: 'device-width', initialScale: 1 };

export default function InkopLayout({ children }: { children: React.ReactNode }) {
  return children;
}
