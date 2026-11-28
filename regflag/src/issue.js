'use strict';

/**
 * Read the rule out of a GitHub issue-form body (see .github/ISSUE_TEMPLATE/new-rule.yml).
 * Issue forms turn each field into a "### Label" heading followed by the answer.
 */
function ruleFromIssueBody(body) {
  const text = String(body || '').replace(/<!--[\s\S]*?-->/g, '');
  const sections = {};
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^###\s+(.+?)\s*$/);
    if (m) {
      current = m[1].toLowerCase();
      sections[current] = [];
    } else if (current) {
      sections[current].push(line);
    }
  }
  const pick = (name) => {
    const value = (sections[name] || []).join('\n').trim();
    return value === '_No response_' ? '' : value;
  };
  const rule = pick('rule text') || text.trim();
  const extra = [];
  if (pick('countries or regions')) extra.push(`Applies in: ${pick('countries or regions')}`);
  if (pick('effective date')) extra.push(`Effective date: ${pick('effective date')}`);
  return [rule, ...extra].join('\n');
}

module.exports = { ruleFromIssueBody };
