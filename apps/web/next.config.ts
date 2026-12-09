import bundleAnalyzer from "@next/bundle-analyzer";
import type { NextConfig } from "next";

// `ANALYZE=true bun run analyze` writes client.html, nodejs.html and edge.html
// into .next/analyze (gitignored with the rest of .next).
const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === "true",
});

const nextConfig: NextConfig = {
  devIndicators:
    process.env.E2E_STACK_ORIGIN ||
    process.env.NEXT_PUBLIC_GRAFY_DEV_SESSION === "1"
      ? false
      : { position: "top-right" },
  allowedDevOrigins: ["127.0.0.1", "192.168.1.45"],
  output: "standalone",
  // The dev rewrite below buffers proxied request bodies and truncates them at
  // 10 MB by default, which breaks API-owned uploads. Match the nginx gateway
  // (65m) so the dev proxy accepts everything the API's 64 MiB cap does.
  experimental: { proxyClientMaxBodySize: "65mb" },
  async rewrites() {
    const apiUpstream =
      process.env.GRAFY_API_UPSTREAM?.trim() ||
      (process.env.NODE_ENV === "development" ? "http://127.0.0.1:8000" : "");
    if (!apiUpstream) return [];

    return [
      {
        source: "/api/:path*",
        destination: `${apiUpstream}/:path*`,
      },
    ];
  },
};

export default withBundleAnalyzer(nextConfig);
