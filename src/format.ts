import { BaseFormatConverter, type CardChild, type CardElement, cardChildToFallbackText, paragraph, type Root, root, text, toPlainText, walkAst } from "chat";

/**
 * Social networks show comments, messages and review replies as plain text, so Markdown is flattened: bold and lists
 * lose their marks, and a link keeps its address (`menu (https://...)`), since a label alone would lose it. What people
 * wrote comes in as it is, never read as Markdown.
 */
export class RizamoFormatConverter extends BaseFormatConverter {
  toAst(platformText: string): Root {
    return root(platformText ? [paragraph([text(platformText)])] : []);
  }

  fromAst(ast: Root): string {
    const linked = walkAst(structuredClone(ast), (node) => {
      if (node.type === "link") {
        const label = toPlainText(root([paragraph(node.children)])).trim();
        return text(!label || label === node.url ? node.url : `${label} (${node.url})`);
      }
      if (node.type === "image") return text(node.alt ? `${node.alt} (${node.url})` : node.url);
      if (node.type === "list") {
        // Plain text keeps a list's marks: "1. " for numbered steps, "- " for the rest.
        node.children.forEach((item, i) => {
          const mark = text(node.ordered ? `${(node.start ?? 1) + i}. ` : "- ");
          const first = item.children[0];
          if (first?.type === "paragraph") first.children.unshift(mark);
          else item.children.unshift(paragraph([mark]));
        });
      }
      return node;
    });
    return toPlainText(linked).trim();
  }

  /** A card as lines of text: its title, subtitle and content, and each link button as its label and address. Buttons that need a click are left out. */
  protected override cardToFallbackText(card: CardElement): string {
    const lines: string[] = [card.title ?? "", card.subtitle ?? ""];
    const add = (children: CardChild[]) => {
      for (const child of children) {
        if (child.type === "section") add(child.children);
        else if (child.type === "actions") {
          for (const action of child.children) if (action.type === "link-button") lines.push(`${action.label} (${action.url})`);
        } else lines.push(cardChildToFallbackText(child) ?? "");
      }
    };
    add(card.children);
    return this.fromMarkdown(lines.filter((line) => line.trim() !== "").join("\n"));
  }
}
