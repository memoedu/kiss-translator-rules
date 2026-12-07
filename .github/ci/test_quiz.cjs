const assert = require('node:assert/strict');
const fs = require('node:fs');
const {chromium} = require('playwright-core');
(async () => {
  const rules = JSON.parse(fs.readFileSync('kiss-rules_v2.json', 'utf8').replace(/^\uFEFF/, ''));
  const patterns = rules.map(r => r.pattern);
  assert.equal(new Set(patterns).size, patterns.length);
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
    assert.equal(await page.evaluate(()=>window.scans),0);
    await page.evaluate(()=>{const p=document.querySelector('.question');p.removeAttribute('hidden');p.style.display='block';});
    await page.waitForFunction(()=>window.scans===1);
    const flags = await page.evaluate(rule => [
      document.querySelector('.questionText').matches(rule.selector),
      document.querySelector('.choiceText').matches(rule.selector),
      document.querySelector('input').matches(rule.ignoreSelector),
      document.querySelector('math').matches(rule.ignoreSelector),
      document.querySelector('.choiceLetter').matches(rule.ignoreSelector)
    ], math);
    assert.ok(flags.every(Boolean), 'Quiz text or protected controls no longer match their rules');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
