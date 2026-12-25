// The graded market for tests: market/sim/graded.ts, cleaned up after each one.
import { afterEach } from "node:test";
import { closeMarkets } from "../market/sim/graded.js";
export { CHANGE, MAILS, START, gradedMarket } from "../market/sim/graded.js";
afterEach(closeMarkets);
