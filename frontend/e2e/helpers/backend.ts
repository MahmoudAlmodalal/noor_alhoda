import { execFileSync } from "node:child_process";
import path from "node:path";

const backendDir = path.resolve(__dirname, "../../../backend");

export function seedE2E(options?: { otpCode?: string }) {
  const args = ["manage.py", "seed_e2e", "--quiet"];

  if (options?.otpCode) {
    args.push("--otp-code", options.otpCode);
  }

  execFileSync("python3", args, {
    cwd: backendDir,
    stdio: "ignore",
  });
}

/** Rotate the server sync generation: clients must wipe + refetch on next pull. */
export function resetSyncGeneration() {
  execFileSync("python3", ["manage.py", "reset_sync_generation"], {
    cwd: backendDir,
    stdio: "ignore",
  });
}
