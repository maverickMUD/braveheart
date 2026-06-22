require('dotenv').config();
// Rank the 5 most recent unranked emails and print results
require('./src/ai').runRanking({ limit: 5 }).then(console.log).catch(console.error);
