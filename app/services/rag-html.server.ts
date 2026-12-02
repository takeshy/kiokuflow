import { parse, type DefaultTreeAdapterTypes } from "parse5";

const excluded = new Set(["head", "script", "style", "template", "noscript"]);
const blocks = new Set(["br", "p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "td", "th", "section", "article"]);

export function ragHtmlText(html: string): string {
  const text: string[] = [];
  const pending: Array<DefaultTreeAdapterTypes.Node | string> = [parse(html)];
  while (pending.length) {
    const node = pending.pop()!;
    if (typeof node === "string") { text.push(node); continue; }
    if ("value" in node) { text.push(node.value); continue; }
    if (!("childNodes" in node) || excluded.has(node.nodeName)) continue;
    if ("attrs" in node && node.attrs.some(attr => attr.name === "hidden")) continue;
    if (blocks.has(node.nodeName)) { text.push("\n"); pending.push("\n"); }
    for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
  }
  return text.join("").trim();
}
