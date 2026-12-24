// Public types for appearance (tokens, parts, fonts) and locale options of the secure elements.

/**
 * Stable parts of the secure UI that a merchant can style.
 * @since 0.1.0
 */
export type PartName =
  | "input"
  | "label"
  | "error-text"
  | "help-text"
  | "select"
  | "checkbox"
  | "radio"
  | "tab"
  | "tab-icon"
  | "tab-label"
  | "accordion-item"
  | "saved-method"
  | "button"
  | "link"
  | "container"
  | "divider"
  | "wallet-row";

/** A state a part can be in. */
export type PartState =
  "hover" | "focus-visible" | "active" | "disabled" | "invalid" | "checked" | "selected";

/** A pseudo-element of a part. */
export type PartPseudo = "placeholder" | "selection";

/** Which part, and optionally which state or pseudo-element, a style applies to. */
export type PartSelector = PartName | `${PartName}:${PartState}` | `${PartName}::${PartPseudo}`;

/** CSS properties a part style may set (camelCase). Everything else is dropped with a warning. */
export type AllowedCssProperty =
  | "color"
  | "backgroundColor"
  | "caretColor"
  | "accentColor"
  | "fontFamily"
  | "fontSize"
  | "fontWeight"
  | "fontStyle"
  | "lineHeight"
  | "letterSpacing"
  | "textTransform"
  | "textDecoration"
  | "border"
  | "borderColor"
  | "borderWidth"
  | "borderStyle"
  | "borderRadius"
  | "padding"
  | "paddingBlock"
  | "paddingBlockStart"
  | "paddingBlockEnd"
  | "paddingInline"
  | "paddingInlineStart"
  | "paddingInlineEnd"
  | "boxShadow"
  | "outline"
  | "outlineColor"
  | "outlineWidth"
  | "outlineStyle"
  | "outlineOffset"
  | "transition"
  | "transitionDuration"
  | "transitionTimingFunction";

/**
 * Styles for one part. A number is accepted only for `fontWeight`, a unitless `lineHeight` and lengths (as px).
 * A string may reference a token with `{color.focus.ring}`. `url()`, `var()`, `attr()`, `@import`, backslashes,
 * `!important` and values over 200 characters are dropped.
 * @since 0.1.0
 */
export type PartStyle = Partial<Record<AllowedCssProperty, string | number>>;

/**
 * Design tokens as a W3C DTCG tree, or flat dotted paths (`'color.action.primary': '#0a5'`).
 * Only the public tokens listed in `@openpurchase/assets/tokens.json` are accepted.
 */
export type DesignTokens = Readonly<Record<string, unknown>>;

/**
 * How the secure elements look.
 * @since 0.1.0
 * @example
 * ```ts
 * session.elements({
 *   appearance: {
 *     tokens: { 'color.action.primary': '#0a5' },
 *     parts: { 'input:focus-visible': { boxShadow: '0 0 0 3px {color.focus.ring}' } },
 *   },
 * });
 * ```
 */
export interface Appearance {
  /**
   * Built-in theme. In this release only `'default'` and `'none'` (tokens only, no theme rules) are real;
   * `'minimal'` and `'contrast'` fall back to `'default'` with a console warning.
   * @defaultValue 'default'
   */
  readonly theme?: "default" | "minimal" | "contrast" | "none";
  /**
   * In this release `'dark'` and `'system'` resolve to light, with a console warning.
   * @defaultValue 'light'
   */
  readonly colorScheme?: "light" | "dark" | "system";
  /** Token overrides, for both schemes or per scheme. */
  readonly tokens?: DesignTokens | { readonly light?: DesignTokens; readonly dark?: DesignTokens };
  /** Targeted overrides for named parts and states. */
  readonly parts?: Readonly<Partial<Record<PartSelector, PartStyle>>>;
  /**
   * Label placement. In this release `'floating'` falls back to `'above'` with a console warning;
   * `'hidden'` keeps the accessible name.
   * @defaultValue 'above'
   */
  readonly labels?: "above" | "floating" | "hidden";
  /**
   * How tightly the fields are spaced. `'compact'` makes the inputs shorter, for a narrow or dense page; your `tokens`
   * win over it, and it has no effect with `theme: 'none'`.
   * @defaultValue 'comfortable'
   */
  readonly density?: "comfortable" | "compact";
}

/**
 * A web font to load into the secure elements. `src` must be an https URL on an origin the SDK build allows,
 * without query or fragment. `family` cannot be a generic family or a CSS-wide keyword, and one
 * family, weight and style combination can appear once.
 * @since 0.1.0
 */
export interface FontSource {
  /** CSS font family name the font is available under. */
  readonly family: string;
  /** https URL of the font file. */
  readonly src: string;
  /** CSS `font-weight` of this face. */
  readonly weight?: string;
  /** CSS `font-style` of this face. */
  readonly style?: string;
  /** CSS `font-display` of this face. */
  readonly display?: "auto" | "block" | "swap" | "fallback" | "optional";
}

/**
 * Presentation options of the secure elements of a session.
 * @since 0.1.0
 */
export interface ElementsOptions {
  /** Theme, design tokens and per-part styles shared by every element. */
  readonly appearance?: Appearance;
  /** Web fonts to load into the secure elements. */
  readonly fonts?: readonly FontSource[];
  /** UI language (BCP 47) or `'auto'`; overrides the `OpenPurchase()` locale for this session's elements. */
  readonly locale?: string;
  /**
   * Plain-text replacements per locale tag, then per message key. A key's own `{arg}` placeholders are
   * substituted; everything else is literal text. Lookup order: the exact tag, the resolved catalog locale,
   * then its language subtag. Unknown keys are ignored with a warning.
   */
  readonly localeOverrides?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}
