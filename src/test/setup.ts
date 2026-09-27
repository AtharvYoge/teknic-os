import { afterEach } from "vitest";
import { setLogSink } from "@/core/logging";

// Tests assert behaviour, not log output.
setLogSink(() => undefined);

if (typeof window !== "undefined") {
  await import("@testing-library/jest-dom/vitest");
  const { cleanup } = await import("@testing-library/react");
  afterEach(cleanup);
}
