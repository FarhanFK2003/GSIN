import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "GSIN — Global Scam Intelligence Network",
  description:
    "Fraud intelligence platform that connects isolated scam reports into an explainable investigation graph.",
  // Invite-only demo: ask search engines not to index or follow anything. Not access control —
  // authentication (middleware + Supabase Auth) is what restricts access.
  robots: { index: false, follow: false },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
