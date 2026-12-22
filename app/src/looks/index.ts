// Every look by its id. See ../window/view.ts for what a look is.
import type { Look } from "../../../engine/src/api.ts";
import type { LookModule } from "../window/view.ts";
import { arcade } from "./arcade.ts";
import { kitchen } from "./kitchen.ts";
import { midnight } from "./midnight.ts";

export const looks: Record<Look, LookModule> = { arcade, kitchen, midnight };
