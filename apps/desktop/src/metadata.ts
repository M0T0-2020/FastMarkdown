export function displayMetadata(value: unknown): string {
  if (value == null) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
export function compareMetadata(a: unknown, b: unknown, descending = false): number {
  const emptyA = a == null || a === "";
  const emptyB = b == null || b === "";
  if (emptyA || emptyB) return emptyA === emptyB ? 0 : emptyA ? 1 : -1;
  const av = displayMetadata(a), bv = displayMetadata(b);
  const numeric = /^-?\d+(\.\d+)?$/;
  const date = /^\d{4}-\d{2}-\d{2}(T.*)?$/;
  let result: number;
  if (numeric.test(av) && numeric.test(bv)) result = Number(av) - Number(bv);
  else if (date.test(av) && date.test(bv) && Number.isFinite(Date.parse(av)) && Number.isFinite(Date.parse(bv))) result = Date.parse(av) - Date.parse(bv);
  else result = av.localeCompare(bv, "ja", {numeric: true});
  return descending ? -result : result;
}

// Filesystem timestamps are Unix seconds. Display in the device's local timezone.
export function displayModifiedTime(seconds: number): string {
  if (!Number.isFinite(seconds)) return "";
  const date = new Date(seconds * 1000);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
