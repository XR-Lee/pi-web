import { NextResponse } from "next/server";
import { getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { findAgyCli, isAgyEnabled, isAgyPackageInstalled, setAgyEnabled } from "@/lib/agy";
import { invalidateModelsCache } from "@/lib/models-cache";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import type { AgyStatusResponse } from "@/lib/api-types";

export const dynamic = "force-dynamic";

function status(): AgyStatusResponse {
  const agentDir = getAgentDir();
  // Global packages only: no project in scope here.
  const settings = SettingsManager.create(agentDir, agentDir, { projectTrusted: false });
  return { enabled: isAgyEnabled(agentDir), packageInstalled: isAgyPackageInstalled(settings), cliFound: findAgyCli(agentDir) !== null };
}

export async function GET() {
  return NextResponse.json(status());
}

export async function PUT(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(req)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  const body = await req.json().catch(() => null) as { enabled?: unknown } | null;
  if (typeof body?.enabled !== "boolean") {
    return NextResponse.json({ error: "enabled must be a boolean" }, { status: 400 });
  }
  try {
    setAgyEnabled(body.enabled);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
  // Model lists pick it up at once; open sessions on their next start.
  invalidateModelsCache();
  return NextResponse.json(status());
}
