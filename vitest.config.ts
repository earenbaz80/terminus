import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Dedicated test config so vite.config.ts (with its HMR "do not modify" rule) stays untouched
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: [
        'src/**/*.{ts,tsx}',
        'server.ts',
        'electron/**/*.cjs',
      ],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/test/**',
        'electron/**/*.test.{ts,tsx}',
        // `main.cjs` es el arranque de Electron (ventana, app.whenReady, IPC):
        // no se puede importar en Vitest sin Electron real; lo cubre el E2E
        // instalado. La lógica que se puede probar vive en los módulos que importa.
        'electron/main.cjs',
      ],
      thresholds: {
        lines: 57,
        functions: 53,
        branches: 46,
        statements: 55,
      },
    },
  },
});
