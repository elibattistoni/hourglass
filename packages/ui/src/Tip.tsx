import {
	type ReactNode,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

/** Distance a tooltip keeps from the window's edges. */
const EDGE = 8;

/**
 * Text with a tooltip (e.g. the exact time behind "in 2h 14m") that opens on
 * hover **and** on keyboard focus, which a plain `title` can't. Escape closes
 * it. The tooltip moves sideways to stay inside the window, so it also fits
 * the 320 px popover.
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
	const [open, setOpen] = useState(false);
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

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: hover only adds to the focus path below; the tooltip is no control
		<span
			className={className === undefined ? "tip" : `tip ${className}`}
			onMouseEnter={() => setOpen(true)}
			onMouseLeave={() => setOpen(false)}
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: focus opens the tooltip, Escape closes it */}
			<span
				className="tip-target"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: the design asks for tooltips reachable by keyboard (docs/ui-design.md, "Exact times")
				tabIndex={0}
				aria-describedby={id}
				onFocus={() => setOpen(true)}
				onBlur={() => setOpen(false)}
				onKeyDown={(event) => {
					if (event.key === "Escape") setOpen(false);
				}}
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
