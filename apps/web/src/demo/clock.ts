/**
 * The demo's own clock: it starts at the real date and time and runs
 * {@link SPEED} times faster, so a 5-hour limit fills and resets in about
 * 2.5 minutes. It can be paused.
 *
 * Elapsed time comes from a monotonic clock (`performance.now()`, in ms),
 * which never goes back: the system clock (`Date.now()`) can be set back,
 * which would make a limit's use go down within its window. The system clock
 * only gives the date the story starts at. Demo time is in Unix seconds.
 */

/** Demo seconds per real second. */
export const SPEED = 120;

/** How often the page shows the demo clock's new time, in real ms. */
export const DEMO_TICK_MS = 1000;

export interface DemoClock {
	/** Demo time at `anchorMs`. */
	anchor: number;
	/** Monotonic time when the clock was last started or paused. */
	anchorMs: number;
	playing: boolean;
}

/** A running clock that starts at wall-clock time `wallMs`, read at monotonic time `monoMs`. */
export function startClock(wallMs: number, monoMs: number): DemoClock {
	return { anchor: Math.floor(wallMs / 1000), anchorMs: monoMs, playing: true };
}

/** Demo time in whole Unix seconds at monotonic time `monoMs`. */
export function clockNow(clock: DemoClock, monoMs: number): number {
	if (!clock.playing) return clock.anchor;
	const elapsed = Math.max(0, monoMs - clock.anchorMs) / 1000;
	return clock.anchor + Math.floor(elapsed * SPEED);
}

/** Stops the clock at its current time, or starts it again from there. */
export function togglePlaying(clock: DemoClock, monoMs: number): DemoClock {
	return {
		anchor: clockNow(clock, monoMs),
		anchorMs: monoMs,
		playing: !clock.playing,
	};
}
