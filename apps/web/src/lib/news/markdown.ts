/**
 * Tiny markdown-ish renderer for news bodies (Task A3) — deliberately no
 * dependency. The stored body is plain text where:
 *   - a line starting with "## " becomes a section heading
 *   - blank lines separate paragraphs
 *   - everything else is paragraph text (single newlines join with a space)
 * Nothing is ever interpreted as HTML — rendering goes through React text
 * nodes, so bodies are XSS-inert by construction.
 *
 * Client-safe pure functions (no node APIs, no drizzle) — imported by server
 * pages and reusable in a future client-side preview.
 */

export interface NewsBlock {
  type: "h2" | "p";
  text: string;
}

/** Parse a news body into renderable blocks. */
export function parseNewsBody(body: string): NewsBlock[] {
  const blocks: NewsBlock[] = [];
  let paragraph: string[] = [];

  const flush = () => {
    if (paragraph.length > 0) {
      blocks.push({ type: "p", text: paragraph.join(" ") });
      paragraph = [];
    }
  };

  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") {
      flush();
    } else if (line.startsWith("## ")) {
      flush();
      const heading = line.slice(3).trim();
      if (heading !== "") blocks.push({ type: "h2", text: heading });
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
}

/**
 * First paragraph (headings skipped) trimmed to `max` chars on a word
 * boundary — the list-card excerpt.
 */
export function excerptFromBody(body: string, max = 180): string {
  const first = parseNewsBody(body).find((block) => block.type === "p");
  if (!first) return "";
  if (first.text.length <= max) return first.text;
  const cut = first.text.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > max * 0.6 ? lastSpace : max).trimEnd()}…`;
}

/** "Welcome to the Portal!" → "welcome-to-the-portal" (ascii slug). */
export function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .normalize("NFKD")
      // eslint-disable-next-line no-control-regex
      .replace(/[^\x00-\x7f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "post"
  );
}
