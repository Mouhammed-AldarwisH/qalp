/**
 * Utility functions for Arabic typography, font preloading, and Canvas 2D text rendering.
 */

// List of supported Arabic fonts
export const SUPPORTED_ARABIC_FONTS = [
  { name: 'Cairo', label: 'Cairo (حديث)' },
  { name: 'Amiri', label: 'Amiri (كلاسيكي)' },
  { name: 'Reem Kufi', label: 'Reem Kufi (كوفي)' },
];

// ─── Font Load Cache ───────────────────────────────────────────────────────────
// Reuse in-flight / completed load promises so that concurrent callers
// (e.g. live preview + export triggered at the same moment) share one
// network request per font variant instead of issuing duplicates.
const _fontLoadCache = new Map<string, Promise<void>>();

/**
 * Load a single (family + weight) variant and cache the promise.
 * Uses Promise.allSettled internally so a failure of one weight
 * (e.g. bold not available) does not prevent the regular weight from being used.
 */
const _loadVariant = (family: string, weightSpec: string, sampleText: string): Promise<void> => {
  // Quote multi-word family names correctly in the font shorthand string.
  // Without quotes, "Reem Kufi" would be parsed as font-family "Reem" only.
  const descriptor = `${weightSpec} 16px "${family}"`;
  const cacheKey = `${family}||${weightSpec}`;

  if (_fontLoadCache.has(cacheKey)) {
    return _fontLoadCache.get(cacheKey)!;
  }

  const promise = document.fonts
    .load(descriptor, sampleText)
    .then(() => {/* resolved — font is available */})
    .catch((err) => {
      // Remove from cache so a future caller can retry (e.g. after reconnect)
      _fontLoadCache.delete(cacheKey);
      console.warn(`[FontLoader] Warning loading font "${family}" (${weightSpec}), using fallback:`, err);
    });

  _fontLoadCache.set(cacheKey, promise);
  return promise;
};

/**
 * Ensures that all custom Arabic fonts used by template fields are fully loaded
 * into the browser's FontFaceSet BEFORE drawing on Canvas to prevent fallback
 * font rendering (e.g. Times New Roman in exported certificates).
 *
 * Why `document.fonts.ready` alone is NOT enough:
 *   • `document.fonts.ready` resolves when all *currently-active* fonts finish.
 *   • A font declared in @font-face but not yet used by any rendered DOM element
 *     has not started downloading — so `ready` resolves without it being available.
 *   • `document.fonts.load()` explicitly triggers the download and resolves only
 *     when the font is usable by the Canvas engine.
 *
 * Why we use `Promise.allSettled` instead of `Promise.all`:
 *   • If Google Fonts is blocked by an ad-blocker or network error, `Promise.all`
 *     would throw and prevent any certificate from being generated.
 *   • `Promise.allSettled` lets successfully loaded fonts proceed while simply
 *     logging a warning for failed ones, allowing graceful degradation.
 *
 * @param fontFamilies - Array of font-family names used in the template fields.
 */
export const ensureFontsLoaded = async (
  fontFamilies: string[]
): Promise<void> => {
  if (typeof document === 'undefined' || !('fonts' in document)) return;

  // Sanitize and deduplicate — strip rogue quotes developers might have included
  const uniqueFamilies = [
    ...new Set(
      fontFamilies
        .map((f) => (f ? f.replace(/['"]/g, '').trim() : 'Cairo'))
        .filter(Boolean)
    ),
  ];

  if (uniqueFamilies.length === 0) return;

  // An Arabic probe string long enough to trigger the Arabic Unicode-range subset
  // download on variable-subset fonts (Google Fonts serves subsets lazily).
  const sampleArabicText = 'تجربة تحميل الخطوط العربية';

  // Build a flat list of all (family × weight) variant promises
  const loadPromises: Promise<void>[] = [];
  for (const family of uniqueFamilies) {
    loadPromises.push(_loadVariant(family, 'normal', sampleArabicText));
    loadPromises.push(_loadVariant(family, 'bold',   sampleArabicText));
  }

  // Wait for all variants — failures are already caught and logged inside _loadVariant
  await Promise.allSettled(loadPromises);

  // document.fonts.ready ensures the browser's internal font metric tables
  // are synchronised before we hand off to the Canvas engine.
  // Wrapped in try/catch: older WebViews may not expose this as a Promise.
  try {
    await document.fonts.ready;
  } catch (e) {
    // Silently degrade — the explicit loads above are the critical guarantee
  }
};

/**
 * Applies Arabic typography settings to a Canvas 2D context deterministically.
 *
 * Ensures pixel-for-pixel matching between:
 *   - The HTML overlay preview in CreatorMode (DOM elements with inline styles), and
 *   - The Canvas export in FillerMode (ctx.fillText calls).
 *
 * Key decisions:
 *   1. ctx.direction = 'rtl'  — anchor point semantics depend on direction.
 *      Without this, textAlign='right' in some browsers still anchors from the
 *      left when the string contains LTR characters (e.g. digits in a name).
 *   2. ctx.textBaseline = 'middle' — field.y points to the visual vertical centre.
 *      The default 'alphabetic' baseline would shift Arabic text upward because
 *      Arabic ascenders sit above the alphabetic line.
 *   3. Math.round(fontSize) — sub-pixel font sizes cause blurry glyph rasterisation
 *      on some platforms and can produce NaN in older Android WebViews.
 *   4. Quoted multi-word font names in the fallback stack — "Reem Kufi" must be
 *      quoted; unquoted it is parsed as family "Reem" followed by generic keyword.
 *
 * @param ctx        - The 2D rendering context to configure.
 * @param fontSizePx - Computed font size in CSS pixels (already scaled to canvas resolution).
 * @param fontFamily - Primary font family name (e.g. "Cairo").
 * @param align      - Logical alignment: 'right' | 'center' | 'left'.
 * @param color      - CSS color string (hex, rgba, etc.). Falls back to black if empty.
 */
export const applyArabicCanvasTextStyle = (
  ctx: CanvasRenderingContext2D,
  fontSizePx: number,
  fontFamily: string,
  align: 'left' | 'center' | 'right',
  color: string
): void => {
  // Sanitize family name and clamp size to a safe integer range
  const cleanFamily = fontFamily ? fontFamily.replace(/['"]/g, '').trim() : 'Cairo';
  const safeSizePx  = Math.max(8, Math.round(fontSizePx));

  // Multi-word fallback names MUST be quoted in CSS font shorthand.
  // Failure to quote "Reem Kufi" causes it to be ignored on all browsers.
  const fullFontStack = `"${cleanFamily}", "Cairo", "Amiri", "Reem Kufi", sans-serif`;
  ctx.font = `${safeSizePx}px ${fullFontStack}`;

  // A missing or empty color falls back to opaque black rather than rendering
  // invisible text (ctx.fillStyle inherits the previous value on empty strings).
  ctx.fillStyle = color && color.trim() ? color.trim() : '#000000';

  // textBaseline = 'middle' — field.y is the vertical centre of the glyph box
  ctx.textBaseline = 'middle';

  // direction = 'rtl' — required for correct Arabic shaping and punctuation placement
  ctx.direction = 'rtl';

  // textAlign maps directly: 'right' anchors the right edge at xPos (natural for Arabic)
  ctx.textAlign = align || 'center';
};
