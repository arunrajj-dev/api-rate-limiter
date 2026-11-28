export function percentile(samples, ratio) {
  if (!samples.length) return null;
  const sorted = samples.toSorted((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * ratio) - 1];
}

export function toCsv(rows) {
  if (!rows.length) return '';
  const fields = Object.keys(rows[0]);
  const encode = (value) =>
    value == null ? '' : '"' + String(value).replaceAll('"', '""') + '"';
  return (
    [
      fields.join(','),
      ...rows.map((row) => fields.map((field) => encode(row[field])).join(',')),
    ].join('\n') + '\n'
  );
}
