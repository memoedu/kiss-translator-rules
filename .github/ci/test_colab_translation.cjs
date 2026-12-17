const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright-core');

const notebook = 'https://colab.research.google.com/notebooks/link-regression.ipynb';
const subscription = 'https://rules.example.test/subscription.json';
const fixture = `<!doctype html><html lang="en"><body>
  <header id="toolbar"><p>Choose a notebook action.</p></header>
  <div class="notebook-cell-list">
    <div class="cell text notebook-cell"><div class="markdown">
      <p id="prose">Read the <a href="https://example.test/manual?q=notebook#start" target="_blank" rel="noopener">notebook manual</a>
        or <a href="#example">jump to the example</a>. Run <a href="/syntax"><code>print(value)</code></a> to see a value.</p>
      <pre id="fence"><code>print('Markdown code')</code></pre>
      <h2 id="example">A worked example</h2>
    </div></div>
    <div class="cell code notebook-cell">
      <div class="monaco-editor" id="editor"><p>print('Executable code')</p></div>
      <div class="output" id="output"><p>Original run output.</p></div>
    </div>
  </div>
</body></html>`;

async function startKiss(page, rules, selector = '#prose') {
  // Run the released KISS userscript. The fixture supplies storage and simulates the provider response.
  await page.evaluate(({ rules, subscription }) => {
    const requests = [];
    const values = new Map([
      ['KISS-Translator_setting_v2', JSON.stringify({
        injectRules: true,
        subrulesList: [{ url: subscription, selected: true }],
        checkUpdate: false,
      })],
      ['KISS-Translator_rules_v2', JSON.stringify([{
        pattern: '*', enabled: true, apiSlug: 'Google', fromLang: 'en',
        transOpen: 'true', transOnly: 'true', toLang: 'zh-CN',
      }])],
      [`KISS-Translator_rulescache_${subscription}`, JSON.stringify(rules)],
      ['KISS-Translator_sync', JSON.stringify({ subRulesSyncAt: Date.now() })],
    ]);
    window.fixtureRequests = requests;
    window.GM = {
      info: { script: { version: '2.2.8' } },
      getValue: key => values.get(key),
      setValue: (key, value) => values.set(key, value),
      deleteValue: key => values.delete(key),
      registerMenuCommand: () => 1,
      unregisterMenuCommand: () => {},
      xmlHttpRequest: options => {
        const url = new URL(options.url);
        if (url.hostname !== 'translate.googleapis.com' || url.pathname !== '/translate_a/single') {
          queueMicrotask(() => options.onerror?.({ status: 0, statusText: 'Fixture blocks network' }));
          return { abort() {} };
        }
        const text = url.searchParams.get('q') || '';
        requests.push(text);
        const translated = text
          .replace('Read the', '请阅读')
          .replace('notebook manual', '笔记本手册')
          .replace('jump to the example', '跳转到示例')
          .replace('A worked example', '完整示例');
        const responseText = JSON.stringify({ src: 'en', sentences: [{ trans: translated }] });
        queueMicrotask(() => options.onload({
          status: 200, statusText: 'OK', responseText, response: responseText,
          responseHeaders: 'content-type: application/json\r\n', finalUrl: options.url,
        }));
        return { abort() {} };
      },
    };
  }, { rules, subscription });
  await page.addScriptTag({ path: process.env.KISS_USERSCRIPT });

  const translated = page.locator(selector + ' kiss-translator .kiss-translator-inner');
  await translated.filter({ hasText: '请阅读' }).waitFor({ timeout: 12000 });
  return translated;
}

async function checkInlineMath(browser, rule) {
  const page = await browser.newPage();
  const url = 'https://www.mathacademy.com/tasks/1/lesson';
  const glyph = 'M0 10L0 0L8 8L16 0L16 10';
  const formula = `<mjx-container class="MathJax"><svg viewBox="0 0 16 10" width="16" height="10"><path d="${glyph}"/></svg></mjx-container>`;
  const body = `<!doctype html><html lang="en"><body><div class="step questionWidget">
    <div class="questionWidget-text">
      <p id="matrix">Read the matrix ${formula} carefully. Which columns belong to ${formula}?</p>
      <p id="vector">Read the vector <span class="MathJax">v</span> carefully. What is the length of <span class="MathJax">v</span>?</p>
      <mjx-container display="true" class="MathJax" id="display"><svg><path d="${glyph}"/></svg></mjx-container>
      <mjx-container id="html"><mjx-math>untouched display</mjx-math></mjx-container>
      <mjx-container id="ref"><svg><defs><path id="symbol" d="${glyph}"/></defs><use href="#symbol"/></svg></mjx-container>
      <input value="untouched answer">
    </div></div></body></html>`;
  await page.route('**/*', route => route.request().url() === url
    ? route.fulfill({ contentType: 'text/html', body }) : route.abort());
  await page.goto(url);
  const display = page.locator('#display, #html, #ref');
  const original = await display.evaluateAll(nodes => nodes.map(node => node.outerHTML));
  assert.deepEqual(await display.evaluateAll((nodes, rule) => nodes.map(node =>
    node.matches(rule.blockSelector) && !node.matches(rule.keepSelector)), rule), [true, true, true]);
  const matrix = await startKiss(page, [{ ...rule, apiSlug: 'Google', fromLang: 'en', transOpen: 'true' }], '#matrix');
  const vector = page.locator('#vector kiss-translator .kiss-translator-inner');
  await vector.filter({ hasText: '请阅读' }).waitFor({ timeout: 12000 });
  for (const element of [matrix, vector]) {
    assert.equal(await element.count(), 1, 'Keep the whole question in one translation');
    assert.equal(await element.evaluate(el => el.lastChild.textContent.trim()), '?');
  }
  // KISS strips custom tags. Check the actual rendered glyphs, not their wrappers.
  assert.deepEqual(await matrix.locator('svg:visible path').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('d'))), [glyph, glyph]);
  assert.deepEqual(await vector.locator('.MathJax:visible').allTextContents(), ['v', 'v']);
  const requests = await page.evaluate(() => window.fixtureRequests);
  assert.equal(requests.filter(text => /\{\{1\}\}.*\{\{2\}\}\?$/.test(text)).length, 2);
  assert.ok(requests.every(text => !text.includes('untouched')));
  assert.deepEqual(await display.evaluateAll(nodes => nodes.map(node => node.outerHTML)), original);
  assert.equal(await page.locator('input').inputValue(), 'untouched answer');
  await page.close();
}

async function openFixture(browser) {
  const page = await browser.newPage();
  await page.route('**/*', route => route.request().url() === notebook
    ? route.fulfill({ contentType: 'text/html', body: fixture })
    : route.abort());
  await page.goto(notebook);
  return page;
}

function visibleLinks(translated) {
  return translated.locator('a:visible').evaluateAll(anchors => anchors.map(anchor => ({
    href: anchor.getAttribute('href'),
    label: anchor.textContent,
    target: anchor.getAttribute('target'),
    rel: anchor.getAttribute('rel'),
  })));
}

async function run() {
  const rules = JSON.parse(fs.readFileSync('kiss-rules_v2.json', 'utf8').replace(/^\uFEFF/, ''));
  const colabRule = rules.find(rule => rule.enabled && rule.pattern === new URL(notebook).hostname);
  assert.ok(colabRule, 'Colab must have an enabled subscription rule');

  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXECUTABLE });
  try {
    // Before Colab was added to the subscription, KISS used the ordinary global rule on these pages.
    const originalPage = await openFixture(browser);
    const originalLinks = await visibleLinks(await startKiss(originalPage, []));
    await originalPage.close();

    const page = await openFixture(browser);
    const protectedNodes = page.locator('#toolbar, #fence, #editor, #output');
    const protectedBefore = await protectedNodes.evaluateAll(nodes => nodes.map(node => node.outerHTML));
    const translated = await startKiss(page, [{ ...colabRule, apiSlug: 'Google', fromLang: 'en', transOpen: 'true' }]);
    const links = await visibleLinks(translated);
    assert.deepEqual(links.slice(0, 2), originalLinks.slice(0, 2), 'Ordinary links must behave as before the Colab rule');
    assert.deepEqual(links.map(({ href, label }) => ({ href, label })), [
      { href: 'https://example.test/manual?q=notebook#start', label: '笔记本手册' },
      { href: '#example', label: '跳转到示例' },
      { href: '/syntax', label: 'print(value)' },
    ], 'Visible translated prose must retain link destinations and labels');
    await translated.getByRole('link', { name: '跳转到示例' }).click();
    assert.equal(new URL(page.url()).hash, '#example');
    assert.equal(await translated.locator('a[href="/syntax"] code').textContent(), 'print(value)');
    assert.deepEqual(await protectedNodes.evaluateAll(nodes => nodes.map(node => node.outerHTML)), protectedBefore);
    const requests = await page.evaluate(() => window.fixtureRequests);
    assert.ok(requests.some(text => text.includes('notebook manual')));
    assert.ok(requests.every(text => !/Markdown code|Executable code|Original run output|notebook action|print\(value\)/.test(text)));
    console.log('KISS rendered linked Chinese prose and kept code, output, and toolbar intact.');
    await checkInlineMath(browser, rules.find(rule => rule.enabled && rule.pattern === 'www.mathacademy.com'));
    console.log('Inline MathJax stays with its sentence. Display math and answer controls are unchanged.');
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
