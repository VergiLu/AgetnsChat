/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: [
    './src/renderer/index.html',
    './src/renderer/**/*.{ts,tsx,js,jsx}'
  ],
  theme: {
    extend: {
      colors: {
        wechat: {
          green: '#07C160',
          bubble: '#95EC69',
          bubbleDark: '#2B6B4F',
          rail: '#2E2E2E',
          sidebar: '#EDEDED',
          canvas: '#F5F5F5'
        }
      },
      fontFamily: {
        sans: ['"Segoe UI"', '"Microsoft YaHei UI"', '"PingFang SC"', 'system-ui', 'sans-serif'],
        mono: ['"Cascadia Code"', '"JetBrains Mono"', 'Consolas', 'monospace']
      }
    }
  },
  plugins: []
};
