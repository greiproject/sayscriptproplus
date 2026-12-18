// Keeps every place that shows the build version in step with package.json. Runs automatically before "npm run dist".
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const v = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const edit = (file, re, to) => {
  const f = path.join(root, file); let s = fs.readFileSync(f, 'utf8');
  if (!re.test(s)) { console.warn('sync-version: nothing to update in ' + file); return; }
  const n = s.replace(re, to); if (n !== s) { fs.writeFileSync(f, n); console.log('sync-version: ' + file + ' -> ' + v); }
};
// The installer's first page is LICENSE.txt, so its header carries the build version.
edit('LICENSE.txt', /^(?:Build version [^\r\n]*)/m, 'Build version ' + v + ' (licence text 2.0)');
edit('README.txt', /Build version [\d.]+/, 'Build version ' + v);
edit('SayScript.html', /(id="buildVer"[^>]*>)Build version [\d.]+/, '$1Build version ' + v);
edit('SayScript.html', /(class="aboutVersion">)Build version [\d.]+/, '$1Build version ' + v);
// The download web page (index.html, for GitHub Pages) shows the version too.
edit('index.html', /(<span id="ver">)[\d.]+(<\/span>)/, '$1' + v + '$2');
