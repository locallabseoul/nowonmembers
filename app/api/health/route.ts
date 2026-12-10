import { healthResponse } from "@/lib/health-check";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function respond(method: "GET" | "HEAD") {
  return healthResponse(method, {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  });
}

export async function GET() {
  return respond("GET");
}

export async function HEAD() {
  return respond("HEAD");
}
