/**
 * The local app's entry: the dashboard fed by the local server. The demo
 * build starts from `demo/main.tsx` instead (see vite.config.ts), so neither
 * build holds the other's code.
 */
import { LiveApp } from "./App";
import { mount } from "./mount";

mount(<LiveApp />);
