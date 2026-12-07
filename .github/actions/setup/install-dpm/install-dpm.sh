#!/usr/bin/env bash
# Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
# SPDX-License-Identifier: 0BSD

# Installs dpm 3.7.3 under RUNNER_TEMP and exports DPM_HOME, DPM_SDK_VERSION
# and PATH for the rest of the job.
#
# Downloads the pinned SDK tarball, checks its SHA-256, then extracts it and
# runs `dpm bootstrap`. A mismatch fails the job before the archive is
# extracted or dpm is run. The install does not outlive the job.

set -euo pipefail

# SDK release this job installs. The Daml packages pin the same sdk-version.
version='3.7.3'

# Where bootstrap installs the SDK. On a runner, RUNNER_TEMP is emptied when the job ends.
dest="${RUNNER_TEMP}/dpm"

# SHA-256 of dpm-${version}-linux-amd64.tar.gz.
# IMPORTANT: Keep it in lockstep with nix/dpm.nix's x86_64-linux hash.
# Bump both together when changing 'version'.
expected_dpm_sha256='73bd3d5e1ad656a2cd89b7c4e122495fd68acd5b84db4a91c5aefb9a2ddeb2e2'

# Scratch directory for the download and the extracted SDK. Removed at the end.
work="$(mktemp -d "${RUNNER_TEMP}/dpm-install.XXXXXX")"

# SDK archive. Checked before it is extracted or run.
tarball="${work}/dpm-${version}-linux-amd64.tar.gz"

# Unpacked SDK that bootstrap reads. Not the install location.
extracted="${work}/extracted"

curl -fsSL -o "${tarball}" "https://get.digitalasset.com/install/dpm-sdk/dpm-${version}-linux-amd64.tar.gz"

echo "${expected_dpm_sha256}  ${tarball}" | sha256sum -c -

mkdir -p "${extracted}"
tar --strip-components=1 -C "${extracted}" -xzf "${tarball}"

DPM_HOME="${dest}" "${extracted}/bin/dpm" bootstrap "${extracted}"

rm -rf "${work}"

echo "${dest}/bin" >> "${GITHUB_PATH}"
{
  echo "DPM_HOME=${dest}"
  echo "DPM_SDK_VERSION=${version}"
} >> "${GITHUB_ENV}"
