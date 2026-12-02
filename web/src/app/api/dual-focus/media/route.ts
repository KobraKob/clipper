import { NextResponse } from "next/server";
import { streamVideoFileResponse } from "@/lib/mediaStream";
import { resolveDualFocusMediaFile } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const sourceTypeRaw = url.searchParams.get("sourceType");
  const sourceType =
    sourceTypeRaw === "upload" || sourceTypeRaw === "job" ? sourceTypeRaw : undefined;
  const fileName = url.searchParams.get("fileName") || undefined;
  const jobId = url.searchParams.get("jobId") || undefined;

  try {
    const resolved = await resolveDualFocusMediaFile({ sourceType, fileName, jobId });
    return await streamVideoFileResponse(request, resolved.safePath, resolved.label);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Source video could not be loaded.";
    const status = /invalid|missing|specify/i.test(message) ? 400 : 404;
    return NextResponse.json({ error: message }, { status });
  }
}
