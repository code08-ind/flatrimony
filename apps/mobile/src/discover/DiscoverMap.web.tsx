/**
 * The browser preview of the app (`platforms: ['web']`, QA only) has no native map; the product
 * website is apps/web. Discover never offers the Map toggle there (see `mapAvailable`).
 */
export function DiscoverMap(): null {
  return null;
}

export const mapAvailable = false;
