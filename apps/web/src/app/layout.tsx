import type { Metadata, Viewport } from "next";

import "./globals.css";
import { Providers } from "@/components/providers";
import { BRAND_NAME_DISPLAY } from "@/components/brand";

export const metadata: Metadata = {
  title: `${BRAND_NAME_DISPLAY}`,
  description:
    "A graph-native workbench for building and testing typed artifact workflows.",
  icons: {
    icon: [
      {
        url: "/assets/favicon/favicon-16x16.png",
        sizes: "16x16",
        type: "image/png",
      },
      {
        url: "/assets/favicon/favicon-32x32.png",
        sizes: "32x32",
        type: "image/png",
      },
    ],
    apple: [
      {
        url: "/assets/favicon/apple-touch-icon.png",
        sizes: "180x180",
        type: "image/png",
      },
    ],
  },
  manifest: "/assets/favicon/site.webmanifest",
};

/**
 * `viewportFit: "cover"` lets the page run under a notch, the Dynamic Island,
 * and the home bar, which is what makes `env(safe-area-inset-*)` report real
 * insets; without it every inset the phone shell pads by is 0px. Page zoom
 * stays on: the canvas refuses it on its own root, nowhere else.
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

const themeScript = `
(function () {
  try {
    var theme = localStorage.getItem("grafy-theme");
    if (theme === "light" || theme === "dark") {
      document.documentElement.style.colorScheme = theme;
    }
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
