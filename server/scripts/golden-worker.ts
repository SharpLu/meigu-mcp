// What the golden gate runs on loopback (lib/local-worker.mjs): the same Worker with the key gate left out, because the
// pinned calls carry no key. No deployment is built from this file: wrangler.toml names src/index.ts, which has no
// switch for it.
import { createWorker } from "../src/app.js";

export default createWorker({ keyGate: false }) satisfies ExportedHandler<Env>;
