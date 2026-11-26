import type { Config } from 'tailwindcss';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Inter Variable"', 'Inter', 'system-ui', '"Noto Sans Ethiopic"', 'sans-serif'],
        amharic: ['"Noto Sans Ethiopic"', 'system-ui', 'sans-serif'],
      },
    },
  },
} satisfies Config;
