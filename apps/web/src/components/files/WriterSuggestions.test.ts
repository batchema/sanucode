import { expect, it } from "vite-plus/test";

import { parseReplacement, replacementFence } from "./WriterSuggestions";

it("keeps code blocks whole inside a proposed replacement", () => {
  const passage = "Run this:\n\n```sh\nnpm test\n```";
  const { opening, closing } = replacementFence({ id: "a1", markdown: passage, text: "" });
  const reply = `Tightened.\n\n${opening}\n${passage}\n${closing}\n\nAnything else?`;

  expect(parseReplacement(reply, "a1")).toBe(passage);
  expect(parseReplacement(reply, "b2")).toBeNull();
  expect(parseReplacement(`${opening}\nCut off`, "a1")).toBeNull();
});
