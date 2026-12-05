/**
 * `Hourglass · Usage limits` and the mark above the glance view's title, which
 * names the most urgent limit (see headline.tsx). The mark is drawn
 * in the text colour, not amber: on the dashboard colour means a level.
 */
import { APP_TITLE, BRAND_NAME } from "./copy";

/** The hourglass mark, the same drawing as the product page's logo. */
export function HourglassMark() {
	return (
		<svg
			className="brand-mark"
			width="16"
			height="16"
			viewBox="0 0 24 24"
			aria-hidden="true"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
		>
			<path d="M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9" />
		</svg>
	);
}

export function Brand() {
	return (
		<p className="brand">
			<HourglassMark />
			{BRAND_NAME} · {APP_TITLE}
		</p>
	);
}
