import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { createMediaRecorder } from "./browserRecording";

export function streamScreenshot(canvas: HTMLCanvasElement) {
  return new Promise<File>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(new File([blob], "screenshot.png", { type: blob.type }));
      else reject(new Error("PNG encoding failed."));
    });
  });
}

export function downloadCapture(file: File) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}

export function recordStreamCanvas(source: HTMLCanvasElement, frameRate: number) {
  // Keep encoder dimensions constant when the panel resizes. A canvas stream needs
  // occasional redraws to preserve elapsed time on a static page.
  const canvas = document.createElement("canvas");
  canvas.width = source.width + (source.width % 2);
  canvas.height = source.height + (source.height % 2);
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Recording canvas is unavailable.");
  const stream = canvas.captureStream(frameRate);
  let idle: number | undefined;
  const dispose = () => {
    window.clearTimeout(idle);
    for (const track of stream.getTracks()) track.stop();
  };
  const paint = () => {
    if (!stream.active) return;
    const scale = Math.min(canvas.width / source.width, canvas.height / source.height);
    const w = source.width * scale;
    const h = source.height * scale;
    window.clearTimeout(idle);
    idle = window.setTimeout(paint, 1000);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
  };
  try {
    const recorder = createMediaRecorder(stream);
    const chunks: Blob[] = [];
    let size = 0;
    let largestChunk = 0;
    type StopReason = "manual" | "interrupted" | "limit";
    let reason: StopReason = "manual";
    const stop = (cause: StopReason) => {
      if (recorder.state === "inactive") return;
      reason = cause;
      window.clearTimeout(idle);
      recorder.stop();
    };
    const result = new Promise<{ file: File; reason: StopReason }>((resolve, reject) => {
      recorder.ondataavailable = ({ data }) => {
        if (!data.size) return;
        chunks.push(data);
        size += data.size;
        // Leave room for the next chunk and the one MediaRecorder flushes on stop.
        largestChunk = Math.max(largestChunk, data.size);
        if (size + 2 * largestChunk >= PROVIDER_SEND_TURN_MAX_FILE_BYTES) stop("limit");
      };
      recorder.onerror = () => reject(new Error("Video encoding failed."));
      recorder.onstop = () => {
        const type = (recorder.mimeType || chunks[0]?.type)?.split(";")[0];
        if (!type || !size) {
          reject(new Error("No video frames were recorded."));
          return;
        }
        resolve({
          file: new File(chunks, type === "video/mp4" ? "recording.mp4" : "recording.webm", {
            type,
          }),
          reason,
        });
      };
    }).finally(dispose);
    recorder.start(1000);
    paint();
    return { paint, stop, result };
  } catch (error) {
    dispose();
    throw error;
  }
}
