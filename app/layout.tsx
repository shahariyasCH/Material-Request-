import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { Tooltip } from "radix-ui";
import "./globals.css";
import ConfirmDialog from "@/components/ConfirmDialog";
import { EMAIL_CSS } from "@/lib/emailcss";
import { INSTALL_SCRIPT } from "@/lib/install";

// Inter (Latin, variable weight) is kept in the project, so building never depends on reaching Google Fonts.
const inter = localFont({ src: "./fonts/inter-latin.woff2", weight: "100 900", variable: "--font-inter", display: "swap" });
// Playfair Display (OFL licence) for headings, kept in the project for the same reason.
const playfair = localFont({ src: "./fonts/playfair-latin.woff2", weight: "400 900", variable: "--font-playfair", display: "swap" });

export const metadata: Metadata = {
  title: "Procurement",
  description: "Procurement: MRF, approvals, stock, LPO, receiving and issuing",
  appleWebApp: { capable: true, title: "Procurement", statusBarStyle: "default" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#eef0f6" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${playfair.variable}`}>
      <body className="min-h-screen antialiased">
        {/* keeps the browser's one-time install offer for the "Install app" buttons */}
        <script dangerouslySetInnerHTML={{ __html: INSTALL_SCRIPT }} />
        {/* the MRF/LPO forms shown in the app stack on a phone, as in the emails */}
        <style dangerouslySetInnerHTML={{ __html: EMAIL_CSS }} />
        <Tooltip.Provider delayDuration={300}>
          <div className="root">{children}</div>
          <ConfirmDialog />
        </Tooltip.Provider>
      </body>
    </html>
  );
}
