#!/usr/bin/env bash
# Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
# SPDX-License-Identifier: 0BSD

# Run from the repository root with Git, Node.js 24, pnpm, JDK 21, and dpm on PATH.
# Usage: bash quickstart/integration-test/reproduce-openapi-typecheck-race.sh [revision]
# Use --check in CI after installing dependencies and generating Daml bindings.
# Optional PNPM_STORE_DIR selects an existing pnpm store. The before/after run keeps its logs.
set -euo pipefail

repo_root="$(git rev-parse --show-toplevel)"
work_dir="$(mktemp -d "${TMPDIR:-/tmp}/cnqs-openapi-race.XXXXXX")"
original_dir="${work_dir}/original"
fixed_dir="${work_dir}/fixed"
trap 'rm -rf "${original_dir}" "${fixed_dir}" "${work_dir}/bin"' EXIT
mkdir "${work_dir}/bin"
export CNQS_REPRO_REAL_PNPM
CNQS_REPRO_REAL_PNPM="$(command -v pnpm)"
cat > "${work_dir}/bin/pnpm" <<'SH'
#!/usr/bin/env bash
set -euo pipefail

# The frontend shell opens and truncates openapi.d.ts before invoking this command.
# Hold that window open, then forward every argument to the real pnpm command.
if [[ ${1:-} == dlx && ${2:-} == openapicmd@* ]]; then
  echo '[repro] delaying the real OpenAPI generator by four seconds' >&2
  sleep 4
fi
exec "${CNQS_REPRO_REAL_PNPM}" "$@"
SH
chmod +x "${work_dir}/bin/pnpm"

# Use the same store for installation and any dependency checks before running scripts.
invoke_pnpm() {
  local executable="$1"
  shift
  if [[ -n ${PNPM_STORE_DIR:-} ]]; then
    set -- "--config.storeDir=${PNPM_STORE_DIR}" "$@"
  fi
  "${executable}" "$@"
}

# Keep the checkout's typecheck command intact while delaying its real generator.
run_typecheck() (
  cd "$1" || exit
  PATH="${work_dir}/bin:${PATH}" invoke_pnpm "${work_dir}/bin/pnpm" run typecheck
)

if [[ ${1:-} == --check ]]; then
  trap 'rm -rf "${work_dir}"' EXIT
  run_typecheck "${repo_root}" 2>&1 | tee "${work_dir}/typecheck.log"
  grep -Fq '[repro] delaying' "${work_dir}/typecheck.log" || {
    echo 'The typecheck did not run the OpenAPI generator under the probe.' >&2
    exit 1
  }
  exit 0
fi

echo "Reproduction logs: ${work_dir}"
revision="${1:-HEAD}"
commit="$(git -C "${repo_root}" rev-parse --verify --end-of-options "${revision}^{commit}")"
echo "Snapshot: ${commit}"
mkdir "${original_dir}" "${fixed_dir}"
git -C "${repo_root}" archive "${commit}" | tar -x -C "${original_dir}"
git -C "${repo_root}" archive "${commit}" | tar -x -C "${fixed_dir}"

node --input-type=module - "${original_dir}/package.json" "${fixed_dir}/package.json" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';

const [originalPath, fixedPath] = process.argv.slice(2);
const parallel = 'pnpm --recursive --no-bail run typecheck';
const ordered =
  "pnpm --filter frontend run typecheck && pnpm --filter '!frontend' --recursive --no-bail run typecheck";
for (const [manifestPath, typecheck] of [[originalPath, parallel], [fixedPath, ordered]]) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (![parallel, ordered].includes(manifest.scripts?.typecheck)) {
    throw new Error('Choose a pnpm revision with the PR #30 workspace typecheck script.');
  }
  manifest.scripts.typecheck = typecheck;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}
JS

for checkout in "${original_dir}" "${fixed_dir}"; do
  (
    cd "${checkout}"
    invoke_pnpm "${CNQS_REPRO_REAL_PNPM}" install --frozen-lockfile
  )
done
(
  cd "${original_dir}"
  invoke_pnpm "${CNQS_REPRO_REAL_PNPM}" --filter @cn-quickstart/backend run codegen:daml
)
cp -R "${original_dir}/quickstart/backend-ts/build" "${fixed_dir}/quickstart/backend-ts/build"

if run_typecheck "${original_dir}" > "${work_dir}/original.log" 2>&1; then
  echo 'The original command passed. The race did not reproduce on this run.' >&2
  exit 1
fi
if ! grep -Eq 'license-management-ts\.spec\.ts.*TS2306:.*openapi\.d\.ts' "${work_dir}/original.log"; then
  echo 'The original command failed for a different reason. See original.log.' >&2
  exit 1
fi
grep -F '[repro] delaying' "${work_dir}/original.log"
echo 'Original: reproduced TS2306 in the Playwright license spec.'

if ! run_typecheck "${fixed_dir}" > "${work_dir}/fixed.log" 2>&1; then
  echo 'The sequential command failed. See fixed.log.' >&2
  exit 1
fi
grep -F '[repro] delaying' "${work_dir}/fixed.log"
echo 'Fix: the real typecheck passed with the same generator delay.'
