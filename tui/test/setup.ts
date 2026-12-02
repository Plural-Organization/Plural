import { setPresets } from "@plural/engine/presets";
import { TEST_CATALOG } from "@plural/engine/test-catalog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

setPresets(TEST_CATALOG);
