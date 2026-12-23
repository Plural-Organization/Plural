// Signing in from the app: once it is told, the answer about the account is a new one.
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { engine, Login } from "../../desktop/electron/services.ts";

test.skipIf(process.platform === "win32")("the account is known as soon as the sign-in ends", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plural-login-"));
  const command = join(dir, "plural");
  writeFileSync(command, `#!/bin/sh
if [ "$1" = login ]; then touch "${dir}/in"; echo '{"email":"me@example.com"}'; exit 0; fi
if [ -e "${dir}/in" ]; then echo '{"linked":true,"email":"me@example.com"}'; else echo '{"linked":false}'; fi
`);
  chmodSync(command, 0o755);
  process.env["PLURAL_HOST_CMD"] = command;
  expect((await engine()).account?.linked).toBe(false);
  await new Promise<void>((resolve) => new Login().start((event) => event.email && resolve()));
  expect((await engine()).account?.linked).toBe(true);
});
