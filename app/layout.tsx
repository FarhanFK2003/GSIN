import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "GSIN — Global Scam Intelligence Network",
  description:
    "Fraud intelligence platform that connects isolated scam reports into an explainable investigation graph.",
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
