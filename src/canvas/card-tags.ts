export const MAX_CARD_TAGS = 20;
export const MAX_CARD_TAG_LENGTH = 40;

/** Card metadata, independent of document tags and attachment paths. */
export function normalizeCardTags(value: unknown): string[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > MAX_CARD_TAGS) throw new Error('每张卡片最多 20 个标签');
  const tags = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') throw new Error('卡片标签必须是文字');
    const tag = entry.trim().replace(/^#+/, '');
    if (!tag || tag.length > MAX_CARD_TAG_LENGTH || /[\s,，;；\x00-\x1f\x7f]/u.test(tag)) {
      throw new Error('标签须为 1 至 40 个字符，不能包含空格或分隔符');
    }
    tags.add(tag);
  }
  return tags.size ? [...tags] : undefined;
}

export function parseCardTags(input: string): string[] | undefined {
  return normalizeCardTags(input.split(/[\s,，;；]+/u).filter(Boolean));
}
