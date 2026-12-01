/** `system` follows the operating system's light or dark setting. */
export type ThemePreference = "system" | "light" | "dark";

const OPTIONS: { value: ThemePreference; label: string }[] = [
	{ value: "system", label: "System" },
	{ value: "light", label: "Light" },
	{ value: "dark", label: "Dark" },
];

/** System / Light / Dark, as a group of toggle buttons. */
export function ThemeSwitch({
	theme,
	onChange,
}: {
	theme: ThemePreference;
	onChange: (theme: ThemePreference) => void;
}) {
	return (
		<fieldset className="seg" aria-label="Theme">
			{OPTIONS.map(({ value, label }) => (
				<button
					key={value}
					type="button"
					aria-pressed={theme === value}
					onClick={() => onChange(value)}
				>
					{label}
				</button>
			))}
		</fieldset>
	);
}
