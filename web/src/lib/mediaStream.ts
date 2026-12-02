import { createReadStream, promises as fs } from "fs";
import path from "path";
import { NextResponse } from "next/server";

const MIME_BY_EXT: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/x-m4v",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".flv": "video/x-flv",
};

export function createSafeVideoWebStream(
  filePath: string,
  start: number,
  end: number,
  signal?: AbortSignal,
): ReadableStream<Uint8Array> {
  const nodeStream = createReadStream(filePath, { start, end });

  return new ReadableStream<Uint8Array>({
    start(controller) {
      let isDone = false;

      const cleanup = () => {
        if (!isDone) {
          isDone = true;
          try {
            nodeStream.destroy();
          } catch {
            // Ignore destruction errors
          }
        }
      };

      nodeStream.on("data", (chunk: Buffer | string) => {
        if (isDone) return;
        try {
          if (controller.desiredSize === null) {
            cleanup();
            return;
          }
          const uint8 =
            typeof chunk === "string"
              ? Buffer.from(chunk)
              : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
          controller.enqueue(uint8);
        } catch {
          cleanup();
        }
      });

      nodeStream.on("end", () => {
        if (isDone) return;
        isDone = true;
        try {
          controller.close();
        } catch {
          // Already closed
        }
      });

      nodeStream.on("error", (err) => {
        if (isDone) return;
        isDone = true;
        try {
          controller.error(err);
        } catch {
          // Already closed
        }
      });

      nodeStream.on("close", () => {
        isDone = true;
      });

      if (signal) {
        if (signal.aborted) {
          cleanup();
        } else {
          signal.addEventListener("abort", cleanup, { once: true });
        }
      }
    },
    cancel() {
      try {
        nodeStream.destroy();
      } catch {
        // Ignore destruction errors on cancel
      }
    },
  });
}

export async function streamVideoFileResponse(
  request: Request,
  filePath: string,
  inlineFilename = "video.mp4",
): Promise<NextResponse> {
  const { size } = await fs.stat(filePath);
  if (size <= 0) {
    return NextResponse.json({ error: "Video file is empty." }, { status: 404 });
  }

  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") || "");
  let start = 0;
  let end = size - 1;
  let status = 200;

  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), size - 1);
    } else {
      const suffix = Number(range[2]);
      if (!Number.isFinite(suffix) || suffix <= 0) {
        return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
      }
      start = Math.max(0, size - suffix);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
    status = 206;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_BY_EXT[ext] || "application/octet-stream";
  const safeDispositionName = inlineFilename.replace(/[^a-zA-Z0-9._-]/g, "_") || "video.mp4";
  const body = createSafeVideoWebStream(filePath, start, end, request.signal);

  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Content-Length": String(end - start + 1),
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "Content-Disposition": `inline; filename="${safeDispositionName}"`,
  };
  if (status === 206) {
    headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  }
  return new NextResponse(body, { status, headers });
}
