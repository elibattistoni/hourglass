import { type ReactNode, useEffect, useState } from "react";

/** `system` follows the operating system's light or dark setting. */
export type ThemePreference = "system" | "light" | "dark";

/** 16 px line icons, drawn in the text colour. */
function Icon({ children }: { children: ReactNode }) {
	return (
		<svg
			className="icon"
			viewBox="0 0 16 16"
			aria-hidden="true"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			{children}
		</svg>
	);
}

const OPTIONS: { value: ThemePreference; label: string; icon: ReactNode }[] = [
	{
		value: "system",
		label: "System",
		// A monitor.
		icon: (
			<Icon>
				<rect x="2" y="2.75" width="12" height="8.5" rx="1.5" />
				<path d="M5.5 14h5M8 11.25V14" />
			</Icon>
		),
	},
	{
		value: "light",
		label: "Light",
		// A sun.
		icon: (
			<Icon>
				<circle cx="8" cy="8" r="2.75" />
				<path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.06 1.06M11.54 11.54l1.06 1.06M3.4 12.6l1.06-1.06M11.54 4.46l1.06-1.06" />
			</Icon>
		),
	},
	{
		value: "dark",
		label: "Dark",
		// A crescent moon.
		icon: (
			<Icon>
				<path d="M13.25 9.6A5.5 5.5 0 1 1 6.4 2.75a4.4 4.4 0 0 0 6.85 6.85Z" />
			</Icon>
		),
	},
];

/**
 * System / Light / Dark as three icon toggle buttons (monitor, sun, moon).
 * Each has its name as its accessible name, and as a label shown on hover
 * and keyboard focus (styles.css, `[data-label]`).
 */
export function ThemeSwitch({
	theme,
	onChange,
}: {
	theme: ThemePreference;
	onChange: (theme: ThemePreference) => void;
}) {
	return (
		<fieldset className="seg" aria-label="Theme">
			{OPTIONS.map(({ value, label, icon }) => (
				<button
					key={value}
					type="button"
					aria-label={label}
					data-label={label}
					aria-pressed={theme === value}
					onClick={() => onChange(value)}
				>
					{icon}
				</button>
			))}
		</fieldset>
	);
}

/** Minimum time the refresh icon spins, so a fast answer still shows. */
const MIN_SPIN_MS = 600;

/**
 * Re-reads the local data now (it can't fetch anything newer than the files
 * Claude Code and Codex write). The icon spins while `refreshing` and for at
 * least 600 ms after a click.
 */
export function RefreshButton({
	refreshing,
	onRefresh,
}: {
	refreshing: boolean;
	onRefresh: () => void;
}) {
	const [spinning, setSpinning] = useState(false);
	useEffect(() => {
		if (!spinning) return;
		const timer = setTimeout(() => setSpinning(false), MIN_SPIN_MS);
		return () => clearTimeout(timer);
	}, [spinning]);
	return (
		<button
			className="iconbtn"
			type="button"
			aria-label="Re-read local data"
			data-label="Re-read local data"
			aria-busy={refreshing || spinning}
			onClick={() => {
				setSpinning(true);
				onRefresh();
			}}
		>
			<Icon>
				<path d="M13.25 8A5.25 5.25 0 1 1 11.7 4.3" />
				<path d="M13.25 2.25v3.5h-3.5" />
			</Icon>
		</button>
	);
}
