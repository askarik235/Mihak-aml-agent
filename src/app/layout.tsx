import type { Metadata, Viewport } from "next";
import { Alexandria } from "next/font/google";
import { Backdrop } from "@/app/ui/backdrop";
import "./globals.css";

// Drawn for Arabic and Latin together, so the name fits in both.
const alexandria = Alexandria({ variable: "--font-alexandria", subsets: ["latin", "arabic"] });

export const metadata: Metadata = {
  title: "Mihak",
  description: "AML compliance agent for UAE gold dealers",
};

// cover: the background reaches behind a phone's notch; globals.css keeps the text out of it.
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#0b0b0b" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`dark ${alexandria.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col font-sans">
        <Backdrop />
        {children}
      </body>
    </html>
  );
}
