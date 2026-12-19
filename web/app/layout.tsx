import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Mascote",
  description: "Mascote — funcionário digital corporativo",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className="h-full">
      <body className="min-h-full bg-bg text-fg antialiased">{children}</body>
    </html>
  );
}
