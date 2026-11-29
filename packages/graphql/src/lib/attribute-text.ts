/** An attribute value as text. Values arrive either bare or wrapped as { value }. */
export function attributeText(raw: unknown): string {
  if (raw == null) return '';
  if (typeof raw === 'object' && 'value' in (raw as Record<string, unknown>)) {
    const value = (raw as { value: unknown }).value;
    return value == null ? '' : String(value);
  }
  return String(raw);
}
