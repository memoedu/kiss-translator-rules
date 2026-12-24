const fs = require('node:fs');
const path = require('node:path');

const root = path.dirname(__dirname);

function buildGlyphScript(lesson) {
  const separator = '\n})();\n(function () {';
  const glyphScript = lesson?.injectJs?.split(separator)[0];
  if (!glyphScript?.includes('data-memoedu-math-glyphs')) throw new Error('MathJax adapter not found');
  const inlineFormula = 'span > svg[role=img]:is([aria-labelledby], [aria-label]):has(> defs path[id])';
  const normalizedFormula = `.mjpage svg, #stepsFrame .step ${inlineFormula}, #steps .step ${inlineFormula}`;
  const lessonGlyphScript = glyphScript.replaceAll('.mjpage svg', normalizedFormula).replace(
    'function expand(svg) {',
    `function expand(svg) {
    // Math Academy restarts SVG title IDs for each section. Keep each formula's own label.
    var title = svg.querySelector(":scope > title");
    if (title && title.textContent.trim() && svg.hasAttribute("aria-labelledby")) {
      svg.setAttribute("aria-label", title.textContent.trim());
      svg.removeAttribute("aria-labelledby");
    }`,
  );

  return `function start() {\n${lessonGlyphScript}\n})();\n}\n
if (document.documentElement) {
  start();
} else {
  const observer = new MutationObserver(() => {
    if (!document.documentElement) return;
    observer.disconnect();
    start();
  });
  observer.observe(document, { childList: true });
}
`;
}

if (require.main === module) {
  const output = process.argv[2];
  if (!output) throw new Error('Usage: node mathacademy-edge/build.cjs OUTPUT_DIRECTORY');
  const rules = JSON.parse(fs.readFileSync(path.join(root, 'kiss-rules_v2.json'), 'utf8'));
  const lesson = rules.find(rule => rule.pattern === 'www.mathacademy.com');
  fs.mkdirSync(output, { recursive: true });
  for (const file of ['manifest.json', 'lesson.js', 'lesson.css']) {
    fs.copyFileSync(path.join(__dirname, file), path.join(output, file));
  }
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(output, 'LICENSE'));
  fs.writeFileSync(path.join(output, 'mathacademy-svg.js'), buildGlyphScript(lesson));
}

module.exports = { buildGlyphScript };
