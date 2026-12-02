import { NextResponse } from "next/server";
import { listDualFocusSources } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const sources = await listDualFocusSources();
    return NextResponse.json(
      { sources },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to list available videos.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
