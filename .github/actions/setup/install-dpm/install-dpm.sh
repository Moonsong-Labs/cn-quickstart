#!/usr/bin/env bash
# Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
# SPDX-License-Identifier: 0BSD

# Installs dpm 3.7.3 under RUNNER_TEMP with the standard installer
# (https://get.digitalasset.com/install/install.sh) and exports DPM_HOME,
# DPM_SDK_VERSION and PATH for the rest of the job.
#
# The installer does not verify what it downloads. TEMPDIR makes it keep the
# SDK tarball, and this script checks its SHA-256 before exporting anything.
# A mismatch fails the job before any later step can use the install.
# The install does not outlive the job.

set -euo pipefail

# SDK release this job installs. The Daml packages pin the same sdk-version.
version='3.7.3'

# Where bootstrap installs the SDK. On a runner, RUNNER_TEMP is emptied when the job ends.
dest="${RUNNER_TEMP}/dpm"

# SHA-256 of dpm-${version}-linux-amd64.tar.gz.
# IMPORTANT: Keep it in lockstep with nix/dpm.nix's x86_64-linux hash.
# Bump both together when changing 'version'.
expected_dpm_sha256='73bd3d5e1ad656a2cd89b7c4e122495fd68acd5b84db4a91c5aefb9a2ddeb2e2'

# SHA-256 of dpm-${version}-windows-amd64.zip. Bump it too when changing 'version'.
expected_windows_sha256='e9502e29b8edf2879109e507cbb37fecbd38a503a8e21a4bbf4816835ecce6bf'

# Windows runs this script in Git Bash, which the standard installer rejects.
# This branch checks the SDK archive before it runs anything, then bootstraps
# it as the manual Windows install in the dpm docs does. Git Bash tools take
# POSIX paths. dpm.exe and the steps after this one take Windows paths.
if [ "${RUNNER_OS}" = Windows ]; then
  temp_dir="$(cygpath -u "${RUNNER_TEMP}")"
  work="$(mktemp -d "${temp_dir}/dpm-install.XXXXXX")"
  archive="${work}/dpm-${version}-windows-amd64.zip"
  home="$(cygpath -w "${temp_dir}/dpm")"

  curl -fsSL -o "${archive}" "https://get.digitalasset.com/install/dpm-sdk/dpm-${version}-windows-amd64.zip"
  echo "${expected_windows_sha256}  ${archive}" | sha256sum -c -

  # Git for Windows has no unzip. The tar.exe in System32 is bsdtar, which reads zip archives.
  "$(cygpath -u "${SYSTEMROOT}")/System32/tar.exe" -xf "$(cygpath -w "${archive}")" -C "$(cygpath -w "${work}")"
  DPM_HOME="${home}" "${work}/windows-amd64/bin/dpm.exe" bootstrap "$(cygpath -w "${work}/windows-amd64")"

  rm -rf "${work}"

  cygpath -w "${temp_dir}/dpm/bin" >> "${GITHUB_PATH}"
  {
    echo "DPM_HOME=${home}"
    echo "DPM_SDK_VERSION=${version}"
  } >> "${GITHUB_ENV}"
  exit 0
fi

# Scratch directory for the installer, its download and the extracted SDK. Removed at the end.
work="$(mktemp -d "${RUNNER_TEMP}/dpm-install.XXXXXX")"

# Installer script, saved first so a truncated download is never run.
installer="${work}/install.sh"

# Directory the installer downloads and extracts into. It keeps the tarball because TEMPDIR is set.
installer_tmp="${work}/installer"

curl -fsSL -o "${installer}" https://get.digitalasset.com/install/install.sh
TEMPDIR="${installer_tmp}" DPM_HOME="${dest}" TERM="${TERM:-dumb}" sh "${installer}" "${version}"

echo "${expected_dpm_sha256}  ${installer_tmp}/dpm-${version}-linux-amd64.tar.gz" | sha256sum -c -

rm -rf "${work}"

echo "${dest}/bin" >> "${GITHUB_PATH}"
{
  echo "DPM_HOME=${dest}"
  echo "DPM_SDK_VERSION=${version}"
} >> "${GITHUB_ENV}"
