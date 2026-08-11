import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: '.vite/build',
    target: 'esnext',
    emptyOutDir: false,
    lib: {
      entry: 'src/main/index.ts',
      formats: ['cjs'],
    },
    rollupOptions: {
      external: [
        'argon2',
        'better-sqlite3',
        'dotenv',
        'drizzle-orm/better-sqlite3',
        'electron',
        'fastify',
        'jsonwebtoken',
        'node:crypto',
        'node:fs',
        'node:module',
        'node:os',
        'node:path',
        'node:url',
        'node:zlib',
        'pino',
        'socket.io',
      ],
      output: {
        entryFileNames: 'main.cjs',
        format: 'cjs',
      },
    },
  },
});
