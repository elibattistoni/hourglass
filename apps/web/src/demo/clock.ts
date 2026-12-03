/**
 * The demo's own clock: it starts at the real time and runs {@link SPEED}
 * times faster, so a 5-hour limit fills and resets in about 2.5 minutes. It
 * can be paused. Real time is in epoch milliseconds, demo time in Unix
 * seconds.
 */

/** Demo seconds per real second. */
export const SPEED = 120;

/** How often the page shows the demo clock's new time, in real ms. */
export const DEMO_TICK_MS = 1000;

export interface DemoClock {
	/** Demo time at `anchorMs`. */
	anchor: number;
	/** Real time when the clock was last started or paused. */
	anchorMs: number;
	playing: boolean;
}

export function startClock(realMs: number): DemoClock {
	return { anchor: Math.floor(realMs / 1000), anchorMs: realMs, playing: true };
}

/** Demo time in whole Unix seconds at real time `realMs`. */
export function clockNow(clock: DemoClock, realMs: number): number {
	if (!clock.playing) return clock.anchor;
	const elapsed = Math.max(0, realMs - clock.anchorMs) / 1000;
	return clock.anchor + Math.floor(elapsed * SPEED);
}

/** Stops the clock at its current time, or starts it again from there. */
export function togglePlaying(clock: DemoClock, realMs: number): DemoClock {
	return {
		anchor: clockNow(clock, realMs),
		anchorMs: realMs,
		playing: !clock.playing,
	};
}
