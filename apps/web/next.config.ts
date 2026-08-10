import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PLAN.md Part 3 escape hatch: standalone output keeps the Lambda→Fargate
  // containerization path a day's work, not a rewrite.
  output: "standalone",
  // @kps-dam/core ships TS source + dist; let Next transpile the source so web
  // dev doesn't require a prior core build.
  transpilePackages: ["@kps-dam/core"],
  experimental: {
    serverActions: {
      // /upload posts multi-file image batches through a server action
      // (audit: originals ~14MB each); the 1MB default rejects any real
      // photograph. Local-first MVP — direct-to-S3 presigned uploads replace
      // this path at AWS time (PLAN.md Part 3, Uppy multipart).
      bodySizeLimit: "512mb",
    },
  },
};

export default nextConfig;
