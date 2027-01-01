import { listenForAnnotations } from "./annotation.js";

// WebKit draws nothing on a larger canvas.
const MAX_PIXELS = 16_000_000;
const SVG_MIN_EDGE = 2000;

const image = document.querySelector("img");

function draw(marks) {
  const { naturalWidth: width, naturalHeight: height } = image;
  const vector = image.src.startsWith("data:image/svg");
  const scale = Math.min(
    vector ? Math.max(1, SVG_MIN_EDGE / Math.max(width, height)) : 1,
    Math.sqrt(MAX_PIXELS / (width * height)),
    Number(image.dataset.maxEdge) / Math.max(width, height),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(width * scale));
  canvas.height = Math.max(1, Math.floor(height * scale));
  const context = canvas.getContext("2d");
  context.scale(canvas.width / width, canvas.height / height);
  context.drawImage(image, 0, 0, width, height);
  context.lineCap = context.lineJoin = "round";
  for (const node of marks) {
    const value = (name) => node.getAttribute(name);
    context.strokeStyle = value("stroke");
    context.lineWidth = Number(value("stroke-width"));
    if (node.localName === "path") {
      // Canvas draws nothing for a tap, a line without length, where SVG draws its round cap.
      context.stroke(new Path2D(value("d") + "l.01 0"));
      continue;
    }
    const box = ["x", "y", "width", "height"].map((name) => Number(value(name)));
    context.fillStyle = value("fill");
    context.fillRect(...box);
    context.strokeRect(...box);
  }
  return canvas;
}

function exportImage(marks) {
  try {
    const canvas = draw(marks);
    const encodings = [
      ["image/png"],
      ["image/jpeg", 0.9],
      ["image/jpeg", 0.7],
      ["image/jpeg", 0.5],
    ];
    let url;
    for (const encoding of encodings) {
      url = canvas.toDataURL(...encoding);
      if (url.length * 0.75 <= Number(image.dataset.maxBytes)) break;
      url = null;
    }
    const strokes = marks.filter((node) => node.localName === "path").length;
    return {
      image: url,
      width: canvas.width,
      height: canvas.height,
      strokes,
      regions: marks.length - strokes,
    };
  } catch {
    // A picture the canvas may not read back, such as an SVG with embedded HTML in WebKit.
    return { image: null };
  }
}

listenForAnnotations({ image, onExport: exportImage });
