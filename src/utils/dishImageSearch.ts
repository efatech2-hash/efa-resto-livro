import {sanitizeImageUrl} from '../lib/security';

export interface DishImageResult {
  url: string;
  thumb: string;
  title: string;
}

const ALLOWED_IMAGE_EXT = /\.(jpe?g|png|webp)(\?.*)?$/i;
const BLOCKED_IMAGE_EXT = /\.(svg|pdf|tiff?|ogg|ogv|webm|djvu)$/i;

function isUsablePhotoUrl(url?: string | null, mime?: string | null): boolean {
  if (!url || !url.startsWith('https://')) return false;
  if (!sanitizeImageUrl(url)) return false;
  if (mime && !/^image\/(jpeg|jpg|png|webp)$/i.test(mime)) return false;
  if (BLOCKED_IMAGE_EXT.test(url)) return false;
  return true;
}

export async function searchDishImages(
  rawQuery: string,
  signal?: AbortSignal
): Promise<DishImageResult[]> {
  const query = rawQuery.trim();
  if (query.length < 2) return [];

  const encoded = encodeURIComponent(query);

  const fetchOpenverse = async (): Promise<DishImageResult[]> => {
    const res = await fetch(
      `https://api.openverse.org/v1/images/?q=${encoded}&page_size=8`,
      {signal}
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{url?: string; thumbnail?: string; title?: string}>;
    };
    const items: DishImageResult[] = [];
    for (const r of data.results || []) {
      const thumb = r.thumbnail || r.url || '';
      const url = r.thumbnail || r.url || '';
      if (isUsablePhotoUrl(thumb) && !BLOCKED_IMAGE_EXT.test(r.url || '')) {
        items.push({url, thumb, title: r.title || query});
      }
    }
    return items;
  };

  const fetchFrWiki = async (): Promise<DishImageResult[]> => {
    const res = await fetch(
      `https://fr.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encoded}&gsrlimit=8&prop=pageimages&piprop=thumbnail&pithumbsize=400&format=json&origin=*`,
      {signal}
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      query?: {
        pages?: Record<
          string,
          {title?: string; thumbnail?: {source?: string}}
        >;
      };
    };
    const pages = Object.values(data.query?.pages || {});
    const items: DishImageResult[] = [];
    for (const p of pages) {
      const src = p.thumbnail?.source;
      if (src && isUsablePhotoUrl(src) && ALLOWED_IMAGE_EXT.test(src)) {
        items.push({url: src, thumb: src, title: p.title || query});
      }
    }
    return items;
  };

  const fetchCommons = async (): Promise<DishImageResult[]> => {
    const res = await fetch(
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encoded}&gsrlimit=10&prop=imageinfo&iiprop=url|mime&iiurlwidth=400&format=json&origin=*`,
      {signal}
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      query?: {
        pages?: Record<
          string,
          {
            title?: string;
            imageinfo?: Array<{thumburl?: string; url?: string; mime?: string}>;
          }
        >;
      };
    };
    const pages = Object.values(data.query?.pages || {});
    const items: DishImageResult[] = [];
    for (const p of pages) {
      const info = p.imageinfo?.[0];
      const thumb = info?.thumburl || info?.url || '';
      if (thumb && isUsablePhotoUrl(thumb, info?.mime)) {
        items.push({
          url: thumb,
          thumb,
          title: (p.title || query).replace(/^File:/i, ''),
        });
      }
    }
    return items;
  };

  const settled = await Promise.allSettled([
    fetchFrWiki(),
    fetchOpenverse(),
    fetchCommons(),
  ]);

  const seen = new Set<string>();
  const combined: DishImageResult[] = [];
  for (const res of settled) {
    if (res.status !== 'fulfilled') continue;
    for (const item of res.value) {
      if (seen.has(item.thumb)) continue;
      seen.add(item.thumb);
      combined.push(item);
      if (combined.length >= 8) return combined;
    }
  }
  return combined;
}
