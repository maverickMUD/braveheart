function chunk(array, size) {
  const chunks = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function retry(fn, { attempts = 3, baseDelay = 500, label = '', shouldRetry } = {}) {
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i === attempts - 1) throw err;
      // If the caller provided a predicate, honour it — non-retryable errors throw immediately
      if (typeof shouldRetry === 'function' && !shouldRetry(err)) throw err;
      const delay = baseDelay * Math.pow(2, i);
      console.warn(`[retry] ${label} attempt ${i + 1} failed: ${err.message}. Retrying in ${delay}ms...`);
      await sleep(delay);
    }
  }
}

// Concurrent map with a max concurrency cap — prevents hammering APIs or DB
async function pMap(items, fn, { concurrency = 10 } = {}) {
  const results = new Array(items.length);
  const errors = [];
  let idx = 0;

  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      try {
        results[i] = await fn(items[i], i);
      } catch (err) {
        errors.push({ index: i, item: items[i], error: err });
        results[i] = null;
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => worker()
  );
  await Promise.all(workers);

  return { results: results.filter(Boolean), errors };
}

module.exports = { chunk, sleep, retry, pMap };
