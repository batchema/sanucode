// oxlint-disable-next-line no-unused-vars -- Evaluated in an isolated world in the page.
function pickAtPoint(x, y, width, height) {
  if (width !== innerWidth || height !== innerHeight) return null;
  let node = document.elementFromPoint(x, y);
  while (node?.shadowRoot) {
    const inner = node.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === node) break;
    node = inner;
  }
  if (!node) return null;
  const box = node.getBoundingClientRect();
  const path = [];
  for (let current = node; current && path.length < 6; current = current.parentElement) {
    // Bound each escaped token so the six-part selector fits the wire limit without truncating IDs.
    const id = current.id.length <= 128 && CSS.escape(current.id);
    if (id && id.length <= 128) {
      path.unshift("#" + id);
      break;
    }
    const name = current.localName.length <= 64 && CSS.escape(current.localName);
    const byType = name && name.length <= 128;
    let index = 1;
    for (
      let sibling = current.previousElementSibling;
      sibling;
      sibling = sibling.previousElementSibling
    ) {
      if (!byType || sibling.localName === current.localName) index++;
    }
    path.unshift(byType ? name + ":nth-of-type(" + index + ")" : ":nth-child(" + index + ")");
  }
  // Keep useful markup without serializing form values, hidden descendants or page scripts.
  const snippet = document.createElement("span");
  for (const name of ["id", "class", "role", "aria-label", "data-testid"]) {
    const value = node.getAttribute(name);
    if (value) snippet.setAttribute(name, value.slice(0, 200));
  }
  if (!node.closest("input, textarea, [contenteditable], [role=textbox]")) {
    snippet.textContent = (node.innerText ?? "").slice(0, 500);
  }
  const tagName = node.localName.slice(0, 64);
  const style = getComputedStyle(node);
  return {
    rect: { x: box.x, y: box.y, width: box.width, height: box.height },
    tagName,
    selector: path.join(" > "),
    htmlPreview: snippet.outerHTML
      .replace(/^<span/, "<" + tagName)
      .replace(/<\/span>$/, "</" + tagName + ">")
      .slice(0, 4000),
    styles: ["display", "color", "background-color", "font", "padding", "margin", "border-radius"]
      .map((key) => key + ": " + style.getPropertyValue(key))
      .join("; ")
      .slice(0, 2000),
  };
}
