interface Bucket {
  count: number;
  until: number;
}

export class RateLimit {
  private buckets = new Map<string, Bucket>();

  constructor(
    private limit: number,
    private windowMs: number,
  ) {}

  allowed(key: string, now = Date.now()) {
    const bucket = this.buckets.get(key);
    return !bucket || bucket.until <= now || bucket.count < this.limit;
  }

  hit(key: string, now = Date.now()) {
    if (!this.allowed(key, now)) return false;
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.until <= now)
      this.buckets.set(key, { count: 1, until: now + this.windowMs });
    else bucket.count++;
    return true;
  }

  prune(now = Date.now()) {
    for (const [key, bucket] of this.buckets)
      if (bucket.until <= now) this.buckets.delete(key);
  }

  remove(key: string) {
    this.buckets.delete(key);
  }
}
