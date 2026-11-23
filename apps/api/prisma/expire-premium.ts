import { PrismaClient } from '@prisma/client';
import { expirePremium } from '../src/payments/premium-expiry';

/**
 * Daily scheduler entry point. Run with `npx tsx prisma/expire-premium.ts`.
 * Vercel serverless functions do not keep timers between requests, so this is
 * driven by the `premium-expiry` GitHub Actions workflow (zero-cost on a public
 * repo, a few minutes a month on a private one).
 */
async function main() {
  const prisma = new PrismaClient();
  try {
    const result = await expirePremium(prisma);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
