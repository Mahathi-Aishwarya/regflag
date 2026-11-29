'use strict';
const fs = require('fs');
const path = require('path');

/**
 * Read the audit folder: one entry per applied plan, newest first.
 * Archived records of plans that were undone and applied again are included.
 * Files that are not audit records are skipped.
 */
function listAudit(cfg) {
  const dir = path.resolve(cfg.cwd, cfg.auditDir);
  if (!fs.existsSync(dir)) return [];
  const entries = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    let record;
    try {
      record = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    } catch {
      continue;
    }
    if (!record || !record.planHash || !record.appliedAt) continue;
    entries.push({
      planHash: record.planHash,
      appliedAt: record.appliedAt,
      approvedBy: record.approvedBy || 'unknown',
      environment: record.environment,
      audience: record.audience,
      flags: (record.changes || []).map((c) => `${c.flag} -> ${c.enabled ? 'on' : 'off'}`),
      undoneAt: record.undoneAt || null,
      undoneBy: record.undoneBy || null,
      file: name,
    });
  }
  return entries.sort((a, b) => b.appliedAt.localeCompare(a.appliedAt));
}

function formatAudit(entries) {
  if (entries.length === 0) return 'No audit entries yet.';
  const lines = [`${entries.length} audit ${entries.length === 1 ? 'entry' : 'entries'} (newest first)`, ''];
  for (const e of entries) {
    lines.push(`${e.planHash}  applied ${e.appliedAt} by ${e.approvedBy} in ${e.environment}`);
    lines.push(`    audience: ${e.audience}`);
    lines.push(`    changes:  ${e.flags.join(', ')}`);
    lines.push(`    status:   ${e.undoneAt ? `undone ${e.undoneAt} by ${e.undoneBy || 'unknown'}` : 'active'}`);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

module.exports = { listAudit, formatAudit };
