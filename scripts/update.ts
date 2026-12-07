/**
 * Checks for a tidy update, bumps the dependency (and the Rust toolchain when
 * tidy needs a newer one), and runs the checks. Exits 1 when they fail.
 *
 * The daily maintenance automation runs this locally, then does any fixing,
 * review, PR and release itself. Nothing is committed or pushed here.
 */
import { $, CargoToml, getLatestCrateVersion, semver } from "automation";

const crateName = "tidy";
const rootDirPath = $.path(import.meta.dirname!).parentOrThrow();
const cargoToml = new CargoToml(rootDirPath.join("Cargo.toml"));
const currentVersion = getTidyCargoTomlVersion(cargoToml.text());

$.logStep("Getting latest version...");
const latestCrate = await getLatestCrateVersion(crateName);
const latestVersion = latestCrate.version;
$.logLight(`Latest ${crateName} version on crates.io:`, latestVersion);
if (semver.compare(semver.parse(currentVersion), semver.parse(latestVersion)) >= 0) {
  $.log("No new update found. Exiting.");
  Deno.exit(0);
}

$.log(`Found new version: ${currentVersion} -> ${latestVersion}`);
$.logStep("Updating rust-toolchain.toml...");
await updateRustToolchain(latestVersion, latestCrate.rustVersion);
$.logStep("Updating Cargo.toml...");
const isPatchBump = semver.parse(currentVersion).major === semver.parse(latestVersion).major
  && semver.parse(currentVersion).minor === semver.parse(latestVersion).minor;
cargoToml.replaceAll(`${crateName} = { version = "${currentVersion}"`, `${crateName} = { version = "${latestVersion}"`);

$.logStep("Running checks (test + clippy + wasm build)...");
const checks = await runChecks();
const bumpKind = isPatchBump ? "patch" : "minor";
if (!checks.passed) {
  $.logError("Failed checks output:", checks.output);
}
$.log(
  `Updated tidy ${currentVersion} -> ${latestVersion} (${bumpKind}). Checks ${checks.passed ? "passed" : "failed"}.`,
);
Deno.exit(checks.passed ? 0 : 1);

// the checks that must pass before releasing. clippy is included because CI
// denies its warnings, and the wasm release build is included because that is
// what actually ships. `inheritPiped` + `captureCombined` streams the output
// live while also capturing it so the failures can be repeated at the end.
async function runChecks(): Promise<{ passed: boolean; output: string }> {
  const results = [];
  for (const command of checkCommands()) {
    results.push(await capture(command()));
  }
  const failures = results.filter((r) => r.code !== 0);
  return {
    passed: failures.length === 0,
    output: failures.map((r) => r.combined).join("\n\n"),
  };
}

function capture(command: ReturnType<typeof $>) {
  return command
    .stdout("inheritPiped")
    .stderr("inheritPiped")
    .captureCombined()
    .noThrow();
}

// a function (not a top-level const) so it is hoisted -- `runChecks` is called
// from top-level code above before a const declared here would be initialized.
function checkCommands() {
  return [
    () => $`cargo test`,
    () => $`cargo clippy --all-targets --all-features -- -D warnings`,
    () => $`cargo build --target wasm32-unknown-unknown --features wasm --release`,
  ];
}

function getTidyCargoTomlVersion(text: string) {
  const match = text.match(/^tidy = \{ version = "([^"]+)"/m);
  const version = match?.[1];
  if (version == null) {
    throw new Error(`Could not find ${crateName} version in Cargo.toml.`);
  }
  $.logLight(`Found ${crateName} version in Cargo.toml:`, version);
  return version;
}

async function updateRustToolchain(tidyVersion: string, requiredRustVersion: string | undefined) {
  if (requiredRustVersion == null) {
    $.log(`${crateName} ${tidyVersion} does not declare a rust_version; leaving rust-toolchain.toml alone.`);
    return;
  }

  const toolchainPath = rootDirPath.join("rust-toolchain.toml");
  const localContent = toolchainPath.readTextSync();
  const localMatch = localContent.match(/channel\s*=\s*"([^"]+)"/);
  if (localMatch == null) {
    throw new Error("Could not find channel in local rust-toolchain.toml.");
  }
  // crates.io rust_version may be "1.89" (no patch), so pad it to
  // MAJOR.MINOR.PATCH for @std/semver to parse it
  const normalize = (v: string) => /^\d+\.\d+$/.test(v) ? `${v}.0` : v;
  const local = semver.parse(normalize(localMatch[1]));
  const required = semver.parse(normalize(requiredRustVersion));
  if (semver.greaterThan(required, local)) {
    $.log(`Updating Rust toolchain: ${localMatch[1]} -> ${requiredRustVersion}`);
    toolchainPath.writeTextSync(localContent.replace(localMatch[0], `channel = "${requiredRustVersion}"`));
  } else {
    $.log(
      `Rust toolchain at ${
        localMatch[1]
      } already satisfies ${crateName} ${tidyVersion} (needs >= ${requiredRustVersion}).`,
    );
  }
}
