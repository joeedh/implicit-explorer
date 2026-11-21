import {
  BoxBorder,
  CSSFont,
  ThemeScrollBars,
  getVars,
  instanceThemeVars,
  setTheme,
  type ThemeRecordWithVar,
  type VarKeys,
} from "../pathux.js";

/*
 * App theme. Design notes:
 * - Neutral graphite surfaces, so the UI doesn't tint how you judge the render's color.
 * - Two accents taken from SDF debug views: amber for "outside" (positive distance) marks
 *   active and selected states; ice blue for "inside" marks focus and group levels.
 * - Segoe UI Variable (Windows 11's system face), sentence case, mono only for code.
 * Keys not listed fall through to path.ux's DefaultTheme (extern/path.ux/scripts/core/theme.ts).
 */

export const UI_FACE = "'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif";
const MONO_FACE = "'Cascadia Mono', 'Cascadia Code', Consolas, monospace";

function font(size: number, color: string, weight = "normal", face = UI_FACE) {
  return new CSSFont({ font: face, weight, variant: "normal", style: "normal", size, color });
}

export const themeVars = {
  // window and area background: the darkest UI surface
  field: "rgba(35, 37, 39, 1)",
  // panel and header surfaces
  surface: "rgba(46, 48, 51, 1)",
  // fill of buttons, sliders and text boxes
  raised: "rgba(58, 61, 65, 1)",
  // fill under the mouse
  raisedHover: "rgba(69, 73, 78, 1)",
  // thin outlines, one step lighter than the surface they sit on
  hairline: "rgba(72, 76, 81, 1)",
  // active, selected and highlighted states (SDF "outside" amber)
  accent: "rgba(227, 162, 74, 1)",
  // the accent at low strength, for washes behind selections
  accentWash: "rgba(227, 162, 74, 0.16)",
  // focus rings, text selection and group levels (SDF "inside" ice blue)
  cool: "rgba(127, 178, 229, 1)",
  // body text
  text: "rgba(217, 219, 221, 1)",
  // secondary text: hints, hotkeys, disabled labels
  textDim: "rgba(141, 146, 151, 1)",
  // text drawn on top of the accent
  textOnAccent: "rgba(33, 26, 16, 1)",
  // corner radius of small widgets
  radius: 3,
  // the font ordinary text is drawn in
  bodyFont: font(13, "rgba(217, 219, 221, 1)"),
  // labels beside controls
  labelFont: font(12, "rgba(176, 180, 184, 1)"),
  // panel and area titles
  titleFont: font(13, "rgba(226, 228, 230, 1)", "600"),
  // text on accent-colored fills
  accentFont: font(12, "rgba(33, 26, 16, 1)", "600"),
  // small secondary text
  dimFont: font(12, "rgba(141, 146, 151, 1)"),
  // code: expression scripts, WGSL
  monoFont: font(13, "rgba(217, 219, 221, 1)", "normal", MONO_FACE),
} as const;

const vars = getVars(themeVars);

const box = (color: string | typeof vars.hairline, width = 1, radius: number | typeof vars.radius = vars.radius) =>
  BoxBorder.withVars({ color, radius, style: "solid", width });

export const theme = {
  base: {
    AreaHeaderBG: vars.surface,
    BoxDepressed: vars.raised,
    BoxHighlight: vars.raisedHover,
    DefaultText: vars.bodyFont,
    LabelText: vars.labelFont,
    TitleText: vars.titleFont,
    "background-color": vars.surface,
    "border-color": vars.hairline,
    "border-radius": vars.radius,
    "focus-border-width": 1,
    oneAxisPadding: 2,
    padding: 1,
  },
  propLabels: {
    font: vars.labelFont,
  },
  button: {
    DefaultText: vars.bodyFont,
    "background-color": vars.raised,
    border: box(vars.hairline),
    height: 24,
    disabled: {
      DefaultText: vars.dimFont,
      "background-color": vars.surface,
      "border-color": vars.hairline,
      "border-style": "solid",
      "border-width": 1,
    },
    highlight: {
      DefaultText: vars.bodyFont,
      "background-color": vars.raisedHover,
      border: box(vars.hairline),
    },
    "highlight-pressed": {
      DefaultText: vars.accentFont,
      "background-color": vars.accent,
      "border-color": vars.accent,
      "border-style": "solid",
      "border-width": 1,
    },
    pressed: {
      DefaultText: vars.accentFont,
      "background-color": vars.accent,
      "border-color": vars.accent,
      "border-style": "solid",
      "border-width": 1,
    },
  },
  checkbox: {
    height: 24,
    width: 24,
    "background-color": vars.raised,
  },
  curvewidget: {
    CanvasBG: vars.field,
  },
  dropbox: {
    dropTextBG: vars.raised,
    GlyphColor: vars.textDim,
    height: 24,
  },
  iconbutton: {
    "background-color": "rgba(0, 0, 0, 0)",
    "border-color": "rgba(0, 0, 0, 0)",
    highlight: {
      "background-color": vars.raisedHover,
      "border-color": vars.hairline,
    },
    depressed: {
      "background-color": vars.accentWash,
      "border-color": vars.accent,
    },
  },
  iconcheck: {
    "background-color": "rgba(0, 0, 0, 0)",
    "border-color": "rgba(0, 0, 0, 0)",
    highlight: {
      "background-color": vars.raisedHover,
      "border-color": vars.hairline,
    },
    depressed: {
      "background-color": vars.accentWash,
      "border-color": vars.accent,
    },
  },
  label: {
    LabelText: vars.labelFont,
  },
  listbox: {
    ListActive: vars.accentWash,
    ListActiveHighlight: vars.accent,
    ListHighlight: vars.raisedHover,
    ItemHeight: 22,
  },
  nodeframe: {
    "background-color": "rgba(52, 55, 59, 0.97)",
    "border-color": vars.hairline,
    "border-radius": 4,
    HeaderBG: "rgba(64, 68, 73, 1)",
    GroupAccent: vars.cool,
    GroupHeaderBG: "rgba(48, 63, 80, 1)",
    ProxyHeaderBG: "rgba(72, 64, 50, 1)",
    SelectOutline: vars.accent,
    DefaultText: vars.bodyFont,
    SocketText: vars.labelFont,
    SocketHighlightColor: vars.accentWash,
    SocketErrorColor: "rgba(232, 92, 74, 1)",
  },
  nodegraphview: {
    "background-color": vars.field,
    BoxSelectBorder: vars.accent,
    BoxSelectBG: vars.accentWash,
    ErrorColor: "rgba(232, 92, 74, 1)",
    CrumbBG: vars.surface,
    CrumbFont: vars.dimFont,
    CrumbActiveFont: vars.titleFont,
    LevelDefinitionColor: vars.cool,
    LevelInstanceColor: vars.textDim,
  },
  nodelinkcanvas: {
    LinkColor: "rgba(122, 128, 134, 1)",
    LinkWidth: 2,
    LinkSelectColor: vars.accent,
    LinkSelectWidth: 3,
  },
  menu: {
    MenuBG: vars.surface,
    MenuBorder: "1px solid rgba(72, 76, 81, 1)",
    MenuHighlight: vars.raisedHover,
    MenuTextDisabled: vars.textDim,
    MenuSeparator: {
      width: "100%",
      height: 1,
      padding: 0,
      margin: 0,
      border: "none",
      "background-color": vars.hairline,
    },
    "box-shadow": "0 6px 20px rgba(0, 0, 0, 0.45)",
    MenuText: vars.bodyFont,
    HotkeyText: vars.dimFont,
    HotkeyTextColor: vars.textDim,
    item: {
      "padding-right": 14,
      "padding-left": 12,
      "padding-top": 5,
      "padding-bottom": 5,
    },
    "highlight-item": {
      "padding-right": 14,
      "padding-left": 12,
      "padding-top": 5,
      "padding-bottom": 5,
    },
  },
  notification: {
    DefaultText: vars.bodyFont,
    "background-color": vars.surface,
    "border-color": vars.hairline,
    ProgressBarBG: vars.raised,
    ProgressBar: vars.accent,
  },
  numslider: {
    "arrow-color": vars.textDim,
    "background-color": vars.raised,
    "border-color": vars.hairline,
    "border-radius": vars.radius,
    height: 22,
    highlight: {
      DefaultText: vars.bodyFont,
      "background-color": vars.raisedHover,
      "border-color": vars.hairline,
      "border-style": "solid",
      "border-width": 1,
    },
    pressed: {
      DefaultText: vars.accentFont,
      "arrow-color": vars.textOnAccent,
      "background-color": vars.accent,
      "border-color": vars.accent,
      "border-style": "solid",
      "border-width": 1,
    },
  },
  numslider_simple: {
    "background-color": vars.raised,
  },
  numslider_textbox: {
    "background-color": vars.raised,
    TextBoxHeight: 22,
    height: 22,
  },
  panel: {
    HeaderBorderRadius: vars.radius,
    HeaderRadius: vars.radius,
    TitleBackground: vars.surface,
    TitleBorder: vars.hairline,
    TitleText: vars.titleFont,
    "background-color": "rgba(40, 42, 45, 1)",
    "border-color": vars.hairline,
    "border-radius": vars.radius,
    "border-style": "solid",
    "border-width": 1,
    "margin-left": 0,
    "padding-bottom": 4,
    "padding-left": 6,
    "padding-right": 6,
    "padding-top": 2,
  },
  richtext: {
    DefaultText: vars.bodyFont,
    "background-color": vars.field,
    "readonly-background": vars.surface,
    "selection-background": "rgba(127, 178, 229, 0.3)",
    "link-color": vars.cool,
    "code-font": vars.monoFont,
    "code-background": "rgba(255, 255, 255, 0.05)",
    "heading-font": vars.titleFont,
    "hr-color": vars.hairline,
    "toolbar-background": vars.surface,
    "toolbar-border": vars.hairline,
  },
  linkpopup: {
    "background-color": vars.surface,
    border: box(vars.hairline),
  },
  screenborder: {
    "border-inner": "rgba(24, 25, 27, 1)",
    "border-outer": "rgba(24, 25, 27, 1)",
    "border-width": 2,
  },
  scrollbars: ThemeScrollBars.withVars({
    border: undefined,
    color: "rgba(80, 84, 90, 1)",
    color2: "rgba(40, 42, 45, 1)",
    contrast: undefined,
    width: 10,
  }),
  sidebar: {
    "background-color": vars.surface,
  },
  strip: {
    "background-color": "rgba(0, 0, 0, 0.12)",
    "border-color": vars.hairline,
    "border-radius": vars.radius,
  },
  tabs: {
    TabActive: vars.surface,
    TabHighlight: "rgba(255, 255, 255, 0.06)",
    TabInactive: vars.field,
    TabStrokeStyle1: vars.hairline,
    TabStrokeStyle2: vars.hairline,
    TabBarRadius: vars.radius,
    TabText: vars.titleFont,
    "background-color": vars.field,
  },
  textbox: {
    DefaultText: vars.bodyFont,
    "border-color": vars.hairline,
    "background-color": vars.field,
  },
  tooltip: {
    ToolTipText: vars.bodyFont,
    "background-color": "rgba(24, 25, 27, 0.97)",
    "border-color": vars.hairline,
    "border-radius": vars.radius,
    padding: 6,
  },
  popup: {
    border: box(vars.hairline),
  },
} satisfies ThemeRecordWithVar<VarKeys<typeof vars>>;

export function applyTheme() {
  setTheme(instanceThemeVars(theme, themeVars));
}
