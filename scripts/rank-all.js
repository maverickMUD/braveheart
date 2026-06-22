/**
 * rank-all.js — Ranks all unranked emails in the database
 * Run: node scripts/rank-all.js
 */
require('dotenv').config({ override: true });
const { runRanking } = require('../src/ai/index');

async function run() {
  let total = 0;
  let batch = 0;
  console.log('Ranking all unranked emails...\n');
  while (true) {
    batch++;
    const result = await runRanking();
    const ranked = result?.ranked ?? 0;
    total += ranked;
    if (ranked === 0) {
      console.log('\n\nAll done. Total newly ranked:', total);
      break;
    }
    process.stdout.write(`\rBatch ${batch} → +${ranked} ranked | running total: ${total}    `);
  }
}

run().catch(console.error);
