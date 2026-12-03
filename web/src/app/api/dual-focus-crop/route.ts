import { NextResponse } from "next/server";
import { createDualFocusJob } from "@/lib/store";
import type { CreateDualFocusJobInput } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Partial<CreateDualFocusJobInput>;
    if (!body || typeof body !== "object" || !body.settings) {
      return NextResponse.json({ error: "Missing Dual Focus crop settings." }, { status: 400 });
    }
    const sourceType =
      body.sourceType === "job" || (body.jobId && !body.fileName) ? "job" : "upload";
    const headerKey = request.headers.get("idempotency-key") || undefined;
    const { job, deduplicated } = await createDualFocusJob({
      sourceType,
      fileName: body.fileName,
      jobId: body.jobId,
      settings: body.settings,
      renderMode: body.renderMode,
      clipCount: body.clipCount,
      provider: body.provider,
      llmModel: body.llmModel,
      captions: body.captions,
      captionStyle: body.captionStyle,
      hookOverlay: body.hookOverlay,
      progressBar: body.progressBar,
      trimSilence: body.trimSilence,
      template: body.template,
      templateDisplayName: body.templateDisplayName,
      templateHandle: body.templateHandle,
      soundtrackPath: body.soundtrackPath,
      soundtrackVolume: body.soundtrackVolume,
      soundtrackMode: body.soundtrackMode,
      soundtrackStart: body.soundtrackStart,
      soundtrackEnd: body.soundtrackEnd,
      soundtrackOverflow: body.soundtrackOverflow,
      videoEncoder: body.videoEncoder,
      loudnorm: body.loudnorm,
      idempotencyKey: body.idempotencyKey || headerKey,
    });
    return NextResponse.json(
      { ...job, jobId: job.id, deduplicated },
      { status: deduplicated ? 200 : 201 },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not start Dual Focus render.";
    const status = /unavailable|could not be found|not found/i.test(message) ? 404 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
