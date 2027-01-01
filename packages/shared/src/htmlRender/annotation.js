import { ANNOTATION_METHOD, KEY_DOWN_METHOD } from "./protocol.ts";

const NS = "http://www.w3.org/2000/svg";

function describe(element) {
  if (!element) return "";
  const path = [];
  for (let node = element; node && path.length < 4; node = node.parentElement) {
    if (node.id) {
      path.unshift("#" + CSS.escape(node.id));
      break;
    }
    const index = node.parentElement
      ? Array.prototype.indexOf.call(node.parentElement.children, node) + 1
      : 1;
    path.unshift(node.localName + ":nth-child(" + index + ")");
  }
  const label =
    element.getAttribute("aria-label") ||
    element.getAttribute("alt") ||
    element.innerText ||
    (element instanceof SVGElement ? element.textContent : "") ||
    "";
  return (path.join(" > ") + " " + label.trim().replace(/\s+/g, " ")).slice(0, 200);
}

// The app owns the comment and Attach button. The page can only describe a target.
// With an `image`, marks are drawn in its own pixels and `onExport` turns them into a picture.
export function listenForAnnotations({ image, onExport } = {}) {
  let session;
  const report = (text) => post({ text });
  function post(params) {
    const message = { jsonrpc: "2.0", method: ANNOTATION_METHOD, params };
    if (window.parent !== window) window.parent.postMessage(message, "*");
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Native WebViews take one serialized message.
    else window.ReactNativeWebView.postMessage(JSON.stringify(message));
  }
  window.addEventListener("message", ({ source, data }) => {
    if (window.parent !== window && source !== window.parent) return;
    if (data?.jsonrpc !== "2.0" || data.method !== ANNOTATION_METHOD) return;
    const action = data.params?.action;
    if (action === "cancel") {
      session?.close();
      session = undefined;
    } else if (action === "undo") session?.undo();
    else if (action === "export" && onExport) post(onExport(session?.marks() ?? []));
    else if (["draw", "select", "region"].includes(action)) {
      session ??= start(report, image);
      session.tool(action);
    }
  });
  if (window.parent !== window) {
    window.addEventListener(
      "keydown",
      (event) => {
        if (session && event.key === "Escape" && !event.isComposing) {
          event.preventDefault();
          window.parent.postMessage(
            {
              jsonrpc: "2.0",
              method: KEY_DOWN_METHOD,
              params: { key: event.key, code: event.code },
            },
            "*",
          );
        }
      },
      true,
    );
  }
  report("");
}

function start(report, image) {
  document.getSelection()?.removeAllRanges();
  const host = document.createElement("div");
  host.style.cssText =
    "all:initial;position:fixed;inset:0;z-index:2147483647;touch-action:none;user-select:none";
  const svg = document.createElementNS(NS, "svg");
  svg.style.cssText =
    "width:100%;height:100%;display:block;touch-action:" + (image ? "pinch-zoom" : "none");
  if (image) host.style.touchAction = "pinch-zoom";
  host.attachShadow({ mode: "closed" }).append(svg);
  document.documentElement.append(host);
  const marks = [];
  let tool;
  let active;
  // Where the viewport's corner is in the marks' coordinates, and how many of them fit a CSS pixel.
  function view() {
    if (!image) return { x: scrollX, y: scrollY, scale: 1 };
    const { left, top, width } = image.getBoundingClientRect();
    const scale = image.naturalWidth / width;
    return { x: -left * scale, y: -top * scale, scale };
  }
  function point(e) {
    const { x, y, scale } = view();
    return [Math.round(e.clientX * scale + x), Math.round(e.clientY * scale + y)];
  }
  const at = (x, y) =>
    document.elementsFromPoint(x - window.scrollX, y - window.scrollY).find((el) => el !== host);
  function update() {
    const text = marks.map((mark) => mark.text).join("\n");
    report(
      text ? "Page width " + innerWidth + "px. Document coordinates in CSS pixels.\n" + text : "",
    );
  }
  function shape(tag) {
    const node = document.createElementNS(NS, tag);
    node.setAttribute("stroke", "#ef4444");
    node.setAttribute("stroke-width", (tag === "path" ? 3 : 2) * view().scale);
    node.setAttribute("stroke-linecap", "round");
    node.setAttribute("stroke-linejoin", "round");
    node.setAttribute("fill", tag === "path" ? "none" : "#ef444418");
    svg.append(node);
    return node;
  }
  function box(node, x, y, w, h) {
    for (const [key, value] of Object.entries({ x, y, width: w, height: h }))
      node.setAttribute(key, value);
  }
  const hover = shape("rect");
  function outline(node, element) {
    const rect = element.getBoundingClientRect();
    const bounds = [rect.left + scrollX, rect.top + scrollY, rect.width, rect.height].map(
      Math.round,
    );
    box(node, ...bounds);
    return bounds;
  }
  function scroll() {
    const { x, y, scale } = view();
    // iOS reports the pinch-zoomed area as innerWidth, while this layer keeps the full page size.
    const { left, top, width, height } = svg.getBoundingClientRect();
    svg.setAttribute(
      "viewBox",
      [x + left * scale, y + top * scale, width * scale, height * scale].join(" "),
    );
    hover.style.display = "none";
  }
  scroll();
  window.addEventListener("scroll", scroll);
  window.addEventListener("resize", scroll);
  function reset() {
    active?.node.remove();
    active = undefined;
    hover.style.display = "none";
  }
  svg.onpointerdown = (e) => {
    if (e.button !== 0 || active || marks.length >= 16) return;
    e.preventDefault();
    const [x, y] = point(e);
    if (tool === "select") {
      const target = at(x, y);
      if (!target) return;
      const node = shape("rect");
      marks.push({
        node,
        text: "Element (x,y,w,h) " + outline(node, target) + " " + describe(target),
      });
      update();
      return;
    }
    svg.setPointerCapture(e.pointerId);
    active = {
      id: e.pointerId,
      node: shape(tool === "draw" ? "path" : "rect"),
      points: [[x, y]],
      left: x,
      top: y,
      right: x,
      bottom: y,
    };
    move(e);
  };
  function move(e) {
    const [x, y] = point(e);
    if (tool === "select") {
      const target = at(x, y);
      if (target) outline(hover, target);
      hover.style.display = target ? "" : "none";
      return;
    }
    if (!active || active.id !== e.pointerId) return;
    const a = active;
    const [sx, sy] = a.points[0];
    if (tool === "region") {
      a.left = Math.min(sx, x);
      a.top = Math.min(sy, y);
      a.right = Math.max(sx, x);
      a.bottom = Math.max(sy, y);
      box(a.node, a.left, a.top, a.right - a.left, a.bottom - a.top);
    } else if (a.points.length < 2048) {
      a.left = Math.min(a.left, x);
      a.top = Math.min(a.top, y);
      a.right = Math.max(a.right, x);
      a.bottom = Math.max(a.bottom, y);
      a.points.push([x, y]);
      a.node.setAttribute("d", "M" + a.points.join(" "));
    }
  }
  svg.onpointermove = move;
  svg.onpointerleave = () => {
    hover.style.display = "none";
  };
  svg.onpointercancel = reset;
  svg.onpointerup = (e) => {
    if (!active || active.id !== e.pointerId) return;
    move(e);
    const { node, points, left, top, right, bottom } = active;
    active = undefined;
    const bounds = [left, top, right - left, bottom - top];
    const center = at((left + right) / 2, (top + bottom) / 2);
    const path = points.filter(
      (_, i) => i % Math.ceil(points.length / 15) === 0 || i === points.length - 1,
    );
    const label = tool === "draw" ? "Drawing " + path.join(" ") : "Region";
    marks.push({ node, text: label + " (x,y,w,h) " + bounds + " over " + describe(center) });
    update();
  };
  return {
    tool(next) {
      reset();
      tool = next;
      host.style.cursor = tool === "select" ? "pointer" : "crosshair";
    },
    marks: () => marks.map((mark) => mark.node),
    undo() {
      marks.pop()?.node.remove();
      update();
    },
    close() {
      window.removeEventListener("scroll", scroll);
      window.removeEventListener("resize", scroll);
      host.remove();
    },
  };
}
