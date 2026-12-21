import { defineConfig } from 'drizzle-kit';

// Only used to generate migrations from src/db/schema.ts: pnpm db:generate --name <what>
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
});
