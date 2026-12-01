/**
 * Runs `task` one run at a time. A trigger during a run queues exactly one
 * more run (several triggers still queue one), so every trigger is followed
 * by a run that started after it. A failed run is reported to `onError` and
 * the queued run still happens; an `onError` that throws is ignored, so the
 * runner can never get stuck.
 *
 * The returned trigger resolves when the runs it started are done, or at once
 * if it only queued a run.
 */
export function serialRunner(
	task: () => Promise<void>,
	onError: (error: unknown) => void,
): () => Promise<void> {
	let running = false;
	let again = false;
	return async () => {
		if (running) {
			again = true;
			return;
		}
		running = true;
		try {
			do {
				again = false;
				try {
					await task();
				} catch (error) {
					try {
						onError(error);
					} catch {
						// Nowhere left to report it.
					}
				}
			} while (again);
		} finally {
			running = false;
		}
	};
}
