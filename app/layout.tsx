import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, IBM_Plex_Sans_Thai, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { cn } from "@/lib/utils";
import { ThemeProvider } from "@/components/theme-provider";
import { AppShell } from "@/components/app-shell";
import { BotSessionProvider } from "@/app/trading/Binance/lib/bot-session";

const jetbrainsMono = JetBrains_Mono({subsets:['latin'],variable:'--font-mono'});
/** Thai text — JetBrains Mono has no Thai glyphs, so this is the second family of the stack (globals.css) */
const plexThai = IBM_Plex_Sans_Thai({ subsets: ["thai"], weight: ["400", "500", "600", "700"], variable: "--font-thai" });

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: { default: "indicators", template: "%s · indicators" },
  applicationName: "indicators",
  description: "ทดสอบย้อนหลังและจัดอันดับ indicator เทรดคริปโตด้วยข้อมูลแท่งเทียน Binance",
  appleWebApp: { capable: true, title: "indicators", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  themeColor: "#181818",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="th" suppressHydrationWarning className={cn("font-mono", jetbrainsMono.variable, plexThai.variable)}>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false} disableTransitionOnChange>
          {/* The bot lives above the pages so it keeps running while another tab is open */}
          <BotSessionProvider>
            <AppShell>{children}</AppShell>
          </BotSessionProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
