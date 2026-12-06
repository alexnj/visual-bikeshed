import * as assert from 'assert';
import { inlineStylesheets } from '../inline-stylesheets';

/**
 * The preview puts a spec's linked stylesheets in the page itself, since in
 * some editors the webview loads nothing from w3.org (#32). These serve the
 * stylesheets from a map, with no network.
 */
function server(files: Record<string, string>) {
  const fetched: string[] = [];
  const fetchText = async (url: string) => {
    fetched.push(url);
    if (!(url in files)) {
      throw new Error(`404 ${url}`);
    }
    return files[url];
  };
  return { fetchText, fetched };
}

const ED = 'https://www.w3.org/StyleSheets/TR/2021/W3C-ED';
const DARK = 'https://www.w3.org/StyleSheets/TR/2021/dark.css';
const BASE = 'https://www.w3.org/StyleSheets/TR/2021/base.css';

suite('Inlined stylesheets', () => {
  test('a linked stylesheet goes in the page, its imports and urls resolved', async () => {
    const { fetchText } = server({
      [ED]: '@import "base.css";\nbody { background-image: url(logos/ED.svg); }',
      [BASE]: 'body { color: black; }\n.w { background: url("../2016/logos/W3C"); }',
    });
    const html = await inlineStylesheets(`<head><link href="${ED}" rel="stylesheet"></head>`, fetchText);
    assert.ok(!html.includes('<link'), html);
    assert.ok(html.includes('body { color: black; }'), html);
    assert.ok(html.includes('url("https://www.w3.org/StyleSheets/TR/2016/logos/W3C")'), html);
    assert.ok(html.includes('url(https://www.w3.org/StyleSheets/TR/2021/logos/ED.svg)'), html);
    assert.ok(html.indexOf('color: black') < html.indexOf('ED.svg'), 'the import comes first');
  });

  test('a stylesheet for a media keeps its media', async () => {
    const { fetchText } = server({ [DARK]: ':root { --text: white; }' });
    const html = await inlineStylesheets(
      `<link href="${DARK}" media="(prefers-color-scheme: dark)" rel="stylesheet" type="text/css">`,
      fetchText
    );
    assert.strictEqual(
      html,
      `<style media="(prefers-color-scheme: dark)">/* ${DARK} */\n:root { --text: white; }\n</style>`
    );
  });

  test('an import for a media is wrapped in it', async () => {
    const { fetchText } = server({ [ED]: '@import url(base.css) print;', [BASE]: 'a { color: red; }' });
    const html = await inlineStylesheets(`<link rel=stylesheet href=${ED}>`, fetchText);
    assert.ok(html.includes('@media print {\na { color: red; }\n}'), html);
  });

  test('a stylesheet that can\'t be fetched keeps its link', async () => {
    const { fetchText } = server({ [DARK]: 'a { color: red; }' });
    const page = `<link href="${ED}" rel="stylesheet"><link href="${DARK}" rel="stylesheet">`;
    const html = await inlineStylesheets(page, fetchText);
    assert.ok(html.startsWith(`<link href="${ED}" rel="stylesheet"><style>`), html);
  });

  test('other links, and relative or alternate stylesheets, are left alone', async () => {
    const { fetchText, fetched } = server({});
    const page = [
      '<link href="https://example.com/" rel="canonical">',
      '<link href="local.css" rel="stylesheet">',
      `<link href="${ED}" rel="alternate stylesheet" title="Other">`,
    ].join('');
    assert.strictEqual(await inlineStylesheets(page, fetchText), page);
    assert.deepStrictEqual(fetched, []);
  });

  test('an import cycle ends', async () => {
    const { fetchText } = server({ [ED]: '@import "base.css"; x {}', [BASE]: '@import "W3C-ED"; y {}' });
    const html = await inlineStylesheets(`<link href="${ED}" rel="stylesheet">`, fetchText);
    assert.ok(html.includes('y {}') && html.includes('x {}'), html);
  });

  test('a stylesheet can\'t end the style element early', async () => {
    const { fetchText } = server({ [ED]: '/* </style><script>alert(1)</script> */' });
    const html = await inlineStylesheets(`<link href="${ED}" rel="stylesheet">`, fetchText);
    assert.ok(!html.includes('</style><script>'), html);
  });
});
