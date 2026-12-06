/**
 * A compiled spec links its stylesheets on w3.org (`W3C-ED`, `cg-draft`,
 * `dark.css`). In some editors the preview's webview loads nothing from
 * w3.org, while the extension host, which compiled the spec there, reaches it
 * fine, and the spec renders as if it had no CSS (#32). So the extension
 * fetches each stylesheet the spec links, and puts it in the page as a
 * `<style>`, where its `<link>` was.
 */

/** Fetches a URL's text, or throws. */
export type FetchText = (url: string) => Promise<string>;

const LINK = /<link\b[^>]*>/gi;
const ATTRIBUTE = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const IMPORT = /@import\s+(?:url\(\s*(["']?)([^"')]*)\1\s*\)|(["'])([^"']*)\3)\s*([^;]*);/gi;
const URL_REFERENCE = /url\(\s*(["']?)([^"')]*)\1\s*\)/gi;
const MAX_IMPORT_DEPTH = 5;

function attributes(tag: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, name, double, single, bare] of tag.slice('<link'.length).matchAll(ATTRIBUTE)) {
    found.set(name.toLowerCase(), (double ?? single ?? bare ?? '').replace(/&amp;/g, '&'));
  }
  return found;
}

function absolute(reference: string, base: string): string {
  try {
    return new URL(reference, base).href;
  } catch {
    return reference;
  }
}

/**
 * A stylesheet's text, with its `@import`s inlined and its `url(...)`s made
 * absolute, since the page it goes in isn't where it came from.
 */
async function resolveStylesheet(
  url: string,
  fetchText: FetchText,
  seen: Set<string>
): Promise<string> {
  let css = await fetchText(url);
  const imports = [...css.matchAll(IMPORT)];
  const inlined = await Promise.all(
    imports.map(async ([, , urlForm, , stringForm, media]) => {
      const imported = absolute(urlForm ?? stringForm, url);
      if (seen.has(imported) || seen.size >= MAX_IMPORT_DEPTH) {
        return '';
      }
      const text = await resolveStylesheet(imported, fetchText, new Set([...seen, imported]));
      return media.trim() ? `@media ${media.trim()} {\n${text}\n}` : text;
    })
  );
  imports.forEach((match, i) => {
    css = css.replace(match[0], () => inlined[i]);
  });
  return css.replace(URL_REFERENCE, (match, quote: string, reference: string) =>
    /^(data:|#)/i.test(reference) ? match : `url(${quote}${absolute(reference, url)}${quote})`
  );
}

/**
 * The page, with each `http(s)` stylesheet it links in a `<style>` of its
 * own. A stylesheet that can't be fetched keeps its `<link>`.
 */
export async function inlineStylesheets(html: string, fetchText: FetchText): Promise<string> {
  const links = [...html.matchAll(LINK)].flatMap(([tag]) => {
    const attrs = attributes(tag);
    const rel = (attrs.get('rel') ?? '').toLowerCase().split(/\s+/);
    const href = attrs.get('href') ?? '';
    if (!rel.includes('stylesheet') || rel.includes('alternate') || !/^https?:\/\//i.test(href)) {
      return [];
    }
    return [{ tag, href, media: attrs.get('media') }];
  });
  const styles = await Promise.all(
    links.map(async ({ href, media }) => {
      try {
        const css = await resolveStylesheet(href, fetchText, new Set([href]));
        const mediaAttribute = media ? ` media="${media.replace(/"/g, '&quot;')}"` : '';
        return `<style${mediaAttribute}>/* ${href} */\n${css.replace(/<\/style/gi, '<\\/style')}\n</style>`;
      } catch (error) {
        console.error(`couldn't inline ${href}`, error);
        return undefined;
      }
    })
  );
  let result = html;
  links.forEach(({ tag }, i) => {
    const style = styles[i];
    if (style !== undefined) {
      result = result.replace(tag, () => style);
    }
  });
  return result;
}
