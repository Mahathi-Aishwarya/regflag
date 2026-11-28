'use strict';
const fs = require('fs');
const path = require('path');

const SKIP_DIRS = new Set(['node_modules', '.git', 'regflag-out', 'dist', 'build', 'coverage', '.next', '.venv', '__pycache__']);
const CODE_EXTS = new Set([
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.py', '.go', '.java', '.kt', '.rb', '.php', '.cs', '.html', '.vue', '.svelte', '.swift', '.dart',
]);
const MAX_BYTES = 1024 * 1024;
// Common Flagsmith SDK calls that take a flag name as the first argument.
const SDK_CALL = /(?:isEnabled|hasFeature|has_feature|is_enabled|getValue|get_value|getFlag|get_flag|isFeatureEnabled|flagEnabled)\(\s*['"`]([A-Za-z0-9_.\-]+)['"`]/g;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function* walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(path.join(dir, entry.name));
    } else if (entry.isFile() && CODE_EXTS.has(path.extname(entry.name).toLowerCase())) {
      yield path.join(dir, entry.name);
    }
  }
}

/**
 * Find where each Flagsmith flag is used in the code, and which flag names the
 * code asks for that Flagsmith does not know about.
 */
function scanRepo({ roots, flagNames, cwd = process.cwd() }) {
  const matchers = flagNames.map((name) => ({
    name,
    re: new RegExp('(?<![A-Za-z0-9_])' + escapeRegExp(name) + '(?![A-Za-z0-9_])'),
  }));
  const usage = Object.fromEntries(flagNames.map((name) => [name, []]));
  const sdkKeys = [];
  let filesScanned = 0;

  for (const root of roots) {
    const abs = path.resolve(cwd, root);
    for (const file of walk(abs)) {
      let text;
      try {
        if (fs.statSync(file).size > MAX_BYTES) continue;
        text = fs.readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      filesScanned += 1;
      const rel = path.relative(cwd, file).split(path.sep).join('/');
      text.split(/\r?\n/).forEach((line, index) => {
        // A flag name inside a comment is not a use of the flag.
        if (/^\s*(\/\/|#|\*|\/\*|<!--)/.test(line)) return;
        for (const m of matchers) {
          if (m.re.test(line)) usage[m.name].push({ file: rel, line: index + 1, text: line.trim().slice(0, 160) });
        }
        SDK_CALL.lastIndex = 0;
        let hit;
        while ((hit = SDK_CALL.exec(line)) !== null) sdkKeys.push({ key: hit[1], file: rel, line: index + 1 });
      });
    }
  }

  const known = new Set(flagNames);
  const seen = new Set();
  const missingInFlagsmith = [];
  for (const k of sdkKeys) {
    if (!known.has(k.key) && !seen.has(k.key)) {
      seen.add(k.key);
      missingInFlagsmith.push(k);
    }
  }
  return { filesScanned, usage, missingInFlagsmith };
}

module.exports = { scanRepo };
