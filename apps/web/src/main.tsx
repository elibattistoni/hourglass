import "@ai-usage-monitor/ui/styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DemoApp, LiveApp } from "./App";

const root = document.getElementById("root");
if (root === null) throw new Error("index.html has no #root element");

// `vite build --mode demo` builds the static demo with fake data.
createRoot(root).render(
	<StrictMode>
		{import.meta.env.MODE === "demo" ? <DemoApp /> : <LiveApp />}
	</StrictMode>,
);
