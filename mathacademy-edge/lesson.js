(() => {
  const lessonRegion = '.step, :is(#steps, #stepsFrame) .instructions, .step :is(.selectListOptions, .questionWidget-explanation), #questions > .question';
  const prose = 'p, li:not(:has(p)), blockquote:not(:has(p)), .stepName, .explanationHeader, .choiceText, .questionText, .questionWidget-title, .questionWidget-text:not(:has(p)), .questionWidget-explanation:not(:has(p, li, blockquote)), .freeResponseLine, .selectListOption, .selectListFrame, .instructions, :is(.tutorial, .example) > .c1022 > .c1024, .example > .c387';
  const control = 'input, button, textarea, select, [contenteditable], .matheditor-wrapper-answer, .mq-editable-field, .choiceLetter';
  const wrapper = 'kiss-translator';
  const inlineFormula = 'span:has(> svg[role=img]:is([aria-labelledby], [aria-label]) > defs path[id])';
  const svgFormula = `.mjpage svg, mjx-container svg, ${inlineFormula} > svg`;
  const displayFormula = '.mjpage__block, mjx-container[display="true"]';
  const fallback = 'data-memoedu-formula-fallback';
  const checked = new WeakSet();
  const wasVisible = new WeakSet();

  function formulaKey(svg) {
    return JSON.stringify([...svg.querySelectorAll('path[d]:not(defs path)')].map(path => {
      const transforms = [];
      for (let node = path; node && node !== svg; node = node.parentElement) {
        if (node.hasAttribute('transform')) transforms.push(node.getAttribute('transform'));
      }
      return [path.getAttribute('d'), transforms];
    }));
  }

  function formulas(content, selector = svgFormula) {
    const counts = new Map();
    for (const svg of content.querySelectorAll(selector)) {
      const key = formulaKey(svg);
      if (key !== '[]') counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }

  function addOriginal(parent, node) {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(node.textContent);
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.matches(`.mjpage, mjx-container, ${inlineFormula}`)) {
        const svg = node.querySelector('svg');
        if (!svg) return;
        const clone = svg.cloneNode(true);
        clone.querySelectorAll('script, style, foreignObject, a, image, use, animate, animateTransform, set').forEach(el => el.remove());
        for (const element of [clone, ...clone.querySelectorAll('*')]) {
          for (const { name, value } of [...element.attributes]) {
            if (name === 'id' || name === 'style' || name.startsWith('on') || name.endsWith('href') || /url\s*\(/i.test(value)) {
              element.removeAttribute(name);
            }
          }
        }
        if (node.matches(displayFormula)) {
          const block = document.createElement('span');
          block.className = 'mjpage mjpage__block notranslate';
          block.setAttribute('data-memoedu-restored-formula', '');
          block.append(clone);
          parent.append(block);
        } else {
          parent.append(clone);
        }
      } else if (!node.matches('script, style, template, kiss-translator')) {
        for (const child of node.childNodes) addOriginal(parent, child);
      }
    }
  }

  function collectTrailingFormulas(container, result) {
    for (let node = container.lastChild; node; node = node.previousSibling) {
      if (node.nodeType === Node.TEXT_NODE && node.textContent.trim()) return false;
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if (node.matches(displayFormula)) result.unshift(node);
      else if (!node.matches('em, i, strong, b, span:not(.mjpage), br') || !collectTrailingFormulas(node, result)) return false;
    }
    return true;
  }

  function restoreTrailingFormulas(backup, translated, expected, actual) {
    const missing = ([key, count]) => (actual.get(key) || 0) < count;
    if (![...expected].some(missing)) return true;
    const trailing = [];
    collectTrailingFormulas(backup, trailing);
    const existingBlocks = formulas(translated, '.mjpage__block svg, mjx-container[display="true"] svg');
    const restored = [];
    for (const block of trailing) {
      const svg = block.querySelector('svg');
      if (!svg) continue;
      const key = formulaKey(svg);
      if (existingBlocks.get(key)) {
        existingBlocks.set(key, existingBlocks.get(key) - 1);
        continue;
      }
      if ((expected.get(key) || 0) <= (actual.get(key) || 0)) continue;
      actual.set(key, (actual.get(key) || 0) + 1);
      restored.push(block);
    }
    if ([...expected].some(missing)) return false;
    for (const block of restored) addOriginal(translated, block);
    return true;
  }

  function checkTranslation(node) {
    if (!node.closest(lessonRegion) || node.closest(control)) return;
    const backup = node.querySelector(':scope > template.kiss-translator-backup');
    const translated = node.querySelector(':scope > .kiss-translator-inner');
    if (!backup?.content.hasChildNodes()) {
      node.querySelector(`:scope > [${fallback}]`)?.remove();
      checked.delete(node);
      return;
    }
    if (checked.has(node) || !translated?.textContent.trim()) return;
    const expected = formulas(backup.content);
    if (expected.size === 0) return;
    checked.add(node);
    const actual = formulas(translated, 'svg');
    const knownFormulas = [...actual.keys()].every(key => expected.has(key));
    if (knownFormulas && restoreTrailingFormulas(backup.content, translated, expected, actual)) return;

    const notice = document.createElement('span');
    notice.setAttribute(fallback, '');
    notice.className = 'notranslate';
    notice.append('译文公式不完整。原文：');
    for (const child of backup.content.childNodes) addOriginal(notice, child);
    node.append(notice);
  }

  function rescan(region) {
    const visible = region.getClientRects().length > 0 && getComputedStyle(region).visibility === 'visible';
    if (!visible) {
      wasVisible.delete(region);
      return;
    }
    if (wasVisible.has(region)) return;
    wasVisible.add(region);
    const blocks = [...region.querySelectorAll(prose)];
    if (region.matches(prose)) blocks.unshift(region);
    for (const block of blocks) {
      if (!block.getClientRects().length || block.closest(control) || block.querySelector(`:scope > ${wrapper}`)) continue;
      const signal = document.createTextNode('');
      block.append(signal);
      signal.remove();
    }
  }

  const observer = new MutationObserver(records => {
    const regions = new Set();
    const translations = new Set();
    for (const record of records) {
      if (record.type === 'attributes') {
        const region = record.target.closest(lessonRegion);
        if (region) regions.add(region);
        record.target.querySelectorAll(lessonRegion).forEach(region => regions.add(region));
      } else {
        const owner = record.target.closest?.(wrapper);
        if (owner) translations.add(owner);
        for (const added of record.addedNodes) {
          if (added.nodeType !== Node.ELEMENT_NODE || added.hasAttribute(fallback)) continue;
          if (added.matches(wrapper)) translations.add(added);
          if (added.matches(lessonRegion)) regions.add(added);
          added.querySelectorAll(lessonRegion).forEach(region => regions.add(region));
        }
      }
    }
    regions.forEach(rescan);
    translations.forEach(checkTranslation);
  });
  observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'style', 'class'] });
})();
