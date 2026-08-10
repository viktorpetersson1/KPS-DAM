import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PLAN.md Part 3 escape hatch: standalone output keeps the Lambda→Fargate
  // containerization path a day's work, not a rewrite.
  output: "standalone",
  // @kps-dam/core ships TS source + dist; let Next transpile the source so web
  // dev doesn't require a prior core build.
  transpilePackages: ["@kps-dam/core"],
};

export default nextConfig;
