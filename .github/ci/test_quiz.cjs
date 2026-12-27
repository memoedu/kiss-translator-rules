const assert = require('node:assert/strict');
const fs = require('node:fs');
const {chromium} = require('playwright-core');

async function checkColab(page, rule) {
  assert.ok(rule?.enabled, 'Colab must have an enabled subscription rule');
  assert.equal(rule.autoScan, 'false');
  assert.equal(rule.scanAll, 'false');
  assert.equal(rule.transTitle, 'false');

  await page.setContent(`
    <header><p id="toolbar">Notebook controls</p></header>
    <div class="notebook-cell-list">
      <div class="cell text notebook-cell">
        <div class="markdown"><span>
          <h1 id="heading">Notebook introduction</h1>
          <p id="paragraph">Call <code id="inline-code">print()</code> to show a value.</p>
          <ul><li id="list-item">A first example</li></ul>
          <table><tr><td id="table-cell">An example value</td></tr></table>
        </span><pre id="fenced-code"><code>print('Example output')</code></pre></div>
        <div class="monaco-editor"><p id="markdown-source">Raw markdown</p></div>
      </div>
      <div class="cell code notebook-cell">
        <div class="monaco-editor"><p id="code-editor">print('Hello world')</p></div>
        <div class="output"><div class="markdown"><p id="output">Hello world</p></div></div>
      </div>
    </div>`);

  const result = await page.evaluate(rule => {
    const selected = () => Array.from(document.querySelectorAll(rule.rootsSelector))
      .flatMap(root => Array.from(root.querySelectorAll(rule.selector)))
      .filter(node => !node.closest(rule.ignoreSelector))
      .map(node => node.id);
    const initial = selected();
    const cells = document.querySelector('.notebook-cell-list');
    cells.insertAdjacentHTML('beforeend', `
      <div class="cell text"><div class="markdown"><p id="new-paragraph">More prose</p></div></div>
      <div class="cell code"><div class="output"><p id="new-output">More output</p></div></div>`);
    return {
      initial,
      afterInsertion: selected(),
      protected: ['markdown-source', 'code-editor', 'output', 'new-output', 'fenced-code']
        .every(id => document.getElementById(id).closest(rule.ignoreSelector)),
      keepsInlineCode: document.getElementById('inline-code').matches(rule.keepSelector),
    };
  }, rule);

  const prose = ['heading', 'paragraph', 'list-item', 'table-cell'];
  assert.deepEqual(result.initial, prose);
  assert.deepEqual(result.afterInsertion, [...prose, 'new-paragraph']);
  assert.ok(result.protected && result.keepsInlineCode, 'Colab code and output must be preserved');
}

(async () => {
  const rules = JSON.parse(fs.readFileSync('kiss-rules_v2.json', 'utf8').replace(/^\uFEFF/, ''));
  const patterns = rules.map(r => r.pattern);
  assert.equal(new Set(patterns).size, patterns.length);
  for (const rule of rules) {
    for (const key of ['transOpen', 'autoScan']) {
      assert.ok(['false', '*'].includes(rule[key]), `${rule.pattern} must not override the global manual setting for ${key}`);
    }
  }
  const math = rules.find(r => r.enabled && r.pattern === new URL('https://www.mathacademy.com/quiz').hostname);
  assert.ok(math && rules.some(r => r.enabled && r.pattern === 'hyperskill.org'));
  const browser = await chromium.launch({headless:true, executablePath: process.env.CHROME_EXECUTABLE});
  try {
    const page = await browser.newPage();
    await page.setContent('<div id="questions"><div class="question" hidden><div class="questionText"><p>Choose a result</p><math></math></div><table class="choicesTable"><tr><td class="choiceLetter">A</td><td class="choiceText">Five</td></tr></table><input></div></div>');
    await page.evaluate(rules => {
      for (const rule of rules) for (const key of ['selector','blockSelector','ignoreSelector','keepSelector','rootsSelector']) {
        if (rule[key]) {
          // KISS subscriptions prefix selectors with + (add) or - (remove) when merging rules.
          const css = rule[key].replace(/(^|,)(\s*)[+-](?=[^\s])/g, '$1$2');
          document.querySelectorAll(css);
        }
      }
      window.scans=0;
      const panel = document.querySelector('.question');
      new MutationObserver(records => {
        window.scans += records.flatMap(r=>[...r.addedNodes]).filter(n=>n.nodeType===3 && n.data==='').length;
      }).observe(panel,{childList:true});
    }, rules);
    await page.addScriptTag({content:math.injectJs});
    await page.waitForFunction(()=>document.documentElement.hasAttribute('data-memoedu-step-scan'));
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    assert.equal(await page.evaluate(()=>window.scans),0);
    // A native hidden toggle alone must suffice, even after the initial scan.
    await page.evaluate(() => { document.querySelector('.question').hidden = false; });
    await page.waitForFunction(() => window.scans === 1, null, {timeout: 3000});
    await page.evaluate(() => {
      const questions = document.querySelector('#questions');
      questions.hidden = true;
      questions.insertAdjacentHTML('beforeend', '<div class="question"><p>Second question</p></div>');
      const second = questions.lastElementChild;
      window.secondScans = 0;
      new MutationObserver(records => {
        window.secondScans += records.flatMap(r => [...r.addedNodes])
          .filter(n => n.nodeType === 3 && n.data === '').length;
      }).observe(second, {childList:true});
    });
    assert.equal(await page.evaluate(() => window.secondScans), 0);
    await page.evaluate(() => { document.querySelector('#questions').hidden = false; });
    await page.waitForFunction(() => window.secondScans === 1, null, {timeout: 3000});
    assert.equal(await page.evaluate(() => window.scans), 1, 'already visible questions scan only once');
    await page.evaluate(() => {
      const panel = document.createElement('div');
      panel.className = 'question';
      panel.style.display = 'none';
      document.querySelector('#questions').append(panel);
      window.styleScanned = false;
      new MutationObserver(() => { window.styleScanned = true; }).observe(panel, {childList:true});
    });
    assert.equal(await page.evaluate(() => window.styleScanned), false);
    await page.evaluate(() => { document.querySelector('.question:last-child').style.display = 'block'; });
    await page.waitForFunction(() => window.styleScanned, null, {timeout: 3000});
    await page.evaluate(() => {
      document.querySelector('.questionText').insertAdjacentHTML('beforeend',
        '<span class="mjpage"><svg><defs><path id="glyph"/></defs>' +
        '<use href="#glyph" x="5"/><use href="other.svg#glyph"/></svg></span>');
    });
    await page.evaluate(() => document.querySelector('#glyph').setAttribute('d', 'M0 0L2 3'));
    await page.waitForSelector('[data-memoedu-math-glyph] path', {state:'attached', timeout:3000});
    assert.deepEqual(await page.evaluate(() => [
      document.querySelector('[data-memoedu-math-glyph] path').getAttribute('d'),
      document.querySelector('[data-memoedu-math-glyph] g').getAttribute('transform'),
      ...Array.from(document.querySelectorAll('.mjpage use'), use => use.getAttribute('href')),
    ]), ['M0 0L2 3', 'translate(5 0)', 'other.svg#glyph']);
    const deferred = await page.evaluate(async () => {
      const formula = document.createElement('span');
      formula.className = 'mjpage';
      formula.innerHTML = '<svg><defs><path id="pending" d="  "/><path id="ready" d="M2 2L3 3"/></defs>' +
        '<use href="#pending"/><use id="late-link"/></svg>';
      document.querySelector('.questionText').append(formula);
      // Allow the initial mutation batch to finish before either glyph is ready.
      await new Promise(resolve => setTimeout(resolve, 0));
      const before = formula.querySelectorAll('use').length;
      formula.querySelector('#pending').setAttribute('d', 'M1 1L2 2');
      await new Promise(resolve => setTimeout(resolve, 0));
      formula.querySelector('#late-link').setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', '#ready');
      await new Promise(resolve => setTimeout(resolve, 0));
      return {before, paths: Array.from(formula.querySelectorAll('[data-memoedu-math-glyph] path'),
        path => path.getAttribute('d'))};
    });
    assert.deepEqual(deferred, {before: 2, paths: ['M1 1L2 2', 'M2 2L3 3']});
    const flags = await page.evaluate(rule => [
      document.querySelector('.questionText').matches(rule.selector),
      document.querySelector('.choiceText').matches(rule.selector),
      document.querySelector('input').matches(rule.ignoreSelector),
      document.querySelector('math').matches(rule.ignoreSelector),
      document.querySelector('.choiceLetter').matches(rule.ignoreSelector)
    ], math);
    assert.ok(flags.every(Boolean), 'Quiz text or protected controls no longer match their rules');
    await checkColab(page, rules.find(rule => rule.pattern === 'colab.research.google.com'));
  } finally { await browser.close(); }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
