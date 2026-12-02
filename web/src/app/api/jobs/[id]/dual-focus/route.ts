import { NextResponse } from "next/server";
import { saveJobDualFocusSettings } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    const body = (await request.json()) as { settings?: unknown };
    if (!body || typeof body !== "object" || !body.settings) {
      return NextResponse.json({ error: "Missing Dual Focus settings." }, { status: 400 });
    }
    const job = await saveJobDualFocusSettings(id, body.settings);
    return NextResponse.json(job);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not save Dual Focus settings.";
    const status = message === "Job not found." ? 404 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
