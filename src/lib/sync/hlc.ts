/**
 * A hybrid logical clock: stamps for edits that every device orders the same
 * way, even when their clocks disagree.
 *
 * A stamp is "<ms>:<counter>:<device>", zero-padded so that comparing the
 * strings compares the stamps. A device's clock never runs behind a stamp it
 * has seen, so an edit made after seeing another is always the newer one, even
 * on a device whose clock is slow.
 */

export type Stamp = string;

/** Older than any real stamp: for data from before stamps existed. */
export const ZERO_STAMP: Stamp = `${"0".repeat(15)}:${"0".repeat(6)}:`;

const pad = (n: number, width: number) => String(n).padStart(width, "0");

/** Six digits: past this, the counter moves on to the next millisecond. */
const MAX_COUNTER = 999_999;

/**
 * Stamps further ahead than this are from a device whose clock is wrong (set
 * years ahead, say). They still win their merge, but this clock doesn't
 * follow them there: every device would be stuck at that time.
 */
const MAX_AHEAD_MS = 24 * 60 * 60 * 1000;

export function parseStamp(stamp: Stamp): { ms: number; counter: number } {
	const [ms, counter] = stamp.split(":");
	return { ms: Number(ms), counter: Number(counter) };
}

export class Clock {
	#ms = 0;
	#counter = 0;

	constructor(
		readonly deviceId: string,
		private readonly now: () => number = Date.now,
	) {}

	/** A stamp newer than every stamp made or seen here (but for ones from a clock far ahead). */
	next(): Stamp {
		const now = this.now();
		if (now > this.#ms) {
			this.#ms = now;
			this.#counter = 0;
		} else if (this.#counter < MAX_COUNTER) {
			this.#counter++;
		} else {
			this.#ms++;
			this.#counter = 0;
		}
		return `${pad(this.#ms, 15)}:${pad(this.#counter, 6)}:${this.deviceId}`;
	}

	/** Notes a stamp from elsewhere, so later stamps here come after it. */
	observe(stamp: Stamp) {
		const { ms, counter } = parseStamp(stamp);
		if (ms > this.now() + MAX_AHEAD_MS) return;
		if (ms > this.#ms || (ms === this.#ms && counter > this.#counter)) {
			this.#ms = ms;
			this.#counter = counter;
		}
	}
}
