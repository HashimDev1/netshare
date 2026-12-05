const neutralizeFormula = (text) => {
  const str = String(text ?? '');
  if (!str) return '';
  if (/^-\d+(\.\d+)?$/.test(str)) return str;
  return /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
};

export const escapeCsvCell = (value) => {
  if (value === null || value === undefined) return '';
  const safe = neutralizeFormula(value).replace(/\r?\n/g, ' ');
  return /[",]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export const triggerBlobDownload = (filename, content, mimeType) => {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export const downloadCsv = (filename, headers = [], rows = []) => {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  triggerBlobDownload(filename, lines.join('\r\n'), 'text/csv;charset=utf-8');
};

export const downloadJson = (filename, data) => {
  triggerBlobDownload(filename, JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
};

/**
 * Computes a bounded line-by-line diff between two bounded text snapshots for visual display.
 */
export const buildLineDiff = (beforeText = '', afterText = '') => {
  const allBefore = String(beforeText || '').split(/\r?\n/);
  const allAfter = String(afterText || '').split(/\r?\n/);
  const maxLines = 400;
  const beforeLines = allBefore.slice(0, maxLines);
  const afterLines = allAfter.slice(0, maxLines);
  const truncated = allBefore.length > maxLines || allAfter.length > maxLines;
  const maxLen = Math.max(beforeLines.length, afterLines.length);
  const diffRows = [];
  let changedLines = 0;

  let i = 0;
  let j = 0;
  const lookahead = 24;
  while (i < beforeLines.length || j < afterLines.length) {
    const a = beforeLines[i];
    const b = afterLines[j];
    if (i < beforeLines.length && j < afterLines.length && a === b) {
      diffRows.push({ type: 'same', beforeLine: i + 1, afterLine: j + 1, text: a });
      i += 1;
      j += 1;
    } else if (j < afterLines.length && !beforeLines.slice(i, i + lookahead).includes(b)) {
      changedLines += 1;
      diffRows.push({ type: 'added', beforeLine: null, afterLine: j + 1, text: b });
      j += 1;
    } else if (i < beforeLines.length && !afterLines.slice(j, j + lookahead).includes(a)) {
      changedLines += 1;
      diffRows.push({ type: 'removed', beforeLine: i + 1, afterLine: null, text: a });
      i += 1;
    } else {
      if (i < beforeLines.length) {
        changedLines += 1;
        diffRows.push({ type: 'removed', beforeLine: i + 1, afterLine: null, text: a });
        i += 1;
      }
      if (j < afterLines.length) {
        changedLines += 1;
        diffRows.push({ type: 'added', beforeLine: null, afterLine: j + 1, text: b });
        j += 1;
      }
    }
    if (diffRows.length > maxLen * 2 + 40) break;
  }

  return {
    rows: diffRows,
    changedLines,
    truncated,
    identical: changedLines === 0 && beforeText === afterText,
  };
};

/**
 * Splits a bounded line diff into aligned left (previous) and right (current) columns
 * so side-by-side snapshots highlight removals and additions clearly.
 */
export const buildSideBySideDiff = (beforeText = '', afterText = '') => {
  const unified = buildLineDiff(beforeText, afterText);
  const left = [];
  const right = [];
  for (const row of unified.rows) {
    if (row.type === 'same') {
      left.push({ line: row.beforeLine, type: 'same', text: row.text });
      right.push({ line: row.afterLine, type: 'same', text: row.text });
    } else if (row.type === 'removed') {
      left.push({ line: row.beforeLine, type: 'removed', text: row.text });
      right.push({ line: null, type: 'empty', text: '' });
    } else if (row.type === 'added') {
      left.push({ line: null, type: 'empty', text: '' });
      right.push({ line: row.afterLine, type: 'added', text: row.text });
    }
  }
  return {
    left,
    right,
    addedCount: unified.rows.filter(r => r.type === 'added').length,
    removedCount: unified.rows.filter(r => r.type === 'removed').length,
    changedLines: unified.changedLines,
    identical: unified.identical,
  };
};
