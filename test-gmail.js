require('dotenv').config();
require('./src/ingestion/gmail').fetchRecentEmails().then(console.log).catch(console.error);
