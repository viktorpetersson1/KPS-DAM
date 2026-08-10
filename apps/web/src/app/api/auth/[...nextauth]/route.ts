/**
 * Auth.js v5 catch-all route: sign-in / callback / session / sign-out.
 * Configuration (Entra ID provider + local dev credentials) lives in src/auth.ts.
 * Public by design — middleware exempts /api/auth/* so users can reach sign-in.
 */
import { handlers } from "@/auth";

export const { GET, POST } = handlers;
