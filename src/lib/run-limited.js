export async function runLimited(limiter, work) {
  await limiter.acquire();
  try {
    return await work();
  } finally {
    limiter.release();
  }
}
