// npm run registries: every entry of src/registries against its schema.
import { checkRegistries, NAMES } from "../src/registries/check.js";
const bad = checkRegistries();
console.log(bad.length === 0 ? `registries: ${NAMES.join(", ")} are valid` : bad.join("\n"));
process.exit(bad.length === 0 ? 0 : 1);
