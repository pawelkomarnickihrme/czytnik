import { ClerkProvider } from "@clerk/nextjs";
import { plPL } from "@clerk/localizations";
import type { Metadata } from "next";
import { Geist, Literata } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin", "latin-ext"],
});

const literata = Literata({
  variable: "--font-literata",
  subsets: ["latin", "latin-ext", "cyrillic"],
});

export const metadata: Metadata = {
  title: "Czytnik",
  description: "Czytnik EPUB z tłumaczeniem i streszczaniem rozdziałów przez AI",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="pl" className={`${geistSans.variable} ${literata.variable} h-full antialiased`}>
      <body className="min-h-full">
        <ClerkProvider localization={plPL}>{children}</ClerkProvider>
      </body>
    </html>
  );
}
