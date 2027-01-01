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

async function installKiss(page, rules, transOpen) {
  // Run the released KISS userscript. The fixture supplies storage and simulates the provider response.
  await page.evaluate(({ rules, subscription, transOpen }) => {
    const requests = [];
    const values = new Map([
      ['KISS-Translator_setting_v2', JSON.stringify({
        injectRules: true,
        subrulesList: [{ url: subscription, selected: true }],
        checkUpdate: false,
      })],
      ['KISS-Translator_rules_v2', JSON.stringify([{
        pattern: '*', enabled: true, apiSlug: 'Google', fromLang: 'en',
        transOpen, autoScan: 'false', scanAll: 'false', transOnly: 'true', toLang: 'zh-CN',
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
        let translated = text
          .replace('Read the', '请阅读')
          .replace('notebook manual', '笔记本手册')
          .replace('jump to the example', '跳转到示例')
          .replace('A worked example', '完整示例');
        if (text.includes('Read the determinant')) {
          // Some providers omit or rewrite formula placeholders in fluent output.
          translated = '请阅读行列式，然后判断等式是否成立。';
        }
        if (text.includes('Read the rule')) translated = '请阅读规则';
        const responseText = JSON.stringify({ src: 'en', sentences: [{ trans: translated }] });
        queueMicrotask(() => options.onload({
          status: 200, statusText: 'OK', responseText, response: responseText,
          responseHeaders: 'content-type: application/json\r\n', finalUrl: options.url,
        }));
        return { abort() {} };
      },
    };
  }, { rules, subscription, transOpen });
  await page.addScriptTag({ path: process.env.KISS_USERSCRIPT });
}

async function startKiss(page, rules, selector = '#prose') {
  await installKiss(page, rules, 'true');
  const translated = page.locator(selector + ' kiss-translator .kiss-translator-inner');
  await translated.filter({ hasText: '请阅读' }).waitFor({ timeout: 12000 });
  return translated;
}

async function checkManualTranslation(browser, rule) {
  const page = await browser.newPage();
  const url = `https://${rule.pattern}/lesson`;
  const body = `<!doctype html><html lang="en"><body>
    <div id="steps"><div class="step" id="initial-step"><p id="prose">Read the lesson instructions.</p></div></div>
    <div id="unmatched">Unmatched plain text outside the lesson.</div>
  </body></html>`;
  await page.route('**/*', route => route.request().url() === url
    ? route.fulfill({ contentType: 'text/html', body }) : route.abort());
  const rules = [{ ...rule, apiSlug: 'Google', fromLang: 'en' }];
  const toggle = () => page.evaluate(() => document.dispatchEvent(new CustomEvent('kiss_translator', {
    bubbles: true, detail: { action: 'toggle_translate' },
  })));
  const install = async () => {
    await installKiss(page, rules, 'false');
    await page.waitForSelector('#kt-content-fab-button', { state: 'attached', timeout: 8000 });
  };
  const assertIdle = async (count) => {
    // Allow the queued mutation and translation work to run before checking.
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => window.fixtureRequests.length), count);
    assert.equal(await page.locator('kiss-translator .kiss-translator-inner').count(), 0);
  };
  try {
    await page.goto(url);
    await install();
    await assertIdle(0);
    await toggle();
    const translation = page.locator('#prose .kiss-translator-inner');
    await translation.filter({ hasText: '请阅读' }).waitFor({ timeout: 12000 });
    if (rule.pattern === 'www.mathacademy.com') {
      await page.evaluate(() => {
        document.querySelector('#steps').insertAdjacentHTML('beforeend', `
          <div class="step"><h3 id="late-heading">Read the new topic heading.</h3>
            <div id="late-body">Read the newly mounted explanation.</div>
            <input id="late-answer" value="original answer">
          </div>`);
        document.body.insertAdjacentHTML('beforeend', '<p id="late-navigation">Unmatched plain text outside the lesson.</p>');
      });
      for (const selector of ['#late-heading', '#late-body']) {
        await page.locator(`${selector} .kiss-translator-inner`).filter({ hasText: '请阅读' }).waitFor({ timeout: 12000 });
        assert.ok(!(await page.locator(selector).innerText()).includes('Read the'));
      }
      assert.equal(await page.locator('#late-navigation kiss-translator').count(), 0);
      assert.equal(await page.locator('#late-answer').inputValue(), 'original answer');
      await page.locator('#late-answer').fill('editable answer');
      assert.equal(await page.locator('#late-answer').inputValue(), 'editable answer');
    }
    assert.ok((await page.evaluate(() => window.fixtureRequests)).every(text => !text.includes('Unmatched plain text')));
    await toggle();
    await translation.waitFor({ state: 'detached', timeout: 8000 });
    const count = await page.evaluate(() => window.fixtureRequests.length);
    await page.locator('#initial-step').evaluate(el => el.insertAdjacentHTML('beforeend', '<p>Read the next lesson.</p>'));
    await assertIdle(count);
    await page.reload();
    await install();
    await assertIdle(0);
  } finally {
    await page.close();
  }
}

async function checkInlineMath(browser, rule) {
  assert.equal(rule.transOnly, 'true');
  assert.equal(rule.scanAll, 'false');
  const page = await browser.newPage();
  const url = 'https://www.mathacademy.com/tasks/1/lesson';
  const glyph = 'M0 10L0 0L8 8L16 0L16 10';
  const formula = `<mjx-container class="MathJax"><svg viewBox="0 0 16 10" width="16" height="10"><path d="${glyph}"/></svg></mjx-container>`;
  const courseFormula = `<span class="c676"><svg role="img" aria-labelledby="ma-title" width="16" height="10" viewBox="0 0 16 10"><title id="ma-title">30</title><defs><path id="ma-digit" d="${glyph}"/></defs><g><use href="#ma-digit"/></g></svg></span>`;
  const body = `<!doctype html><html lang="en"><body><div id="stepsFrame"><div><div class="step questionWidget">
    <div class="questionWidget-text">
      <p id="matrix">Read the matrix ${formula} carefully. Which columns belong to ${formula}?</p>
      <p id="course-svg">Read the number ${courseFormula} in the sentence.</p>
      <p id="vector">Read the vector <span class="MathJax">v</span> carefully. What is the length of <span class="MathJax">v</span>?</p>
      <p id="determinant">Read the determinant ${formula}, then compare it with ${formula} and ${formula}.</p>
      <p id="trailing"><em>Read the rule ${formula} and use this equation:
        <span class="mjpage mjpage__block"><svg width="16" height="10"><path d="M0 0L16 10"/></svg></span></em></p>
      <mjx-container display="true" class="MathJax" id="display"><svg><path d="${glyph}"/></svg></mjx-container>
      <mjx-container id="html"><mjx-math>untouched display</mjx-math></mjx-container>
      <mjx-container id="ref"><svg><defs><path id="symbol" d="${glyph}"/></defs><use href="#symbol"/></svg></mjx-container>
      <div class="freeResponseLine"><input value="untouched answer"><button id="submit">Submit</button></div>
    </div></div>
    </div><div id="later" hidden><div class="step"><div class="example">
      <div class="c1022"><div class="c1024">Read the example heading.</div><button>?</button></div>
      <div class="c387">Read the explanation heading.</div><p>Read the next explanation.</p>
    </div></div></div>
    </div><p id="unrelated">Read the navigation text.</p></body></html>`;
  await page.route('**/*', route => route.request().url() === url
    ? route.fulfill({ contentType: 'text/html', body }) : route.abort());
  await page.goto(url);
  const display = page.locator('#display, #html, #ref');
  const original = await display.evaluateAll(nodes => nodes.map(node => node.outerHTML));
  assert.deepEqual(await display.evaluateAll((nodes, rule) => nodes.map(node =>
    node.matches(rule.blockSelector) && !node.matches(rule.keepSelector)), rule), [true, true, true]);
  await page.evaluate(() => {
    window.originalFormulas = [...document.querySelectorAll('#matrix mjx-container, #course-svg svg, #vector .MathJax, #determinant mjx-container, #trailing .mjpage svg')];
  });
  await startKiss(page, [{ ...rule, apiSlug: 'Google', fromLang: 'en', transOpen: 'true' }], '#matrix');
  const courseSvg = page.locator('#course-svg svg[role=img]');
  await courseSvg.waitFor({ timeout: 12000 });
  assert.equal(await courseSvg.locator('use').count(), 1);
  assert.equal(await courseSvg.getAttribute('aria-labelledby'), 'ma-title');
  assert.ok(await courseSvg.evaluate(el => el.getBBox().width > 0 && el.getBBox().height > 0));
  for (const selector of ['#matrix', '#course-svg', '#vector', '#determinant', '#trailing']) {
    await page.locator(selector + ' .kiss-translator-inner').filter({ hasText: '请阅读' }).waitFor({ timeout: 12000 });
  }
  assert.deepEqual(await page.locator('#matrix svg:visible path').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('d'))), [glyph, glyph]);
  assert.deepEqual(await page.locator('#vector .MathJax:visible').allTextContents(), ['v', 'v']);
  assert.ok(!(await page.locator('#matrix').innerText()).includes('Read the matrix'));
  const requests = await page.evaluate(() => window.fixtureRequests);
  assert.ok(requests.every(text => !/\{\{\d+\}\}/.test(text)), 'Native formulas stay outside the translation payload');
  assert.ok(requests.every(text => !text.includes('untouched')));
  assert.deepEqual(await display.evaluateAll(nodes => nodes.map(node => node.outerHTML)), original);
  assert.equal(await page.locator('input').inputValue(), 'untouched answer');
  assert.equal(await page.locator('#determinant svg:visible').count(), 3);
  await page.waitForFunction(() => {
    const native = [...document.querySelectorAll('#trailing svg')].filter(svg =>
      svg.getClientRects().length && getComputedStyle(svg).visibility === 'visible');
    return native.length === 2 && window.originalFormulas.every(
      node => node.isConnected && !node.closest('kiss-translator'));
  }, null, { timeout: 12000 });
  assert.equal(await page.locator('#trailing svg:visible').count(), 2,
    JSON.stringify(await page.locator('#trailing').evaluate(el => [...el.querySelectorAll('svg')].map(svg => ({
      underTranslation: !!svg.closest('kiss-translator'), parent: svg.parentElement.localName,
      classes: svg.parentElement.className, shape: svg.querySelector('path')?.getAttribute('d'),
    })))));
  assert.ok(await page.evaluate(() => window.originalFormulas.every(
    node => node.isConnected && !node.closest('kiss-translator'))));
  assert.equal(await page.locator('#unrelated kiss-translator').count(), 0);
  await page.locator('input').fill('still editable');
  assert.equal(await page.locator('input').inputValue(), 'still editable');
  assert.equal(await page.locator('#submit').isEnabled(), true);
  await page.close();
}

async function checkPhysicsMath(browser, rule) {
  const page = await browser.newPage();
  const url = 'https://physicsgraph.com/question-types/scientific-notation';
  const formula = '<span class="katex"><span class="katex-mathml"><math><semantics><mn>0.0000025</mn><annotation encoding="application/x-tex">q=0.0000025</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">0.0000025 C</span></span>';
  const body = `<!doctype html><html lang="en"><body>
    <div class="lesson-content-container"><p id="prose">Read the determinant ${formula} and express the charge.</p>
    <p id="nested"><em>Read the rule ${formula} and use the equation.</em></p></div>
    <div class="lesson-content-container"><div id="inline-controls">Read the physical quantity ${formula} and fill in
      <span><span><input id="inline-value" value=""></span></span> and select the unit
      <span><span aria-hidden="true">Measurement label</span><button id="unit" class="col-start-1 row-start-1"><span class="lesson-content-container" id="selected-unit">Select a unit</span></button></span>.
      Read the equation <span><span data-equation-input-sizing="expected-answer"><span aria-hidden="true">measuring</span><math-field id="equation"></math-field></span></span>.</div></div>
    <button id="unit-option"><span class="lesson-content-container">Read the unit</span></button>
    <div class="question-content"><p id="question">Read the question ${formula} and calculate the charge.</p>
    <p id="control">Read the answer instructions <span><input id="coefficient" value="2.5"></span></p></div>
    <p id="unrelated">Read the unrelated navigation text.</p><button id="submit">Submit Answer</button><footer>Read the footer.</footer>
    </body></html>`;
  await page.route('**/*', route => route.request().url() === url
    ? route.fulfill({ contentType: 'text/html', body }) : route.abort());
  try {
    await page.goto(url);
    await page.evaluate(() => { window.originalPhysicsNodes = [...document.querySelectorAll('.katex, #coefficient, #inline-value, #unit, #equation')]; });
    await startKiss(page, [{ ...rule, apiSlug: 'Google', fromLang: 'en', transOpen: 'true' }]);
    for (const selector of ['#prose', '#nested', '#question', '#control', '#inline-controls']) {
      await page.locator(selector + ' .kiss-translator-inner').filter({ hasText: '请阅读' }).first().waitFor({ timeout: 12000 }).catch(async error => {
        console.error(`${selector}: ${await page.locator(selector).innerText()}\nRequests: ${JSON.stringify(await page.evaluate(() => window.fixtureRequests))}`);
        throw error;
      });
    }
    assert.equal(await page.locator('.katex:visible').count(), 4);
    assert.ok(await page.evaluate(() => window.originalPhysicsNodes.every(node => node.isConnected && !node.closest('kiss-translator'))));
    assert.ok((await page.evaluate(() => window.fixtureRequests)).every(text => !/\{\{\d+\}\}|0\.0000025/.test(text)));
    assert.equal(await page.locator('#unrelated kiss-translator, footer kiss-translator, #submit kiss-translator').count(), 0);
    assert.ok(!(await page.locator('#inline-controls').innerText()).includes('Read the physical quantity'));
    assert.ok(!(await page.locator('#inline-controls').innerText()).includes('Read the equation'));
    assert.equal(await page.locator('#equation kiss-translator').count(), 0);
    const optionTranslation = page.locator('#unit-option .kiss-translator-inner');
    await optionTranslation.filter({ hasText: '请阅读' }).waitFor({ timeout: 12000 });
    assert.equal(await page.locator('#unit kiss-translator').count(), 0);
    await page.evaluate(() => {
      const option = document.querySelector('#unit-option');
      option.addEventListener('click', () => { document.querySelector('#selected-unit').firstChild.textContent = 'Newton'; });
    });
    await page.locator('#unit-option').click();
    assert.equal(await page.locator('#unit').innerText(), 'Newton');
    await page.locator('#unit').click();
    await page.locator('#inline-value').fill('9.8');
    assert.equal(await page.locator('#inline-value').inputValue(), '9.8');
    await page.locator('#coefficient').fill('3.5');
    assert.equal(await page.locator('#coefficient').inputValue(), '3.5');
    assert.equal(await page.locator('#submit').isEnabled(), true);
  } finally {
    await page.close();
  }
}

async function checkJupyter(browser, rule) {
  assert.ok(rule?.enabled && rule.transOpen === '*', 'Parent and child must inherit the same translation switch');
  const page = await browser.newPage();
  const host = 'https://www.codecademy.com/exercises/fixture';
  const notebookUrl = 'https://workspace-123.cc-propeller.cloud/notebooks/lesson.ipynb';
  const html = `<!doctype html><html lang="en"><body>
    <header><p>Notebook controls</p></header>
    <div id="notebook-container">
      <div class="cell text_cell rendered">
        <div class="input_area"><div class="CodeMirror"><p>Original markdown source</p></div></div>
        <div class="text_cell_render rendered_html">
          <details><summary>Notebook help</summary><ol><li>Read the <a href="/help">notebook manual</a></li></ol></details>
          <h4 id="example">A worked example<a class="anchor-link" href="#example">¶</a></h4>
          <p id="instruction">Read the values <code>[5, 8]</code> using <code>model.data</code> and <code>group_id</code>.</p>
          <pre><code>Original code block</code></pre>
          <p>Read the equation <span class="MathJax">Original formula</span> to check the result.</p>
        </div>
      </div>
      <div class="cell code_cell"><div class="CodeMirror"><p>Original code input</p></div>
        <div class="output_area rendered_html"><p>Original output</p></div></div>
    </div></body></html>`;
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url === host) return route.fulfill({ contentType: 'text/html', body: `<p>Read the lesson instructions.</p><iframe width="860" height="650" src="${notebookUrl}"></iframe>` });
    if (url === notebookUrl) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
    return route.abort();
  });
  await page.goto(host);
  const frame = page.frame({ url: notebookUrl });
  const protectedNodes = frame.locator('header, .input_area, pre, .MathJax, .code_cell');
  const before = await protectedNodes.evaluateAll(nodes => nodes.map(node => node.outerHTML));
  const rules = [{ ...rule, apiSlug: 'Google', fromLang: 'en' }];
  await installKiss(frame, rules, 'false');
  await installKiss(page, rules, 'false');
  await page.waitForSelector('#kt-content-fab-button', { state: 'attached', timeout: 8000 });
  const toggle = () => page.evaluate(() => document.dispatchEvent(new CustomEvent('kiss_translator', {
    bubbles: true, detail: { action: 'toggle_translate' },
  })));
  const prose = frame.locator('#instruction .kiss-translator-inner').filter({ hasText: '请阅读' });
  const parent = page.locator('p .kiss-translator-inner').filter({ hasText: '请阅读' });
  await toggle();
  await Promise.all([parent, prose].map(node => node.waitFor({ timeout: 12000 })));
  assert.deepEqual(await prose.locator('code').allTextContents(), ['[5, 8]', 'model.data', 'group_id']);
  await frame.locator('summary').click();
  const help = frame.locator('details li kiss-translator a');
  await help.waitFor({ timeout: 12000 });
  assert.equal(await help.getAttribute('href'), '/help');
  assert.equal(await help.innerText(), '笔记本手册');
  await frame.locator('h4 .kiss-translator-inner').filter({ hasText: '完整示例' }).waitFor({ timeout: 12000 });
  assert.equal(await frame.locator('h4 .anchor-link').getAttribute('href'), '#example');
  await frame.locator('.text_cell_render').evaluate(el => el.insertAdjacentHTML('beforeend',
    '<p id="added" style="margin-top:900px">Read the next section after editing.</p>'));
  await frame.locator('#added').scrollIntoViewIfNeeded();
  await frame.locator('#added kiss-translator').filter({ hasText: '请阅读' }).waitFor({ timeout: 12000 });
  assert.deepEqual(await protectedNodes.evaluateAll(nodes => nodes.map(node => node.outerHTML)), before);
  const requests = await frame.evaluate(() => window.fixtureRequests);
  assert.ok(requests.every(text => !/Original|Notebook controls|group_id|model\.data|5, 8/.test(text)));
  await toggle();
  await Promise.all([parent, prose].map(node => node.waitFor({ state: 'detached', timeout: 8000 })));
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
    await checkJupyter(browser, rules.find(rule => rule.pattern === '*.cc-propeller.cloud/notebooks/'));
    console.log('Embedded Jupyter instructions, help and new text translated with protected code and output.');
    await checkInlineMath(browser, rules.find(rule => rule.enabled && rule.pattern === 'www.mathacademy.com'));
    console.log('Inline MathJax stays with its sentence. Display math and answer controls are unchanged.');
    await checkPhysicsMath(browser, rules.find(rule => rule.enabled && rule.pattern === 'physicsgraph.com'));
    console.log('PhysicsGraph KaTeX stays native with translated text and editable controls.');
    for (const pattern of ['www.mathacademy.com', 'hyperskill.org']) {
      await checkManualTranslation(browser, rules.find(rule => rule.enabled && rule.pattern === pattern));
      console.log(`${pattern}: startup, manual translation, disable, dynamic content and reload verified.`);
    }
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
