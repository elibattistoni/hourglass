/** The demo build's entry (`vite build --mode demo`): fake data only. */
import { mount } from "../mount";
import { DEMO_THEME, DemoApp } from "./DemoApp";

mount(<DemoApp />, DEMO_THEME);
