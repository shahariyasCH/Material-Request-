import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { Tooltip } from "radix-ui";
import "./globals.css";
import ConfirmDialog from "@/components/ConfirmDialog";
import { EMAIL_CSS } from "@/lib/emailcss";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: "Material Requests",
  description: "Material Requests: MRF, approvals, stock, LPO, receiving and issuing",
};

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
