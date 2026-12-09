import { defineConfig } from "vitest/config";

// doi fork: тесты не занимают все ядра Мака, когда параллельно работает
// много агентов. 3 потока из 8 — баланс скорости и нагрева.
// Переопределить: VITEST_MAX_WORKERS=6 npx vitest run
const maxWorkers = Math.max(1, Number(process.env.VITEST_MAX_WORKERS) || 3);

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    maxWorkers,
    minWorkers: 1,
  },
});
