import type { NextConfig } from "next";

const apiUrl = (process.env.MUSE_API_URL || "http://localhost:8000").replace(/\/+$/, "");

const nextConfig: NextConfig = {
  // Same-origin proxy so the httpOnly `muse_session` cookie works in the browser.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }];
  },
  turbopack: {
    // Pin the workspace root to this app (avoids picking up stray lockfiles above it).
    root: process.cwd(),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
