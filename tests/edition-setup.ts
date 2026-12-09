import { vi } from "vitest";

/**
 * The edition the shared tests run against, the same whether the checkout has private/ or not (open-source readiness
 * A2): the open edition's content, plus a platform at a test address, so the platform client (public code, its
 * address is configurable) is tested everywhere. Tests of the open edition itself set AICUT_EDITION=share, which
 * src/core/edition/index.ts honours whatever the slot holds. The real private edition is tested by private/tests,
 * which run without this file (vite.config.ts, project "private").
 */
vi.mock("@aicut/edition-core", async () => {
  const open = await vi.importActual<typeof import("../src/core/edition/open.ts")>("../src/core/edition/open.ts");
  return { ...open, EDITION_NAME: "private", DEFAULT_PLATFORM_URL: "https://platform.aicut.test" };
});
