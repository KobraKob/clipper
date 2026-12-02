import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  experimental: {
    workerThreads: false,
    cpus: 1,
    proxyClientMaxBodySize: "100mb",
  },
};

export default nextConfig;
