export const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

// Attempts the function once, then retries up to maxRetries times on failure.
export const retryWithBackoff = async (
  fn: () => Promise<any>,
  maxRetries = 3,
  delays = [1000, 3000, 9000],
): Promise<any> => {
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await fn();
      if (attempt === 0) {
        console.log(`✅ Webhook delivered successfully on first attempt`);
      } else {
        console.log(`✅ Webhook delivered successfully on retry ${attempt}`);
      }
      return result;
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        console.log(
          `Webhook ${attempt === 0 ? "initial attempt" : `retry ${attempt}`} failed. Retrying in ${delays[attempt]}ms...`,
        );
        await delay(delays[attempt]);
      }
    }
  }

  throw lastError;
};
