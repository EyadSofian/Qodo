/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    // ── Engosoft design system: colour ──────────────────────────────────
    // Every colour utility in the workspace resolves to the brand palette in
    // "Brand Guidelines for UI-UX" (docs/DESIGN_SYSTEM.md). The palette is
    // REPLACED, not extended: Tailwind's own hues (violet, teal, rose, …) do
    // not exist here, and scripts/design-system.test.js fails the build if a
    // raw hue or a bespoke hex comes back.
    colors: {
      transparent: 'transparent',
      current: 'currentColor',
      inherit: 'inherit',
      white: '#FFFFFF',
      black: '#000000',
      // Primary — Brand Blue. 500 is the brand colour itself (white on it 6.3:1).
      brand: {
        50: '#E8F5FF',
        100: '#D5EDFF',
        200: '#B3DDFF',
        300: '#85C5FF',
        400: '#56A1FF',
        500: '#0046FF',
        600: '#0039D9',
        700: '#001BB7',
        800: '#00168F',
        900: '#001066',
        950: '#000A40',
        DEFAULT: '#0046FF',
      },
      // Secondary — Brand Dark Blue. The deep end of the identity; also where
      // the old "second hue" (violet / indigo) categories now live.
      secondary: {
        50: '#E5F0FF',
        100: '#CFE3FF',
        200: '#A9CAFF',
        300: '#7DA3FF',
        400: '#3F74FF',
        500: '#1444FF',
        600: '#001CE3',
        700: '#001BB7',
        800: '#00158F',
        900: '#001066',
        950: '#000A40',
        DEFAULT: '#001BB7',
      },
      // Accent — Brand Orange. A highlight, never a surface: the logo's dot,
      // a count, one call to action. White on 500 is only 2.9:1, so orange
      // text uses 700 and an orange fill carries bold or large type.
      accent: {
        50: '#FFF8EC',
        100: '#FFEFD3',
        200: '#FFDAA5',
        300: '#FFC06D',
        400: '#FF9A32',
        500: '#FF6600',
        600: '#E05500',
        700: '#B34400',
        800: '#8A3500',
        900: '#662700',
        950: '#401800',
        DEFAULT: '#FF6600',
      },
      // Neutrals — the brand greys. 500 (#727272) is the lightest grey that
      // still reads as text on white (4.8:1); 400 is for borders and disabled.
      neutral: {
        50: '#F5F5F5',
        100: '#EEEEEE',
        200: '#E6E6E6',
        300: '#D3D3D3',
        400: '#A3A3A3',
        500: '#727272',
        600: '#5A5A5A',
        700: '#404040',
        800: '#272727',
        900: '#1A1A1A',
        950: '#111111',
      },
      // UI semantic colours. 500 is the guideline swatch (for fills, dots,
      // bars); text on white uses 700 (success, warning) or 600 (danger, info).
      success: {
        50: '#EDF9F2',
        100: '#D4F1E1',
        200: '#A9E3C3',
        300: '#78D1A1',
        400: '#4FC386',
        500: '#32B771',
        600: '#27975C',
        700: '#1E7A4A',
        800: '#185E3A',
        900: '#12462C',
        950: '#0A2B1B',
        DEFAULT: '#32B771',
      },
      danger: {
        50: '#FDF0F0',
        100: '#FCDCDD',
        200: '#F8B9BB',
        300: '#F28E91',
        400: '#EC6A6E',
        500: '#E5484D',
        600: '#CF3036',
        700: '#AB252A',
        800: '#861E22',
        900: '#651719',
        950: '#400E10',
        DEFAULT: '#E5484D',
      },
      warning: {
        50: '#FFFAEB',
        100: '#FFF1C7',
        200: '#FFE48F',
        300: '#FFD65C',
        400: '#FFCC47',
        500: '#FFC53D',
        600: '#E0A100',
        700: '#8F6500',
        800: '#6E4D00',
        900: '#523A00',
        950: '#332400',
        DEFAULT: '#FFC53D',
      },
      info: {
        50: '#E6F4FF',
        100: '#CCE9FF',
        200: '#99D3FF',
        300: '#5CB8FF',
        400: '#2EA3FF',
        500: '#0090FF',
        600: '#0074D4',
        700: '#005AA6',
        800: '#00467F',
        900: '#00335C',
        950: '#00213D',
        DEFAULT: '#0090FF',
      },
      // ── Semantic aliases the screens are written against ──────────────
      // Page and card surfaces: the guideline's Soft Blue Gray behind white.
      surface: {
        bg: '#F2F5FA',
        card: '#FFFFFF',
        line: '#E6E6E6',
        sunken: '#F5F5F5',
      },
      // Text: Neutral Dark for reading, two greys that still pass AA.
      ink: {
        DEFAULT: '#1A1A1A',
        muted: '#5A5A5A',
        faint: '#727272',
        invert: '#FFFFFF',
      },
      // Status pairs: a readable foreground on its own tint.
      status: {
        ok: '#1E7A4A',
        okBg: '#EDF9F2',
        good: '#1E7A4A',
        goodBg: '#EDF9F2',
        warn: '#8F6500',
        warnBg: '#FFFAEB',
        bad: '#CF3036',
        badBg: '#FDF0F0',
        info: '#0074D4',
        infoBg: '#E6F4FF',
      },
      // E-Learning production stages: brand hues only, used as an accent
      // (icon tint, thin edge), never a fill.
      stage: {
        outline: '#001BB7',
        outlineBg: '#E5F0FF',
        ppt: '#B34400',
        pptBg: '#FFF8EC',
        script: '#0046FF',
        scriptBg: '#E8F5FF',
        voice: '#0074D4',
        voiceBg: '#E6F4FF',
        video: '#AB252A',
        videoBg: '#FDF0F0',
      },
      // ── Qodo Chat ──────────────────────────────────────────────────────
      // Bound to CSS variables (src/chat/chat.css) so the chat can switch
      // between its light and dark themes; the values are the same brand set.
      qc: {
        bg: 'rgb(var(--qc-bg) / <alpha-value>)',
        canvas: 'rgb(var(--qc-canvas) / <alpha-value>)',
        panel: 'rgb(var(--qc-panel) / <alpha-value>)',
        sunken: 'rgb(var(--qc-sunken) / <alpha-value>)',
        hover: 'rgb(var(--qc-hover) / <alpha-value>)',
        line: 'rgb(var(--qc-line) / <alpha-value>)',
        strong: 'rgb(var(--qc-strong) / <alpha-value>)',
        text: 'rgb(var(--qc-text) / <alpha-value>)',
        muted: 'rgb(var(--qc-muted) / <alpha-value>)',
        faint: 'rgb(var(--qc-faint) / <alpha-value>)',
        primary: 'rgb(var(--qc-primary) / <alpha-value>)',
        'primary-strong': 'rgb(var(--qc-primary-strong) / <alpha-value>)',
        'primary-soft': 'rgb(var(--qc-primary-soft) / <alpha-value>)',
        'on-primary': 'rgb(var(--qc-on-primary) / <alpha-value>)',
        mine: 'rgb(var(--qc-mine) / <alpha-value>)',
        'mine-line': 'rgb(var(--qc-mine-line) / <alpha-value>)',
        rail: 'rgb(var(--qc-rail) / <alpha-value>)',
        'rail-text': 'rgb(var(--qc-rail-text) / <alpha-value>)',
        ok: 'rgb(var(--qc-ok) / <alpha-value>)',
        warn: 'rgb(var(--qc-warn) / <alpha-value>)',
        danger: 'rgb(var(--qc-danger) / <alpha-value>)',
        mention: 'rgb(var(--qc-mention) / <alpha-value>)',
        'mention-soft': 'rgb(var(--qc-mention-soft) / <alpha-value>)',
      },
    },
    extend: {
      // ── Typography: Plus Jakarta Sans for Latin, Almarai for Arabic ────
      // One stack: Jakarta has no Arabic glyphs, so Arabic runs fall through
      // to Almarai while Latin words and digits stay in Jakarta.
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'Almarai', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        display: ['"Plus Jakarta Sans"', 'Almarai', 'system-ui', 'sans-serif'],
      },
      // Neutral, low elevation: cards sit on the page, they don't float.
      boxShadow: {
        card: '0 1px 2px rgba(26,26,26,0.04), 0 4px 16px -8px rgba(26,26,26,0.10)',
        lift: '0 2px 4px rgba(26,26,26,0.05), 0 12px 28px -12px rgba(26,26,26,0.18)',
        tile: '0 1px 2px rgba(26,26,26,0.04), 0 8px 20px -14px rgba(26,26,26,0.22)',
        panel: '0 24px 56px -20px rgba(26,26,26,0.28)',
        inset: 'inset 0 1px 0 rgba(255,255,255,0.6)',
      },
      borderRadius: {
        xl2: '1.125rem',
      },
      keyframes: {
        'fade-up': {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'pop-in': {
          '0%': { opacity: '0', transform: 'scale(0.96)' },
          '100%': { opacity: '1', transform: 'scale(1)' },
        },
        shimmer: {
          '100%': { transform: 'translateX(100%)' },
        },
        // Width rather than scaleX so the bar empties towards the reader's own
        // start edge in both directions without a per-direction origin.
        drain: {
          from: { width: '100%' },
          to: { width: '0%' },
        },
      },
      animation: {
        'fade-up': 'fade-up 260ms cubic-bezier(0.22,1,0.36,1) both',
        'pop-in': 'pop-in 200ms cubic-bezier(0.22,1,0.36,1) both',
        shimmer: 'shimmer 1.6s infinite',
        // Matches AUTO_DISMISS_MS in IncomingNotificationPopup.
        drain: 'drain 9s linear forwards',
      },
    },
  },
  plugins: [],
};
