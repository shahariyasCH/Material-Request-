import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { Tooltip } from "radix-ui";
import "./globals.css";
import ConfirmDialog from "@/components/ConfirmDialog";
import { EMAIL_CSS } from "@/lib/emailcss";

// Inter (Latin, variable weight) is kept in the project, so building never depends on reaching Google Fonts.
const inter = localFont({ src: "./fonts/inter-latin.woff2", weight: "100 900", variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: "Material Requests",
  description: "Material Requests: MRF, approvals, stock, LPO, receiving and issuing",
  appleWebApp: { capable: true, title: "Requests", statusBarStyle: "default" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#0f172a" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="min-h-screen antialiased">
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
