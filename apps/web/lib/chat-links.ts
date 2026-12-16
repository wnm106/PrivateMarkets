/**
 * Web links in an answer are kept only when the turn read that address: a tool
 * result returned it, the user wrote it, or it is already in the conversation.
 * A model that names a source from memory can write a plausible address for it;
 * such a link is removed and its text stays, so no answer links to a page nobody read.
 */

const URL_PATTERN = /https?:\/\/[^\s"'<>\\)\]}]+/gi;

/** An address as compared: no fragment, no trailing slash or punctuation, host in lower case. */
export function linkKey(url: string): string {
  const trimmed = url.trim().replace(/\\\//g, '/').replace(/#.*$/, '').replace(/[.,;:!?]+$/, '').replace(/\/+$/, '');
  return trimmed.replace(/^(https?:\/\/)([^/]+)/i, (_match, scheme: string, host: string) => `${scheme.toLowerCase()}${host.toLowerCase()}`);
}

/** The web addresses a turn has read, collected as its tools answer. */
export class KnownLinks {
  private readonly keys = new Set<string>();

  /** Adds every web address in a text or in a tool's result. */
  add(value: unknown): void {
    if (value == null) return;
    let text: string;
    try {
      text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
    } catch {
      return;
    }
    for (const match of text.matchAll(URL_PATTERN)) this.keys.add(linkKey(match[0]));
  }

  has(url: string): boolean {
    return this.keys.has(linkKey(url));
  }

  get size(): number {
    return this.keys.size;
  }
}

/**
 * Removes each web link the turn never read, keeping its text. Covers a markdown
 * link and an answer block's "href". Links inside the app are left alone.
 */
export function unlinkUnread(text: string, known: KnownLinks): { text: string; removed: string[] } {
  const removed: string[] = [];
  const drop = (url: string) => {
    if (known.has(url)) return false;
    removed.push(url);
    return true;
  };
  let out = text.replace(/"href"\s*:\s*"(https?:(?:\\\/|\/){2}[^"]*)"/gi, (match, url: string) => (drop(url) ? '"href": ""' : match));
  out = out.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/gi, (match, label: string, url: string) => (drop(url) ? label : match));
  return { text: out, removed };
}
