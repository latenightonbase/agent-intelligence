import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agent Intelligence",
  description: "The first token intelligence layer built for the agentic era. Powered by Bankr LLM Gateway.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased min-h-screen">{children}</body>
    </html>
  );
}
