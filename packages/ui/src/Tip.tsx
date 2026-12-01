import {
	type ReactNode,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

/** Distance a tooltip keeps from the window's edges. */
const EDGE = 8;

/**
 * Text with a tooltip (e.g. the exact time behind "in 2h 14m") that opens on
 * hover **and** on keyboard focus, which a plain `title` can't. It follows
 * WCAG 1.4.13: it stays while the text is hovered **or** focused (tracked
 * separately), the pointer can move onto the tooltip (it sits inside the
 * hover area, and styles.css bridges the gap), and Escape closes it until
 * the next hover or focus. It moves sideways to stay inside the window, so
 * it also fits the 320 px popover.
 */
export function Tip({
	tip,
	className,
	children,
}: {
	tip: string;
	className?: string;
	children: ReactNode;
}) {
	const id = useId();
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	const [dismissed, setDismissed] = useState(false);
	const open = (hovered || focused) && !dismissed;
	const tipRef = useRef<HTMLSpanElement>(null);

	useLayoutEffect(() => {
		const el = tipRef.current;
		if (!open || el === null) return;
		el.style.translate = "";
		const box = el.getBoundingClientRect();
		const right = document.documentElement.clientWidth - EDGE;
		let shift = 0;
		if (box.left < EDGE) shift = EDGE - box.left;
		else if (box.right > right) shift = right - box.right;
		if (shift !== 0) el.style.translate = `${shift}px 0`;
	}, [open]);

	// Escape closes an open tooltip wherever focus is, so one opened by
	// hovering alone can be dismissed without moving the pointer.
	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setDismissed(true);
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [open]);

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: hover only adds to the focus path below; the tooltip is no control
		<span
			className={className === undefined ? "tip" : `tip ${className}`}
			onMouseEnter={() => {
				setHovered(true);
				setDismissed(false);
			}}
			onMouseLeave={() => setHovered(false)}
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: focus opens the tooltip; Escape (document listener) closes it */}
			<span
				className="tip-target"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: the design asks for tooltips reachable by keyboard (docs/ui-design.md, "Exact times")
				tabIndex={0}
				aria-describedby={id}
				onFocus={() => {
					setFocused(true);
					setDismissed(false);
				}}
				onBlur={() => setFocused(false)}
			>
				{children}
			</span>
			<span
				ref={tipRef}
				id={id}
				role="tooltip"
				className="tip-text"
				data-open={open ? "" : undefined}
			>
				{tip}
			</span>
		</span>
	);
}
